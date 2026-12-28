"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createPrivacyDispatcherCandidate } = require("./privacyDispatcherCandidate.cjs");
const { APP_ID, ORIGIN } = require("../privacy/provenanceRetentionDeletionHttp.cjs");
const projectId = "reflect-ai-staging";
const credential = {type:"service_account",project_id:projectId,client_email:"synthetic@example.invalid",private_key:"synthetic-only"};
const config = () => ({
  locallyEnabled:true, projectId, appId:APP_ID, origin:ORIGIN,
  readCredential:async()=>JSON.stringify(credential),
  aiRoute:()=>{throw Error("unexpected-ai-route");}
});

test("default off never reads credentials or initializes clients",async()=>{
  const never=()=>{throw Error("unexpected");};
  assert.equal(await createPrivacyDispatcherCandidate({readCredential:never,initializeClients:never}),null);
});

test("rejects unsafe metadata before credential or SDK access",async()=>{
  for(const override of [{projectId:"foreign"},{appId:"foreign"},{origin:"https://example.invalid"},{locallyEnabled:"yes"}]){
    let calls=0;
    await assert.rejects(createPrivacyDispatcherCandidate({...config(),...override,readCredential:()=>{calls++;},initializeClients:()=>{calls++;}}),/privacy-dispatcher-unavailable/);
    assert.equal(calls,0);
  }
});

test("rejects malformed credential before SDK initialization",async()=>{
  let calls=0;
  await assert.rejects(createPrivacyDispatcherCandidate({...config(),readCredential:async()=>"{",initializeClients:()=>{calls++;}}),/privacy-dispatcher-unavailable/);
  assert.equal(calls,0);
});

test("awaits initialization, fails closed and disposes on foreign project",async()=>{
  let disposed=0,initialized=0;
  await assert.rejects(createPrivacyDispatcherCandidate({...config(),initializeClients:async(args)=>{
    assert.deepEqual(args,{locallyEnabled:true,projectId,credential});
    initialized++;
    return {db:{projectId:"foreign"},dispose:async()=>{disposed++;}};
  }}),/privacy-dispatcher-unavailable/);
  assert.equal(initialized,1);
  assert.equal(disposed,1);
});

test("unavailable Firestore metadata fails closed and cleans up",async()=>{
  let disposed=0;
  await assert.rejects(createPrivacyDispatcherCandidate({...config(),initializeClients:async()=>({
    db:{get projectId(){throw Error("synthetic sensitive detail");}},
    dispose:async()=>{disposed++;}
  })}),{message:"privacy-dispatcher-unavailable"});
  assert.equal(disposed,1);
});

test("redacts initialization and cleanup failures",async()=>{
  await assert.rejects(createPrivacyDispatcherCandidate({...config(),initializeClients:async()=>{throw Error("synthetic secret");}}),{message:"privacy-dispatcher-unavailable"});
  await assert.rejects(createPrivacyDispatcherCandidate({...config(),initializeClients:async()=>({db:{projectId:"foreign"},dispose:async()=>{throw Error("synthetic cleanup secret");}})}),{message:"privacy-dispatcher-unavailable"});
});

function response() {
  return {status:null,body:null,writeHead(status){this.status=status;},end(body){this.body=body;}};
}
function syntheticClients(dispose=async()=>{}) {
  const unexpected=()=>{throw Error("unexpected external IO");};
  const app={options:{projectId}};
  return {
    db:{projectId,doc:unexpected,collection:unexpected,batch:unexpected,runTransaction:unexpected},
    auth:{app,verifyIdToken:unexpected,getUser:unexpected},
    appCheck:{app,verifyToken:unexpected},deleteField:unexpected,dispose
  };
}

