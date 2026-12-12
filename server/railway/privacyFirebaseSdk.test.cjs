"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { initializePrivacyFirebaseClients } = require("./privacyFirebaseSdk.cjs");

const PROJECT = "reflect-ai-staging";
const NAME = "reflect-r139-privacy-staging";
const credential = Object.freeze({
  type: "service_account", project_id: PROJECT,
  client_email: "synthetic@reflect-ai-staging.iam.gserviceaccount.com",
  private_key: "SYNTHETIC_NOT_A_REAL_PRIVATE_KEY"
});
const args = (extra = {}) => ({
  locallyEnabled: true, projectId: PROJECT, credential, env: {}, ...extra
});

function fakeSdk(options = {}) {
  const calls = { created: 0, deleted: [], cert: 0, fields: 0, refs: [] };
  const app = options.badApp || { name: NAME, options: { projectId: PROJECT } };
  const sdk = {
    app: {
      getApps: () => options.existing || [],
      cert: value => { calls.cert++; assert.deepEqual(value, credential); return { credential: value }; },
      initializeApp: (_options, name) => {
        calls.created++;
        assert.equal(name, NAME);
        assert.equal(_options.projectId, PROJECT);
        if (options.initializeThrows) throw Error("LEAK_SDK_INIT_SECRET");
        return app;
      },
      deleteApp: async target => {
        calls.deleted.push(target);
        if (options.deleteThrows) throw Error("LEAK_SDK_DELETE_SECRET");
      }
    },
    auth: {
      getAuth: () => {
        if (options.authThrows) throw Error("LEAK_SDK_AUTH_SECRET");
        return { app: options.foreignAuth ? {} : app, verifyIdToken() {}, getUser() {} };
      }
    },
    appCheck: {
      getAppCheck: () => ({
        app: options.foreignAppCheck ? {} : app, verifyToken() {}
      })
    },
    firestore: {
      getFirestore: () => {
        if (options.firestoreThrows) throw Error("LEAK_SDK_FIRESTORE_SECRET");
        // Constructing an Admin document/collection reference is local.
        // The runtime entitlement verifier creates a nested reference at
        // startup; no actual SDK reads or writes are allowed in this fixture.
        const denyIo = () => assert.fail("unexpected SDK IO");
        const doc = path => ({path, collection: name => collection(path+"/"+name),
          get:denyIo,set:denyIo,delete:denyIo});
        const collection = path => {
          calls.refs.push(path);
          return {path,doc:id=>doc(path+"/"+id),get:denyIo};
        };
        const db = {
          projectId: options.foreignDb ? "other-project" : PROJECT,
          doc, collection, runTransaction:denyIo, batch:denyIo
        };
        if (options.lazyDb) Object.defineProperty(db, "projectId", {
          get() { throw Error("FIRESTORE_NOT_READY_YET"); }
        });
        return db;
      },
      FieldValue: { delete: () => { calls.fields++; return { marker: "delete" }; } }
    }
  };
  return { sdk, calls, app };
}

test("default off is lazy even with unsafe env and unavailable SDK; no provider calls", async () => {
  let loaded = 0;
  const loadSdk = () => { loaded++; throw Error("SDK_MUST_NOT_LOAD"); };
  assert.equal(await initializePrivacyFirebaseClients({
    locallyEnabled: false, projectId: "wrong", env: {
      FIRESTORE_EMULATOR_HOST: "127.0.0.1:9999"
    }, loadSdk
  }), null);
  assert.equal(loaded, 0);
  await assert.rejects(initializePrivacyFirebaseClients({
    locallyEnabled: "yes", loadSdk
  }), /^Error: privacy-sdk-unavailable$/);
  assert.equal(loaded, 0);
});

