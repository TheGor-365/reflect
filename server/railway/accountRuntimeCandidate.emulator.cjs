"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {randomUUID,createHash}=require("node:crypto");
const {Readable}=require("node:stream");
if(process.env.GCLOUD_PROJECT!=="demo-reflect-r139"||
 process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:19381"||
 process.env.REFLECT_R139_EMULATOR!=="1"||process.env.GOOGLE_APPLICATION_CREDENTIALS)
 throw Error("unsafe emulator environment");
const {initializeApp,deleteApp}=require("firebase-admin/app");
const {getFirestore,FieldValue}=require("firebase-admin/firestore");
const {createAccountRuntimeCandidate}=require("./accountRuntimeCandidate.cjs");
const {SCOPE,CONSENT_VERSION}=require("../privacy/contextConsent.cjs");
test("A5.4 real SDK candidate consent list, preview, replay and revocation",{timeout:60000},async()=>{
 const actual=initializeApp({projectId:"demo-reflect-r139"},"a54-"+randomUUID());
 const db=getFirestore(actual);
 assert.equal(db.projectId,"demo-reflect-r139");
 const projectId="reflect-ai-staging",appId="1:599679789981:web:d4d8743dbff0fe40af1d74",origin="https://reflect-ai-staging.web.app";
 const uid="fixture-"+randomUUID(),foreign="fixture-"+randomUUID(),now=Date.now();
 const app={options:{projectId}};
 // Real Firestore transactions; synthetic Auth/App Check only, never live verification.
 const facade={projectId,doc:p=>db.doc(p),collection:p=>db.collection(p),batch:()=>db.batch(),runTransaction:(...args)=>db.runTransaction(...args)};
 const auth={app,verifyIdToken:async(_token,revoke)=>{assert.equal(revoke,true);return {uid};},getUser:async()=>({uid,disabled:false,emailVerified:true,email:"fixture@example.invalid"})};
 const appCheck={app,verifyToken:async(_token,opts)=>{assert.equal(opts.consume,true);return {appId,alreadyConsumed:false,token:{exp:Math.floor(now/1000)+60}};}};
 const root="_reflectAiPrivate/reflect-8fdc8/",sourceId="s1",grantId="grant-fixture-0001";
 const session=db.doc("artifacts/reflect-8fdc8/users/"+uid+"/sessions/"+sourceId);
 const other=db.doc("artifacts/reflect-8fdc8/users/"+foreign+"/sessions/"+sourceId);
 const marker=db.doc(root+"accountRevocations/"+uid);
 const refs=[session,other,marker,...["entitlements","contextConsentQuotas","contextPreviewQuotas"].map(k=>db.doc(root+k+"/"+uid)),db.doc(root+"contextGrants/"+uid+"/grants/"+grantId)];
 const dispatch=createAccountRuntimeCandidate({locallyEnabled:true,projectId,appId,origin,db:facade,auth,appCheck,clock:()=>now,deleteField:()=>FieldValue.delete(),provenance:{activeKeyId:"fixture",keys:[{keyId:"fixture",key:Buffer.alloc(32,7)}]}});
 async function post(url,body,token="fixture-"+randomUUID()){
  refs.push(db.doc(root+"appCheckReplayTokens/"+createHash("sha256").update(token).digest("hex")));
  const payload=Buffer.from(JSON.stringify(body)),req=Readable.from([payload]);
  Object.assign(req,{url,method:"POST",headers:{origin,"content-type":"application/json","content-length":String(payload.length),authorization:"Bearer "+"a".repeat(40),"x-firebase-appcheck":token}});
  const res={writeHead(status){this.status=status;},end(raw){this.body=JSON.parse(raw);}};
  await dispatch(req,res);return res;
 }
 try{
  await session.set({ownerUid:uid,chatHistory:[{role:"user",content:"Synthetic question"},{role:"assistant",content:"Synthetic answer"}]});
  await other.set({ownerUid:foreign,chatHistory:[{role:"user",content:"FOREIGN_FIXTURE"}]});
  await db.doc(root+"entitlements/"+uid).set({enabled:true,role:"staging_tester",model:"grok-4.3",expiresAt:new Date(now+60000)});
  const consent="/v1/privacy/context-consent",preview="/v1/privacy/context-preview";
  const grant=await post(consent,{action:"grant",grantId,sourceId,scope:SCOPE,consentVersion:CONSENT_VERSION});
  assert.equal(grant.status,200);
  const token="fixture-"+randomUUID();
  const list=await post(consent,{action:"list"},token);
  assert.equal(list.status,200);assert.equal(list.body.grants.length,1);assert.equal(list.body.grants[0].grantId,grantId);
  assert.equal((await post(preview,{grantId,sourceId,scope:SCOPE},token)).status,401);
  const result=await post(preview,{grantId,sourceId,scope:SCOPE});
  assert.equal(result.status,200);assert.deepEqual(result.body.turns.map(t=>t.content),["Synthetic question","Synthetic answer"]);
  assert.doesNotMatch(JSON.stringify(result.body),/FOREIGN_FIXTURE/);
  await marker.set({schemaVersion:1});
  const denied=await post(preview,{grantId,sourceId,scope:SCOPE});
  assert.equal(denied.status,403);assert.deepEqual(denied.body,{error:"permission-denied"});
  const listDenied=await post(consent,{action:"list"});
  assert.equal(listDenied.status,403);assert.deepEqual(listDenied.body,{error:"permission-denied"});
  const revokeDenied=await post(consent,{action:"revoke",grantId});
  assert.equal(revokeDenied.status,403);assert.deepEqual(revokeDenied.body,{error:"permission-denied"});
  assert.equal((await post("/v1/ai/reply",{})).status,503);
  assert.equal((await other.get()).data().chatHistory[0].content,"FOREIGN_FIXTURE");
  console.log("A5_4_REAL_SDK_HTTP_COMPOSITION_PASS");
 }finally{try{const batch=db.batch();for(const ref of new Map(refs.map(r=>[r.path,r])).values())batch.delete(ref);await batch.commit();}finally{await db.terminate();await deleteApp(actual);}}
});