test("composes trusted route, preflight and unauthenticated rejection without AI or SDK IO",async()=>{
  let aiCalls=0,disposals=0;
  const runtime=await createPrivacyDispatcherCandidate({...config(),
    initializeClients:async()=>syntheticClients(async()=>{disposals++;}),
    aiRoute:(_req,res)=>{aiCalls++;res.writeHead(404);res.end("fallback");}
  });
  try {
    const path="/v1/privacy/session-deletion";
    for(const [method,origin,status] of [["OPTIONS",ORIGIN,204],["POST",ORIGIN,401],["POST","https://example.invalid",403],["GET",ORIGIN,404]]){
      const res=response();
      await runtime.dispatch({method,url:path,headers:{origin}},res);
      assert.equal(res.status,status);
    }
    assert.equal(aiCalls,0);
    for(const url of [path+"?x=1",path+"/","/v1/ai/reply"]){
      const res=response();
      await runtime.dispatch({method:"POST",url,headers:{origin:ORIGIN}},res);
      assert.equal(res.status,404);
      assert.equal(res.body,"fallback");
    }
    assert.equal(aiCalls,3);
  } finally {await runtime.dispose();}
  await runtime.dispose();
  assert.equal(disposals,1);
  const res=response();
  await runtime.dispatch({method:"OPTIONS",url:"/v1/privacy/session-deletion",headers:{origin:ORIGIN}},res);
  assert.equal(res.status,503);
  assert.equal(aiCalls,3);
});

test("successful composition disposal failure stays redacted and permanently closed",async()=>{
  let attempts=0;
  const runtime=await createPrivacyDispatcherCandidate({...config(),
    initializeClients:async()=>syntheticClients(async()=>{attempts++;throw Error("synthetic secret");})
  });
  await assert.rejects(runtime.dispose(),{message:"privacy-dispatcher-unavailable"});
  await runtime.dispose();
  assert.equal(attempts,1);
  const res=response();
  await runtime.dispatch({method:"POST",url:"/v1/privacy/session-deletion",headers:{origin:ORIGIN}},res);
  assert.equal(res.status,503);
  assert.deepEqual(JSON.parse(res.body),{error:"unavailable"});
});