test("rejects wrong project, missing or malformed service account before SDK loading", async () => {
  let loads = 0;
  const loadSdk = () => { loads++; throw Error("MUST_NOT_LOAD"); };
  const cyclic = { ...credential };
  cyclic.self = cyclic;
  for (const invalid of [
    { credential: cyclic },
    { projectId: "other-project" }, { credential: undefined },
    { credential: { ...credential, project_id: "other-project" } },
    { credential: { ...credential, type: "authorized_user" } },
    { credential: { ...credential, private_key: "" } },
    { credential: { ...credential, client_email: "" } },
    { credential: "not-a-service-account" },
    { credential: { ...credential, private_key: "x".repeat(66000) } }
  ]) {
    await assert.rejects(initializePrivacyFirebaseClients(args({
      ...invalid, loadSdk
    })), /^Error: privacy-sdk-unavailable$/);
  }
  assert.equal(loads, 0);
});

test("blocks emulator redirects, foreign project hints and implicit Firebase config", async () => {
  let loads = 0;
  for (const env of [
    { FIRESTORE_EMULATOR_HOST: "localhost:19381" },
    { FIREBASE_AUTH_EMULATOR_HOST: "localhost:19399" },
    { FIREBASE_APPCHECK_DEBUG_TOKEN: "debug" },
    { FIREBASE_STORAGE_EMULATOR_HOST: "localhost:9199" },
    { FIREBASE_CONFIG: '{"projectId":"another"}' },
    { GOOGLE_CLOUD_PROJECT: "other" }, { GCLOUD_PROJECT: "other" },
    { FIREBASE_PROJECT_ID: "other" }
  ]) {
    await assert.rejects(initializePrivacyFirebaseClients(args({
      env, loadSdk: () => { loads++; throw Error("MUST_NOT_LOAD"); }
    })), /^Error: privacy-sdk-unavailable$/);
  }
  assert.equal(loads, 0);
});

test("creates named Admin App, Auth, App Check, Firestore and FieldValue.delete", async () => {
  const { sdk, calls, app } = fakeSdk();
  const clients = await initializePrivacyFirebaseClients(args({
    env: { GCLOUD_PROJECT: PROJECT }, loadSdk: () => sdk
  }));
  assert.equal(clients.auth.app, app);
  assert.equal(clients.appCheck.app, app);
  assert.equal(clients.db.projectId, PROJECT);
  assert.deepEqual(clients.deleteField(), { marker: "delete" });
  assert.equal(calls.cert, 1);
  assert.equal(calls.fields, 1);
  assert.equal(calls.created, 1);
  assert.deepEqual(calls.deleted, []);
  await clients.dispose();
  await clients.dispose();
  assert.deepEqual(calls.deleted, [app]);
});

test("never reuses or deletes an existing named SDK app", async () => {
  const existing = { name: NAME, options: { projectId: PROJECT } };
  const { sdk, calls } = fakeSdk({ existing: [existing] });
  await assert.rejects(initializePrivacyFirebaseClients(args({
    loadSdk: () => sdk
  })), /^Error: privacy-sdk-unavailable$/);
  assert.equal(calls.cert, 0);
  assert.equal(calls.created, 0);
  assert.deepEqual(calls.deleted, []);
});

test("fails closed and deletes a newly initialized app with unexpected metadata", async () => {
  const badApp = { name: "foreign", options: { projectId: "foreign" } };
  const { sdk, calls } = fakeSdk({ badApp });
  await assert.rejects(initializePrivacyFirebaseClients(args({
    loadSdk: () => sdk
  })), /^Error: privacy-sdk-unavailable$/);
  assert.equal(calls.created, 1);
  assert.deepEqual(calls.deleted, [badApp]);
});

test("rejects cross-app Auth/AppCheck and foreign Firestore; cleans up only own app", async () => {
  for (const fault of ["foreignAuth", "foreignAppCheck", "foreignDb"]) {
    const { sdk, calls, app } = fakeSdk({ [fault]: true });
    await assert.rejects(initializePrivacyFirebaseClients(args({
      loadSdk: () => sdk
    })), /^Error: privacy-sdk-unavailable$/);
    assert.deepEqual(calls.deleted, [app]);
  }
});

test("accepts an app-bound uninitialized Firestore client without eager IO", async () => {
  const { sdk, calls, app } = fakeSdk({ lazyDb: true });
  const clients = await initializePrivacyFirebaseClients(args({
    loadSdk: () => sdk
  }));
  assert.equal(clients.auth.app, app);
  assert.equal(calls.created, 1);
  await clients.dispose();
  assert.deepEqual(calls.deleted, [app]);
});

