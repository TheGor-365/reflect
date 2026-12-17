"use strict";
// Local source-only command generator for accepted pinned candidate. No local secrets or network reads.
async function remote(input){
  const fs=require("node:fs"),path=require("node:path"),os=require("node:os"),crypto=require("node:crypto");
  const live="426919d16940cdb50f88527c9357715c4af69ced";
  const pin="30abb194995a9b4a7911bb494c5c1e5d3419879c";
  const project="reflect-ai-staging";
  const required={"RAILWAY_PROJECT_ID":"2843e21f-d811-4ee5-b773-ec626142ef77","RAILWAY_ENVIRONMENT_ID":"5342ac2d-d1a5-4828-871f-164e50ff5e2d","RAILWAY_SERVICE_ID":"c7f089c0-af42-45d3-875d-5e5ccba68dc9","RAILWAY_GIT_COMMIT_SHA":live};
  const expected={"server/privacy/provenanceRetention.cjs":"bdebbaa941f3c8b5e58b1f664a711ee2625fadd1","server/privacy/contextPreviewQuota.cjs":"9831e559ce8667cd5fad42fb9b23aa73650c05b5","server/privacy/accountRevocationFence.cjs":"79f980e1d1caf06d7284cbbd36e71992a8624008","server/privacy/provenanceRetentionSweepFence.cjs":"b4957cbae1d40843c40f6103894fc144f47e3c6a","server/privacy/contextConsent.cjs":"9c4c9913e93c5f2fbd50211818b1dd509fc194a3","server/ai/policy.cjs":"ccb37a447d7105d42cc4de387d45a9f14a651c4e"};
  const liveFiles={"server/railway/index.cjs":"767d89b71ee63bfbbd116fb14cccc1de88f4e234","server/railway/privacyFirebaseSdk.cjs":"8b940749ab421a05d43f06158ab6b96965c89ae9","server/package-lock.json":"2ceaa4acf01a662c245a0ed16672b6b84fd3e7ae"};
  const fail=code=>{throw Error(code);};
  const hash=b=>crypto.createHash("sha1").update("blob "+b.length+"\0").update(b).digest("hex");
  const safe=new Set(["RUNTIME_IDENTITY_REFUSED","LIVE_SOURCE_BYTES_REFUSED","CANDIDATE_SOURCE_REFUSED","REQUIRED_VARIABLE_UNAVAILABLE","EXISTING_OWNER_SCOPE_REFUSED","UNEXPECTED_CUTOVER_CONFIG"]);
  let tmp=null,clients=null,result=null,stage="identity";
  try{
    if(process.version!=="v22.23.5"||Object.entries(required).some(([k,v])=>process.env[k]!==v))fail("RUNTIME_IDENTITY_REFUSED");
    for(const [p,h] of Object.entries(liveFiles))if(hash(fs.readFileSync(path.join("/app",p)))!==h)fail("LIVE_SOURCE_BYTES_REFUSED");
    if(!input||input.source!==pin||!input.files||Object.keys(input.files).sort().join(",")!==Object.keys(expected).sort().join(","))fail("CANDIDATE_SOURCE_REFUSED");
    const verified=Object.entries(expected).map(([p,h])=>{const b=Buffer.from(input.files[p],"base64");if(hash(b)!==h)fail("CANDIDATE_SOURCE_REFUSED");return [p,b];});
    console.log("SSH_EXACT_SOURCE_PASS");
    stage="owner-scope";
    const env={...process.env};
    if(Object.keys(env).some(k=>k.startsWith("REFLECT_SESSION_DIRECTORY_RELEASE_")))fail("UNEXPECTED_CUTOVER_CONFIG");
    if(!env.REFLECT_FIREBASE_SERVICE_ACCOUNT_JSON||!(env.REFLECT_XAI_KEY||env.REFLECT_SYNTHETIC_AI_XAI_KEY))fail("REQUIRED_VARIABLE_UNAVAILABLE");
    if(env.REFLECT_XAI_KEY&&env.REFLECT_SYNTHETIC_AI_XAI_KEY&&env.REFLECT_XAI_KEY!==env.REFLECT_SYNTHETIC_AI_XAI_KEY)fail("EXISTING_OWNER_SCOPE_REFUSED");
    env.REFLECT_SYNTHETIC_AI_XAI_KEY=env.REFLECT_SYNTHETIC_AI_XAI_KEY||env.REFLECT_XAI_KEY;
    delete env.REFLECT_XAI_KEY;
    const liveRuntime=require("/app/server/railway/index.cjs");
    const approval=liveRuntime.verifySyntheticAiLaunch(env);
    if(!liveRuntime.isSyntheticAiLaunchApproval(approval)||approval.source!==live||approval.scope.mode!=="owner-on-demand-v1")fail("EXISTING_OWNER_SCOPE_REFUSED");
    console.log("SSH_EXISTING_OWNER_SCOPE_PASS");
    stage="sdk";
    clients=await require("/app/server/railway/privacyFirebaseSdk.cjs").initializePrivacyFirebaseClients({locallyEnabled:true,projectId:project,credential:JSON.parse(env.REFLECT_FIREBASE_SERVICE_ACCOUNT_JSON),env});
    stage="candidate";
    tmp=fs.mkdtempSync(path.join(os.tmpdir(),"reflect-directory-preflight-"));
    for(const [p,b] of verified){
      const target=path.join(tmp,p);
      fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o700});
      fs.writeFileSync(target,b,{mode:0o600,flag:"wx"});
    }
    const raw=clients.db;
    const db=Object.freeze({
      projectId:project,
      doc:p=>raw.doc(p),
      collection:p=>raw.collection(p),
      runTransaction:fn=>raw.runTransaction(tx=>fn(Object.freeze({get:r=>tx.get(r)})),{readOnly:true})
    });
    const retention=require(path.join(tmp,"server/privacy/provenanceRetention.cjs")).createProvenanceRetention({
      db,projectId:project,accountFenceEnabled:true,deleteField:()=>{throw Error("WRITE_REFUSED");}
    });
    stage="read-only-scan";
    result=await retention.inspectSessionDirectoryReadiness({uid:approval.scope.uid});
    const fields=["status","reason","revision","legacyQuota","quota","activeIds","pages","remainingPageRequests","fullRefreshesRemaining","exportFits"];
    if(!result||Object.keys(result).sort().join(",")!==fields.sort().join(",")||
      !["ready-observed","blocked"].includes(result.status)||
      ![null,"invalid-revision","legacy-quota-present","invalid-quota","directory-scan-unavailable","revision-changed","directory-page-bound","insufficient-current-quota"].includes(result.reason)||
      !["absent","valid","invalid"].includes(result.revision)||!["present","absent"].includes(result.legacyQuota)||
      !["absent","valid","invalid"].includes(result.quota)||
      !["activeIds","pages","remainingPageRequests","fullRefreshesRemaining"].every(k=>result[k]===null||(Number.isSafeInteger(result[k])&&result[k]>=0))||
      typeof result.exportFits!=="boolean")throw Error("INVALID_AGGREGATE");
    stage="cleanup";
    await clients.dispose();clients=null;
    fs.rmSync(tmp,{recursive:true,force:true});tmp=null;
    console.log("C1_S3_DIRECTORY_PREFLIGHT="+JSON.stringify(result));
    if(result.status!=="ready-observed")process.exitCode=2;
  }catch(e){
    console.error("DIRECTORY_PREFLIGHT_REFUSED stage="+stage+" reason="+(safe.has(e?.message)?e.message:"CHECK_FAILED"));
    process.exitCode=1;
  }finally{
    try{if(clients)await clients.dispose();}catch{process.exitCode=1;}
    try{if(tmp)fs.rmSync(tmp,{recursive:true,force:true});}catch{process.exitCode=1;}
  }
}
function generate(){
  const cp=require("node:child_process"),crypto=require("node:crypto"),zlib=require("node:zlib");
  const pin="30abb194995a9b4a7911bb494c5c1e5d3419879c";
  const expected={"server/privacy/provenanceRetention.cjs":"bdebbaa941f3c8b5e58b1f664a711ee2625fadd1","server/privacy/contextPreviewQuota.cjs":"9831e559ce8667cd5fad42fb9b23aa73650c05b5","server/privacy/accountRevocationFence.cjs":"79f980e1d1caf06d7284cbbd36e71992a8624008","server/privacy/provenanceRetentionSweepFence.cjs":"b4957cbae1d40843c40f6103894fc144f47e3c6a","server/privacy/contextConsent.cjs":"9c4c9913e93c5f2fbd50211818b1dd509fc194a3","server/ai/policy.cjs":"ccb37a447d7105d42cc4de387d45a9f14a651c4e"};
  const git=(...args)=>cp.execFileSync("git",args,{stdio:["ignore","pipe","pipe"]});
  if(git("rev-parse","HEAD").toString().trim()!==pin)throw Error("LOCAL_SOURCE_REFUSED");
  const dirty=git("status","--porcelain","--untracked-files=normal").toString().split("\n").filter(x=>x&&x!=="?? server/node_modules/");
  if(dirty.length)throw Error("LOCAL_SOURCE_REFUSED");
  const files={};
  for(const [p,h] of Object.entries(expected)){
    const b=git("show",pin+":"+p);
    if(crypto.createHash("sha1").update("blob "+b.length+"\0").update(b).digest("hex")!==h)throw Error("LOCAL_BLOB_REFUSED");
    files[p]=b.toString("base64");
  }
  const input={source:pin,files};
  const code="("+remote.toString()+")("+JSON.stringify(input)+").catch(()=>{console.error('DIRECTORY_PREFLIGHT_REFUSED');process.exitCode=1;});";
  const compressed=zlib.gzipSync(Buffer.from(code,"utf8")).toString("base64");
  // Output only source code, never environment or credentials. Paste in existing SSH shell.
  process.stdout.write("/mise/installs/node/22.23.5/bin/node -e 'eval(require(\"node:zlib\").gunzipSync(Buffer.from(process.argv[1],\"base64\")).toString(\"utf8\"))' "+compressed+"\n");
}
if(require.main===module)generate();