const {Readable}=require("node:stream");
const {createHash}=require("node:crypto");
const {bootstrapPrivacyDeletion}=require("./privacyFirebaseBootstrap.cjs");
const {DELETION_FLAG,JOB_ROOT,jobId}=require("../privacy/provenanceRetention.cjs");
const {QUOTA_ROOT}=require("../privacy/provenanceRetentionDeletionRuntime.cjs");
const {ROOT:ACCOUNT_ROOT}=require("../privacy/accountRevocationFence.cjs");
const uid="owner-fixture",sessionId="session-fixture";
const accountMarker=ACCOUNT_ROOT+"/"+uid;
const session="artifacts/reflect-8fdc8/users/"+uid+"/sessions/"+sessionId;
const sessionMarker="_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+uid+"/sessions/"+sessionId;
const job=JOB_ROOT+"/"+jobId(uid,sessionId);
const quota=QUOTA_ROOT+"/"+uid;
const replayRoot="_reflectAiPrivate/reflect-8fdc8/appCheckReplayTokens/";
function deletionFixture(mode){
  const docs=new Map([[DELETION_FLAG,{enabled:true}],[session,{synthetic:true}]]);
  if(mode==="revoked")docs.set(accountMarker,{schemaVersion:1});
  const reads=[],writes=[];
  const unexpected=()=>{throw Error("unexpected SDK operation");};
  const app={options:{projectId}};
  const db={projectId,doc:path=>({path}),collection:unexpected,batch:unexpected,
    async runTransaction(fn){
      const pending=[];
      const result=await fn({
        async get(ref){reads.push(ref.path);return {exists:docs.has(ref.path),data:()=>docs.get(ref.path)};},
        create(ref,data){assert.equal(docs.has(ref.path),false);pending.push(["create",ref.path,data]);},
        set(ref,data,options){pending.push(["set",ref.path,options?.merge?{...docs.get(ref.path),...data}:data]);},
        delete(ref){pending.push(["delete",ref.path]);}
      });
      for(const [kind,path,data] of pending){
        writes.push(path);
        if(kind==="delete")docs.delete(path);else docs.set(path,data);
      }
      if(mode==="revoke-after-quota"&&pending.some(([,path])=>path===quota))
        docs.set(accountMarker,{schemaVersion:1});
      return result;
    }};
  const clients={db,auth:{app,verifyIdToken:async(_token,checkRevoked)=>{assert.equal(checkRevoked,true);return {uid};},
    getUser:async owner=>({uid:owner,disabled:false})},
    appCheck:{app,verifyToken:async(_token,options)=>{assert.deepEqual(options,{consume:true});return {appId:APP_ID,alreadyConsumed:false,token:{exp:Math.floor(Date.now()/1000)+600}};}},
    deleteField:unexpected,dispose:async()=>{}};
  return {clients,docs,reads,writes};
}
async function requestDeletion(route){
  // Synthetic token with a digest outside opportunistic shared-ledger pruning.
  let token="synthetic-appcheck-token-";
  while(parseInt(createHash("sha256").update(token).digest("hex").slice(0,2),16)%16===0)token+="x";
  const req=Readable.from([JSON.stringify({confirmed:true,sessionId})]);
  Object.assign(req,{method:"POST",url:"/v1/privacy/session-deletion",headers:{origin:ORIGIN,
    "content-type":"application/json",authorization:"Bearer "+"a".repeat(40),"x-firebase-appcheck":token}});
  const res=response();
  await route(req,res);
  return {status:res.status,body:JSON.parse(res.body)};
}
for(const alternative of ["bootstrap","dispatcher"]){
  test("AD5.24 "+alternative+" mandatory fence denies revoked and late-revoked session deletion",async()=>{
    for(const mode of ["active","revoked","revoke-after-quota"]){
      const f=deletionFixture(mode);
      const common={...config(),accountFenceEnabled:false};
      let runtime=null;
      const route=alternative==="bootstrap"
        ? bootstrapPrivacyDeletion({...common,readCredential:()=>JSON.stringify(credential),initializeClients:()=>f.clients})
        : (runtime=await createPrivacyDispatcherCandidate({...common,initializeClients:async()=>f.clients})).dispatch;
      try{
        const result=await requestDeletion(route);
        const ownerWrites=f.writes.filter(path=>!path.startsWith(replayRoot));
        if(mode==="active"){
          assert.deepEqual(result,{status:200,body:{status:"revoked",retentionStatus:"pending",derivedDataStatus:"fenced-unverified",providerSettlement:"unverified"}});
          assert.equal(f.docs.has(session),false);
          assert.equal(f.docs.get(sessionMarker).provenanceRevoked,true);
          assert.deepEqual(f.docs.get(job),{schemaVersion:1,uid,sessionId,status:"pending",memoryCleanupRequired:true});
          assert.equal(f.docs.get(quota).count,1);
          assert.equal(f.reads.filter(path=>path===accountMarker).length,2);
        }else{
          assert.deepEqual(result,{status:403,body:{error:"permission-denied"}});
          assert.deepEqual(f.docs.get(session),{synthetic:true});
          assert.equal(f.docs.has(sessionMarker),false);
          assert.equal(f.docs.has(job),false);
          assert.deepEqual(ownerWrites,mode==="revoked"?[]:[quota]);
          assert.equal(f.reads.filter(path=>path===accountMarker).length,mode==="revoked"?1:2);
        }
        assert.equal(f.writes.filter(path=>path.startsWith(replayRoot)).length,1);
      }finally{if(runtime)await runtime.dispose();}
    }
  });
}
test("AD5.24 synchronous bootstrap remains default off without credential or SDK access",()=>{
  const never=()=>{throw Error("unexpected access");};
  assert.equal(bootstrapPrivacyDeletion({readCredential:never,initializeClients:never}),null);
});