test("redacts SDK client failures and cleans up partially created app", async () => {
  for (const fault of ["authThrows", "firestoreThrows", "deleteThrows"]) {
    const { sdk, calls, app } = fakeSdk({
      [fault]: true, ...(fault === "deleteThrows" ? { authThrows: true } : {})
    });
    await assert.rejects(initializePrivacyFirebaseClients(args({
      loadSdk: () => sdk
    })), error => {
      assert.equal(error.message, "privacy-sdk-unavailable");
      assert.equal(String(error).includes("LEAK_"), false);
      return true;
    });
    assert.deepEqual(calls.deleted, [app]);
  }
});

test("unavailable/malformed SDK does not fall back to ADC or an existing app", async () => {
  for (const loadSdk of [
    () => { throw Error("LEAK_IMPORT_SECRET"); }, () => ({}),
    () => ({ app: { getApps() { return []; } } })
  ]) {
    await assert.rejects(initializePrivacyFirebaseClients(args({
      loadSdk
    })), /^Error: privacy-sdk-unavailable$/);
  }
});

test("cleanup failures expose only a bounded error and never retry implicitly", async () => {
  const { sdk, calls, app } = fakeSdk({ deleteThrows: true });
  const clients = await initializePrivacyFirebaseClients(args({
    loadSdk: () => sdk
  }));
  await assert.rejects(clients.dispose(), /^Error: privacy-sdk-dispose-unavailable$/);
  await clients.dispose();
  assert.deepEqual(calls.deleted, [app]);
});

const {createPrototypeRuntimeFromCredentials,STAGE_ORIGIN}=require("./index.cjs");
const runtimeArgs=(extra={})=>({
 projectId:PROJECT,appId:"1:599679789981:web:d4d8743dbff0fe40af1d74",origin:STAGE_ORIGIN,
 readCredential:()=>JSON.stringify(credential),
 readProvenance:()=>JSON.stringify({activeKeyId:"fixture",keys:[{keyId:"fixture",keyBase64url:Buffer.alloc(32,7).toString("base64url")}]}),
 ...extra
});
async function probe(runtime,url,method="OPTIONS"){
 const res={writeHead(status){this.status=status;},end(raw){this.body=raw==null||raw.length===0?null:JSON.parse(raw);}};
 await runtime.dispatch({url,method,headers:{origin:STAGE_ORIGIN}},res);
 return res;
}
test("prototype bootstrap reuses SDK and runtime, exposes exact routes and disposes once",async()=>{
 const {sdk,calls,app}=fakeSdk();
 const runtime=await createPrototypeRuntimeFromCredentials(runtimeArgs({loadSdk:()=>sdk}));
 const health=await probe(runtime,"/healthz","GET");
 assert.equal(health.status,200);assert.deepEqual(health.body,{status:"up",aiEnabled:false});
 for(const path of ["/v1/privacy/session-deletion","/v1/privacy/context-consent","/v1/ai/goal-acceptance","/v1/ai/reply"]){
  assert.equal((await probe(runtime,path)).status,204);
  assert.equal((await probe(runtime,path+"?x=1")).status,404);
 }
 await runtime.dispose();await runtime.dispose();
 assert.deepEqual(calls.deleted,[app]);assert.equal(calls.created,1);
 assert.deepEqual(calls.refs,["_reflectAiPrivate","_reflectAiPrivate/reflect-8fdc8/entitlements"]);
 assert.equal((await probe(runtime,"/healthz","GET")).status,503);
 console.log("C1_S3_PROTOTYPE_CREDENTIAL_BOOTSTRAP_PASS");
});
test("prototype bootstrap rejects unsafe metadata, legacy switches and invalid keyring before credential or SDK",async()=>{
 let reads=0,loads=0;
 const blocked={readCredential:()=>{reads++;return JSON.stringify(credential);},loadSdk:()=>{loads++;throw Error("LEAK");}};
 for(const bad of [{projectId:"foreign"},{appId:"foreign"},{origin:"https://foreign.invalid"},
  {readProvenance:()=>"{LEAK"},{readProvenance:()=>JSON.stringify({activeKeyId:"missing",keys:[]})},
  {readProvenance:()=>JSON.stringify({activeKeyId:"fixture",keys:[{keyId:"fixture",keyBase64url:"A".repeat(42)+"B"}]})}]){
  await assert.rejects(createPrototypeRuntimeFromCredentials(runtimeArgs({...blocked,...bad})),/^Error: prototype-runtime-unavailable$/);
 }
 const key="REFLECT_XAI_OUTBOUND_ENABLED",previous=process.env[key];
 try{process.env[key]="yes";
  await assert.rejects(createPrototypeRuntimeFromCredentials(runtimeArgs(blocked)),/^Error: prototype-runtime-unavailable$/);
 }finally{if(previous===undefined)delete process.env[key];else process.env[key]=previous;}
 assert.equal(reads,0);assert.equal(loads,0);
});
test("prototype bootstrap redacts invalid credential and cleans up SDK on composition failure",async()=>{
 const {sdk,calls,app}=fakeSdk({lazyDb:true});
 await assert.rejects(createPrototypeRuntimeFromCredentials(runtimeArgs({readCredential:()=>"LEAK",loadSdk:()=>sdk})),/^Error: prototype-runtime-unavailable$/);
 assert.equal(calls.created,0);
 await assert.rejects(createPrototypeRuntimeFromCredentials(runtimeArgs({loadSdk:()=>sdk})),/^Error: prototype-runtime-unavailable$/);
 assert.deepEqual(calls.deleted,[app]);
});

test("synthetic hosted bootstrap rejects absent approval before credentials and arbitrary composition",async()=>{
 const {createSyntheticAiRuntimeFromCredentials,createRuntime}=require("./index.cjs");
 const {createAccountRuntimeHostedCandidate}=require("./accountRuntimeCandidate.cjs");
 let reads=0,loads=0;
 await assert.rejects(createSyntheticAiRuntimeFromCredentials(runtimeArgs({
  readProvenance:()=>{reads++;throw Error("unexpected");},
  readCredential:()=>{reads++;throw Error("unexpected");},loadSdk:()=>{loads++;throw Error("unexpected");}
 })),/synthetic-ai-launch-refused/);
 assert.equal(reads,0);assert.equal(loads,0);
 assert.throws(()=>createAccountRuntimeHostedCandidate({locallyEnabled:true},{scope:{}}),/unsafe-hosted-runtime-candidate/);
 const name="REFLECT_SYNTHETIC_AI_XAI_KEY",previous=process.env[name];
 try{process.env[name]="fixture-never-used";assert.throws(()=>createRuntime(),/synthetic-ai-requires-explicit-launch/);
  await assert.rejects(createPrototypeRuntimeFromCredentials(runtimeArgs({readProvenance:()=>{reads++;throw Error("unexpected");}})),/prototype-runtime-unavailable/);
 }finally{if(previous===undefined)delete process.env[name];else process.env[name]=previous;}
 assert.equal(reads,0);assert.equal(loads,0);
 console.log("C1_S3_SYNTHETIC_AI_BOOTSTRAP_REFUSAL_PASS");
});

test("approved synthetic hosted bootstrap composes actual scoped runtime without provider or SDK IO",async()=>{
 const {createSyntheticAiRuntimeFromCredentials,createSyntheticAiHostedListener}=require("./index.cjs");
 const {SYNTHETIC_AI_FLAGS}=require("../../scripts/staging-release-guard.cjs");
 const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");
 const hash=data=>crypto.createHash("sha256").update(data).digest("hex");
 const root=path.resolve(__dirname,"../.."),source="a".repeat(40);
 const rules="tests/staging/firestore.prototype-isolation.candidate.rules";
 const manifest={profile:"synthetic-ai-qa-v1",deployable:false,sourceHead:source,
  publicConfigKind:"owner-public-config",publicConfigSha256:"b".repeat(64),
  distSha256:"c".repeat(64),distFiles:5,toolchain:{node:"v22.23.5",npm:"10.9.9"},
  flags:SYNTHETIC_AI_FLAGS,rulesPath:rules,rulesConfigPath:"firebase.prototype-rules.json"};
 for(const [field,file] of Object.entries({rulesSha256:rules,rulesConfigSha256:"firebase.prototype-rules.json",
  hostingConfigSha256:"firebase.staging.json",railwayEntrySha256:"server/railway/index.cjs",
  railwayCandidateSha256:"server/railway/accountRuntimeCandidate.cjs",lockSha256:"package-lock.json",
  serverPackageSha256:"server/package.json",serverLockSha256:"server/package-lock.json"}))
  manifest[field]=hash(fs.readFileSync(path.join(root,file)));
 const raw=JSON.stringify(manifest),manifestSha256=hash(raw);
 const scope=JSON.stringify({sourceHead:source,manifestSha256,uid:"fixture-owner",
  bodySha256:["d".repeat(64)],expiresAtMs:Date.now()+60000});
 const env={RAILWAY_GIT_COMMIT_SHA:source,REFLECT_SYNTHETIC_AI_RELEASE_APPROVED_SHA:source,
  REFLECT_AI_APPROVED_PROJECT:PROJECT,REFLECT_AI_APP_CHECK_APP_ID:"1:599679789981:web:d4d8743dbff0fe40af1d74",
  REFLECT_AI_ALLOWED_ORIGIN:STAGE_ORIGIN,REFLECT_SYNTHETIC_AI_RELEASE_MANIFEST:raw,
  REFLECT_SYNTHETIC_AI_RELEASE_MANIFEST_SHA256:manifestSha256,
  REFLECT_SYNTHETIC_AI_LAUNCH_SCOPE:scope,REFLECT_SYNTHETIC_AI_APPROVED_SCOPE_SHA256:hash(scope),
  REFLECT_SYNTHETIC_AI_XAI_KEY:"fixture-never-used"};
 const saved=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
 const originalFetch=globalThis.fetch;
 const {sdk,calls,app}=fakeSdk();
 let runtime,reads=0,loads=0,network=0;
 try{
  Object.assign(process.env,env);
  globalThis.fetch=async()=>{network++;throw Error("UNEXPECTED_NETWORK");};
  runtime=await createSyntheticAiRuntimeFromCredentials(runtimeArgs({
   readCredential:()=>{reads++;return JSON.stringify(credential);},
   loadSdk:()=>{loads++;return sdk;}
  }));
  assert.equal(reads,1);assert.equal(loads,1);assert.equal(calls.cert,1);assert.equal(calls.created,1);
  const boundary={dispatch:createSyntheticAiHostedListener(runtime.dispatch)};
  const health=await probe(boundary,"/healthz","GET");
  assert.equal(health.status,200);
  // This health field describes local capability, not the live Firestore gate.
  assert.deepEqual(health.body,{status:"up",aiEnabled:true});
  for(const url of ["/v1/privacy/session-deletion","/v1/privacy/context-consent",
   "/v1/ai/goal-acceptance","/v1/ai/diagnostics","/v1/ai/attempt-status",
   "/v1/ai/reply-recovery","/v1/ai/session-memory-preview","/v1/ai/session-memory-reply"]){
   assert.equal((await probe(boundary,url)).status,204,url);
  }
  for(const url of ["/v1/ai/reply","/v1/ai/provider-diagnostics","/v1/privacy/context-preview",
   "/v1/ai/reply-recovery?x=1","/v1/ai/session-memory-reply/"])
   assert.equal((await probe(boundary,url)).status,404,url);
  for(const url of ["/v1/ai/reply-recovery","/v1/ai/session-memory-reply"])
   assert.equal((await probe(boundary,url,"POST")).status,401,url);
  await runtime.dispose();await runtime.dispose();
  assert.deepEqual(calls.deleted,[app]);
  assert.equal((await probe(boundary,"/healthz","GET")).status,503);
  assert.equal(network,0);
  console.log("C1_S3_SYNTHETIC_AI_BOOTSTRAP_POSITIVE_PASS");
 }finally{
  try{await runtime?.dispose();}
  finally{
   globalThis.fetch=originalFetch;
   for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
  }
 }
});
