#!/usr/bin/env node
"use strict";

/**
 * Emulator-only. Synthetic Auth accounts and content, NEVER real Firebase.
 * App Check itself is NOT emulated here. HTTP App Check negative cases are
 * independently tested by contextConsentHttp.test.cjs with injected verifiers.
 */
const assert = require("node:assert/strict");
const { createRequire } = require("node:module");
// Resolve Node's package exports from the isolated server workspace.
// Direct filesystem require('firebase-admin/app') bypasses exports resolution.
const serverRequire = createRequire(require.resolve("../../server/package.json"));
const { initializeApp, deleteApp } = serverRequire("firebase-admin/app");
const { getAuth } = serverRequire("firebase-admin/auth");
const { getFirestore, FieldValue } = serverRequire("firebase-admin/firestore");
const { createProvenanceRetention, JOB_ROOT, jobId } = require("../../server/privacy/provenanceRetention.cjs");
const {
  createContextConsentStore, PROJECT_ID, CONSENT_VERSION, SCOPE, TTL_MS, MAX_GRANTS_PER_DAY
} = require("../../server/privacy/contextConsent.cjs");
const { createSessionContextPreview } = require("../../server/privacy/sessionContextPreview.cjs");
const { createPreviewQuota } = require("../../server/privacy/contextPreviewQuota.cjs");
const { createAppCheckReplayGuard } = require("../../server/railway/appCheckReplayGuard.cjs");
const { createHash } = require("node:crypto");

const DEMO = "demo-reflect-context-consent";
const AUTH = "http://127.0.0.1:19099";
const FIRESTORE = "http://127.0.0.1:19081";
const ROOT = FIRESTORE + "/v1/projects/" + DEMO + "/databases/(default)/documents/";
const namespace = "reflect-8fdc8";
const grantId = "synthetic-grant-id-000001";
const sessionId = "synthetic-session-000001";
const nowMs = 1794340000000;

if (process.env.GCLOUD_PROJECT !== DEMO ||
    process.env.FIREBASE_AUTH_EMULATOR_HOST !== "127.0.0.1:19099" ||
    process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:19081" ||
    process.env.GOOGLE_APPLICATION_CREDENTIALS ||
    process.env.REFLECT_FIREBASE_SERVICE_ACCOUNT_JSON ||
    process.env.REFLECT_XAI_KEY ||
    process.env.REFLECT_CONTEXT_CONSENT_API_ENABLED === "yes") {
  throw Error("STOP: refuse non-ephemeral Firebase/Auth project or private credentials");
}
const app = initializeApp({ projectId: DEMO });
const db = getFirestore(app);

async function createIdentity() {
  const r = await fetch(AUTH + "/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ returnSecureToken: true })
  });
  assert.equal(r.status, 200, "Auth emulator signUp");
  const value = await r.json();
  assert.ok(value.localId && value.idToken);
  return { uid: value.localId, token: value.idToken };
}
async function rest(path, token, method = "GET", fields) {
  const r = await fetch(ROOT + path, {
    method, headers: {
      ...(token ? { authorization: "Bearer " + token } : {}),
      ...(fields ? { "content-type": "application/json" } : {})
    },
    ...(fields ? { body: JSON.stringify({ fields }) } : {}),
    signal: AbortSignal.timeout(12000)
  });
  return r.status;
}
async function main() {
  const a = await createIdentity(), b = await createIdentity();
  assert.notEqual(a.uid, b.uid);
  const auth = getAuth(app);
  const verifiedA = await auth.verifyIdToken(a.token, true);
  const verifiedB = await auth.verifyIdToken(b.token, true);
  assert.equal(verifiedA.uid, a.uid);
  assert.equal(verifiedB.uid, b.uid);
  const ownSession = `artifacts/${namespace}/users/${a.uid}/sessions/${sessionId}`;
  const privatePath = `_reflectAiPrivate/${namespace}/contextGrants/${a.uid}/grants/${grantId}`;
  const quotaPath = `_reflectAiPrivate/${namespace}/contextConsentQuotas/${a.uid}`;
  const previewQuotaPath = `_reflectAiPrivate/${namespace}/contextPreviewQuotas/${a.uid}`;
  await db.doc(ownSession).create({
    title: "Synthetic only",
    chatHistory: [{ content: "NEVER_SEND_THIS_TO_PROVIDER", role: "user" }]
  });
  assert.equal(await rest(ownSession, a.token), 200);
  assert.equal(await rest(ownSession, b.token), 403);

  // The root Rules are deliberately broader than candidate strict field rules;
  // the private consent root MUST still be denied to ALL browser identities.
  assert.equal(await rest(privatePath, a.token), 403);
  assert.equal(await rest(quotaPath, a.token), 403);
  assert.equal(await rest(quotaPath, b.token), 403);
  assert.equal(await rest(previewQuotaPath, a.token), 403);
  assert.equal(await rest(previewQuotaPath, b.token), 403);
  assert.equal(await rest(privatePath, b.token), 403);
  assert.equal(await rest(privatePath, null), 403);
  assert.equal(await rest(privatePath, a.token, "PATCH", {
    status: { stringValue: "active" }
  }), 403);
  assert.equal(await rest(privatePath, b.token, "PATCH", {
    status: { stringValue: "active" }
  }), 403);

  // Real Firestore Emulator transactions: one token must be accepted once
  // across two independently instantiated Railway guards (same private DB).
  // This synthetic token is NOT an actual Firebase App Check credential.
  const mockToken = "synthetic-emulator-app-check-token-00001";
  const mockClaims = {
    alreadyConsumed: false, token: { exp: Math.floor(nowMs / 1000) + 300 }
  };
  const replayA = createAppCheckReplayGuard({
    db, projectId: PROJECT_ID, clock: () => nowMs
  });
  const replayB = createAppCheckReplayGuard({
    db, projectId: PROJECT_ID, clock: () => nowMs
  });
  const firstAndReplay = await Promise.all([
    replayA.consume(mockToken, mockClaims),
    replayB.consume(mockToken, mockClaims)
  ]);
  assert.deepEqual(firstAndReplay.sort(), [false, true]);
  assert.equal(await replayA.consume(mockToken, mockClaims), false);
  const tokenDigest = createHash("sha256").update(mockToken, "utf8").digest("hex");
  const privateReplayPath =
    "_reflectAiPrivate/" + namespace + "/appCheckReplayTokens/" + tokenDigest;
  const replayDoc = await db.doc(privateReplayPath).get();
  assert.equal(replayDoc.exists, true);
  assert.equal(replayDoc.data().expiresAt.toMillis(), mockClaims.token.exp * 1000);
  assert.equal(JSON.stringify(replayDoc.data()).includes(mockToken), false);
  assert.equal(await rest(privateReplayPath, a.token), 403);
  assert.equal(await rest(privateReplayPath, b.token), 403);
  assert.equal(await rest(privateReplayPath, null), 403);

  const store = createContextConsentStore({
    db, projectId: PROJECT_ID, clock: () => nowMs
  });
  const principal = { uid: verifiedA.uid,
    projectId: PROJECT_ID, appCheckVerified: true };
  const command = {
    action: "grant", grantId, scope: SCOPE, sourceId: sessionId,
    consentVersion: CONSENT_VERSION
  };
  const previewer = createSessionContextPreview({
    db, consentStore: store, projectId: PROJECT_ID
  });
  // Default-off, even though the exact source already exists.
  const target = { uid: verifiedA.uid, grantId, scope: SCOPE, sourceId: sessionId };
  assert.deepEqual((await store.list(principal)).grants, []);
  assert.equal(await store.check(target), false);
  await assert.rejects(() => previewer.preview({
    principal, grantId, sourceId: sessionId, scope: SCOPE
  }), { code: "permission-denied" });

  const created = await store.execute(command, principal);
  assert.equal(created.status, "active");
  assert.equal(created.expiresAtMs, nowMs + TTL_MS);
  assert.equal(await store.check({
    uid: verifiedA.uid, grantId, scope: SCOPE, sourceId: sessionId
  }), true);
  assert.equal(await store.check({
    uid: verifiedB.uid, grantId, scope: SCOPE, sourceId: sessionId
  }), false);
  const listing = await store.list(principal);
  assert.equal(listing.grants.length, 1);
  assert.equal(listing.grants[0].sourceId, sessionId);
  assert.equal(JSON.stringify(listing).includes("NEVER_SEND_THIS_TO_PROVIDER"), false);

  // Privileged, provider-disconnected preview: the actual Admin source read
  // is allowed only with the exact active owner grant. No HTTP endpoint.
  const preview = await previewer.preview({
    principal, grantId, sourceId: sessionId, scope: SCOPE
  });
  assert.equal(preview.providerDispatchAllowed, false);
  assert.equal(preview.disclosureRequired, true);
  assert.equal(preview.turns.length, 1);
  assert.equal(preview.turns[0].content, "NEVER_SEND_THIS_TO_PROVIDER");
  // The extra read quota stays Admin-private and is per verified owner.
  const quota = createPreviewQuota({ db, projectId: PROJECT_ID, clock: () => nowMs });
  assert.equal(await quota.consume(verifiedA.uid), true);
  assert.equal(await rest(previewQuotaPath, a.token), 403);
  assert.equal(await rest(previewQuotaPath, b.token), 403);
  await assert.rejects(() => previewer.preview({
    principal: { ...principal, uid: verifiedB.uid },
    grantId, sourceId: sessionId, scope: SCOPE
  }), { code: "permission-denied" });
  assert.equal(await rest(privatePath, a.token), 403);
  // A second service instance revokes the real persisted grant after the
  // first real check returns true, before the pending preview reads its source.
  // The controlled interleaving is synthetic; both consent checks and the
  // revoke are real Firestore Emulator operations, not mocked grant values.
  const secondStore = createContextConsentStore({
    db, projectId: PROJECT_ID, clock: () => nowMs
  });
  const observedChecks = [];
  let revokeResult;
  const pendingPreviewer = createSessionContextPreview({
    db, projectId: PROJECT_ID,
    consentStore: { async check(request) {
      const active = await store.check(request);
      observedChecks.push({ request, active });
      if (observedChecks.length === 1) {
        revokeResult = await secondStore.execute({
          action: "revoke", grantId
        }, principal);
      }
      return active;
    } }
  });
  await assert.rejects(() => pendingPreviewer.preview({
    principal, grantId, sourceId: sessionId, scope: SCOPE
  }), { code: "permission-denied" });
  // Assert outside the callback: the preview intentionally translates
  // check exceptions to permission-denied, so assertions inside it could
  // incorrectly satisfy the expected rejection.
  assert.equal(revokeResult?.status, "revoked");
  assert.deepEqual(observedChecks, [
    { request: target, active: true },
    { request: target, active: false }
  ], "pending preview must recheck the exact grant after reading source");
  assert.equal(await secondStore.check(target), false);
  assert.deepEqual((await secondStore.list(principal)).grants, []);
  assert.equal(await store.check({
    uid: verifiedA.uid, grantId, scope: SCOPE, sourceId: sessionId
  }), false);
  assert.deepEqual((await store.list(principal)).grants, []);
  await assert.rejects(() => previewer.preview({
    principal, grantId, sourceId: sessionId, scope: SCOPE
  }), { code: "permission-denied" });
  assert.equal(await rest(privatePath, a.token), 403);

  // The first, now revoked grant still counts toward the 12 grants/day quota.
  for (let i = 1; i < MAX_GRANTS_PER_DAY; i += 1) {
    const issued = await store.execute({
      ...command, grantId: `synthetic-quota-grant-${String(i).padStart(6, "0")}`
    }, principal);
    assert.equal(issued.status, "active");
  }
  await assert.rejects(() => store.execute({
    ...command, grantId: "synthetic-grant-id-overflow"
  }, principal), { code: "resource-exhausted" });
  const issuedQuota = await db.doc(quotaPath).get();
  assert.equal(issuedQuota.data().issuedCount, MAX_GRANTS_PER_DAY);
  assert.equal((await store.list(principal)).grants.length, MAX_GRANTS_PER_DAY - 1);
  assert.equal(await rest(quotaPath, a.token), 403);

  // An existing active grant must not turn a deleted source into a preview.
  // This is exact source absence only, not full derived-data erasure.
  const remainingGrantId = "synthetic-quota-grant-000001";
  const remainingTarget = { ...target, grantId: remainingGrantId };
  assert.equal(await secondStore.check(remainingTarget), true);
  await db.doc(ownSession).delete();
  assert.equal((await db.doc(ownSession).get()).exists, false);
  await assert.rejects(() => previewer.preview({
    principal, grantId: remainingGrantId, sourceId: sessionId, scope: SCOPE
  }), { code: "not-found" });
  console.log("C1_S3_CONSENT_REVOKE_INTERLEAVING_PASS");

  // Secure deletion uses the actual retention service, not a fabricated
  // tombstone. A privileged fixture restoration deliberately simulates
  // a stale backup writer; existing grant records and quota must not
  // resurrect access. All SDK I/O is bound to the guarded demo project.
  const restoredFixture = { title: "Synthetic restored source",
    chatHistory: [{ role: "user", content: "SYNTHETIC_RESTORED_SOURCE" }] };
  await db.doc(ownSession).create(restoredFixture);
  const foreignSession = `artifacts/${namespace}/users/${b.uid}/sessions/${sessionId}`;
  await db.doc(foreignSession).create(restoredFixture);
  const foreignPrincipal = { ...principal, uid: verifiedB.uid };
  assert.equal((await secondStore.execute(command, foreignPrincipal)).status, "active");
  const retention = createProvenanceRetention({
    db, projectId: PROJECT_ID, deleteField: () => FieldValue.delete()
  });
  assert.deepEqual(await retention.revokeAndDeleteSession({
    sessionId, confirmed: true
  }, principal), {revoked:true,retentionStatus:"pending",derivedDataStatus:"not-scheduled",providerSettlement:"unverified"});
  const marker = `_reflectAiPrivate/${namespace}/attemptOwners/${a.uid}/sessions/${sessionId}`;
  assert.equal((await db.doc(ownSession).get()).exists, false);
  assert.equal((await db.doc(marker).get()).data().provenanceRevoked, true);
  assert.equal((await db.doc(JOB_ROOT + "/" + jobId(a.uid,sessionId)).get()).data().status, "pending");
  assert.equal(await secondStore.check(remainingTarget), false);
  assert.deepEqual((await secondStore.list(principal)).grants, []);
  await db.doc(ownSession).create(restoredFixture);
  assert.equal(await secondStore.check(remainingTarget), false);
  await assert.rejects(() => previewer.preview({
    principal, grantId: remainingGrantId, sourceId: sessionId, scope: SCOPE
  }), { code: "permission-denied" });
  await assert.rejects(() => secondStore.execute({
    ...command, grantId: remainingGrantId
  }, principal), { code: "permission-denied" });
  await assert.rejects(() => secondStore.execute({
    ...command, grantId: "synthetic-regrant-after-delete"
  }, principal), { code: "permission-denied" });
  assert.deepEqual((await secondStore.list(principal)).grants, []);
  assert.deepEqual((await db.doc(quotaPath).get()).data(), issuedQuota.data());
  assert.equal(await secondStore.check({ ...target, uid: verifiedB.uid }), true);
  assert.equal((await secondStore.list(foreignPrincipal)).grants.length, 1);
  assert.equal((await db.doc(foreignSession).get()).exists, true);
  // Clear the deliberately restored source via the real idempotent path.
  assert.deepEqual(await retention.revokeAndDeleteSession({
    sessionId, confirmed: true
  }, principal), {revoked:true,retentionStatus:"pending",derivedDataStatus:"not-scheduled",providerSettlement:"unverified"});
  assert.equal((await db.doc(ownSession).get()).exists, false);
  console.log("C1_S3_DELETED_SOURCE_GRANT_FENCE_PASS");
  await integratedMemoryReply();
  console.log("PASS: synthetic Auth, Firestore replay transactions, owner Rules, Admin grant/revoke, browser denial");
}

/** Actual HTTP listeners + real emulator Auth and Admin transactions.
 * App Check and entitlement are explicitly synthetic fixture boundaries.
 * The runtime candidate's hard-disabled provider wiring is NOT modified.
 */
async function integratedMemoryReply(){
 const {Readable}=require("node:stream");
 const {randomUUID}=require("node:crypto");
 const {createConsentHttpListener}=require("../../server/privacy/contextConsentHttp.cjs");
 const {createSessionMemoryPreviewHttpListener}=require("../../server/ai/sessionMemoryPreviewHttp.cjs");
 const {createSessionMemoryAdapter}=require("../../server/ai/sessionMemory.cjs");
 const {createMemoryReplyHandler,APP_ID}=require("../../server/ai/memoryReply.cjs");
 const {createRequestListener}=require("../../server/railway/index.cjs");
 const {CONSENT_VERSION:MESSAGE_CONSENT}=require("../../server/ai/policy.cjs");
 const {VERSION}=require("../../server/ai/interactionContract.cjs");
 const {estimateReservationTicks}=require("../../server/ai/xaiCost.cjs");
 const {ORDINARY_ACCOUNTING_VERSION}=require("../../server/ai/hostedBudget.cjs");
 const auth=getAuth(app),origin="https://reflect-ai-staging.web.app",root="_reflectAiPrivate/reflect-8fdc8/";
 const facade={projectId:PROJECT_ID,doc:p=>db.doc(p),collection:p=>db.collection(p),runTransaction:(...args)=>db.runTransaction(...args)};
 const common={db:facade,projectId:PROJECT_ID,clock:()=>nowMs,accountFenceEnabled:true};
 const store=createContextConsentStore(common),quota=createPreviewQuota(common);
 const memory=createSessionMemoryAdapter({...common,consentStore:store});
 const replay=createAppCheckReplayGuard({db,projectId:PROJECT_ID,clock:()=>nowMs});
 const owner=await createIdentity(),foreign=await createIdentity(),revokedOwner=await createIdentity(),
  inflightOwner=await createIdentity(),deletedOwner=await createIdentity();
 const verifyAuth=token=>auth.verifyIdToken(token,true);
 const verifyAppCheck=async token=>{
  const claims={alreadyConsumed:false,token:{exp:Math.floor(nowMs/1000)+300}};
  return {appId:APP_ID,alreadyConsumed:!await replay.consume(token,claims)};
 };
 // Test-only ACL for the three anonymous emulator identities. Do not
 // represent this as actual production entitlement or signed App Check.
 const authorizeAccount=async p=>[owner.uid,foreign.uid,revokedOwner.uid,inflightOwner.uid,deletedOwner.uid].includes(p.uid);
 const trust={verifyAuth,verifyAppCheck,authorizeAccount};
 const consentRoute=createConsentHttpListener({...trust,execute:(body,p)=>store.execute(body,p),list:p=>store.list(p)});
 const previewRoute=createSessionMemoryPreviewHttpListener({...trust,rateLimit:uid=>quota.consume(uid),preview:args=>memory.preview(args)});
 async function post(listener,path,body,identity,token="fixture-"+randomUUID()){
  const payload=Buffer.from(JSON.stringify(body)),req=Readable.from([payload]);
  Object.assign(req,{url:path,method:"POST",headers:{origin,"content-type":"application/json","content-length":String(payload.length),authorization:"Bearer "+identity.token,"x-firebase-appcheck":token}});
  const res={writeHead(status){this.status=status;},end(raw){this.body=JSON.parse(raw);}};
  await listener(req,res);return res;
 }
 const consentPath="/v1/privacy/context-consent",previewPath="/v1/ai/session-memory-preview",replyPath="/v1/ai/session-memory-reply";
 const flag=db.doc(root+"runtimeFlags/ai");
 assert.equal((await flag.get()).exists,false);
 await flag.set({enabled:true});
 let calls=0,keys=0;
 const prior="SYNTHETIC_APPROVED_HISTORY",foreignText="SYNTHETIC_FOREIGN_HISTORY";
 const message="Сегодня был тяжёлый день. Я просто хочу записать, что меня расстроило, не нужно давать решение";
 const responseText="Вы можете рассказать, что именно расстроило.";
 const sourceId="integrated-memory";
 const makeSession=identity=>db.doc("artifacts/reflect-8fdc8/users/"+identity.uid+"/sessions/"+sourceId);
 await makeSession(foreign).set({ownerUid:foreign.uid,chatHistory:[{id:"prior",role:"user",content:foreignText}]});
 for(const [identity,mode] of [[owner,"allowed"],[revokedOwner,"revoked"],[inflightOwner,"inflight"],[deletedOwner,"deleted"]]){
  const requestId=randomUUID(),grantId="grant-"+randomUUID(),sourceTurnId="user-"+requestId;
  const session=makeSession(identity),initial={ownerUid:identity.uid,chatHistory:[{id:"prior",role:"user",content:prior}]};
  await session.set(initial);
  const command={action:"grant",grantId,sourceId,scope:SCOPE,consentVersion:CONSENT_VERSION};
  assert.equal((await post(consentRoute,consentPath,command,identity)).status,200);
  const previewInput={grantId,sourceId,scope:SCOPE,requestId,message};
  const preview=await post(previewRoute,previewPath,previewInput,identity);
  assert.equal(preview.status,200);assert.equal(preview.body.providerDispatchAllowed,false);
  assert.equal(preview.body.turns[0].content,prior);assert.ok(/^[a-f0-9]{64}$/.test(preview.body.approvalDigest));
  assert.equal((await post(previewRoute,previewPath,previewInput,foreign)).status,403);
  const committed={...initial,chatHistory:[...initial.chatHistory,{id:sourceTurnId,role:"user",content:message}]};
  await session.set(committed);
  let revokeStatus=null,abortObserved=false,deleteResult=null,wireBytes=null;
  const handler=createMemoryReplyHandler({...common,appId:APP_ID,consentStore:store,
   readSecret:async()=>{
    keys++;
    if(mode==="revoked"){
     const result=await post(consentRoute,consentPath,{action:"revoke",grantId},identity);
     revokeStatus=result.status;
     assert.equal(result.body.status,"revoked");
    }
    return "xai-"+"X".repeat(40);
   },
   transport:async(url,options)=>{
    calls++;
    assert.notEqual(mode,"revoked");assert.equal(url,"https://api.x.ai/v1/responses");
    wireBytes=Buffer.byteLength(options.body,"utf8");
    const body=JSON.parse(options.body);
    assert.equal(body.store,false);assert.equal(body.input.at(-1).content,message);
    assert.ok(JSON.stringify(body.input).includes(prior));
    assert.ok(!JSON.stringify(body.input).includes(foreignText));
    if(mode==="inflight"){
     const result=await post(consentRoute,consentPath,{action:"revoke",grantId},identity);
     revokeStatus=result.status;
     return new Promise((resolve,reject)=>{
      const abort=()=>{abortObserved=true;clearTimeout(watchdog);reject(Error("synthetic-abort"));};
      const watchdog=setTimeout(()=>reject(Error("synthetic watchdog")),8000);
      if(options.signal.aborted)abort();
      else options.signal.addEventListener("abort",abort,{once:true});
     });
    }
    if(mode==="deleted"){
     const retention=createProvenanceRetention({db:facade,projectId:PROJECT_ID,deleteField:()=>FieldValue.delete()});
     deleteResult=await retention.revokeAndDeleteSession({sessionId:sourceId,confirmed:true},{uid:identity.uid});
    }
    const answer={version:VERSION,answer:responseText,intent:"vent",stage:"synthesize",clarifyingQuestion:"",
     insights:[],recommendationCandidates:[],goalCandidates:[],sourceRefs:["current-message"],unknowns:[],safetyFlags:[]};
    return new Response(JSON.stringify({model:"grok-4.3",status:"completed",output:[{type:"message",role:"assistant",content:[{type:"output_text",text:JSON.stringify(answer)}]}],
     usage:{input_tokens:120,output_tokens:28,cost_in_usd_ticks:195000}}),{status:200,headers:{"content-type":"application/json"}});
   }});
  const listener=createRequestListener({...trust,ready:()=>true,allowProvider:()=>true,checkRuntime:async()=>true,
   checkProvider:async()=>{throw Error("no diagnostics");},handleReply:async()=>{throw Error("no fallback");},contextReplyEnabled:true,handleContextReply:handler});
  const reply={requestId,message,sessionId:sourceId,sourceTurnId,grantId,approvedDigest:preview.body.approvalDigest,externalHistoryApproved:true,
   consent:{granted:true,scope:"one-message",version:MESSAGE_CONSENT}};
  const out=await post(listener,replyPath,reply,identity);
  const receipt=db.doc(root+"attemptOwners/"+identity.uid+"/sessions/"+sourceId+"/turns/"+sourceTurnId);
  const ledger=db.doc(root+"requestLedger/"+createHash("sha256").update("request\0"+identity.uid+"\0"+requestId).digest("hex"));
  const entry=(await ledger.get()).data(),record=(await receipt.get()).data();
  const fp=entry.assembledRequestFootprint;
  assert.equal(entry.accountingVersion,ORDINARY_ACCOUNTING_VERSION);
  assert.equal(entry.contextMode,"consented-session");
  assert.equal(fp.estimatedInputTokens,Math.ceil(fp.serializedBytes/2));
  assert.equal(fp.maxOutputTokens,1024);
  assert.equal(entry.reservedTokens,fp.estimatedInputTokens+fp.maxOutputTokens);
  assert.equal(entry.reservedUsdTicks,estimateReservationTicks(fp.estimatedInputTokens,fp.maxOutputTokens));
  if(wireBytes!==null)assert.equal(fp.serializedBytes,wireBytes);
  assert.equal((await db.doc(root+"providerAdmissions/"+identity.uid).get()).data().active.length,
   mode==="inflight"||mode==="deleted"?1:0);
  if(mode==="allowed"){
   assert.equal(out.status,200);assert.equal(out.body.text,responseText);assert.equal(out.body.persistedByServer,true);
   assert.equal(record.status,"persisted_reply");assert.equal(entry.actualUsdTicks,195000);assert.equal(entry.status,"completed");
   assert.equal((await session.get()).data().chatHistory.length,3);
   assert.equal((await post(listener,replyPath,reply,identity)).status,403);
   assert.equal((await post(consentRoute,consentPath,{action:"revoke",grantId},identity)).status,200);
  }else{
   assert.equal(out.status,403);assert.deepEqual(out.body,{error:"permission-denied"});
   if(mode==="deleted"){
    assert.deepEqual(deleteResult,{revoked:true,retentionStatus:"pending",derivedDataStatus:"not-scheduled",providerSettlement:"unverified"});
    assert.equal((await session.get()).exists,false);
    assert.equal((await db.doc(root+"attemptOwners/"+identity.uid+"/sessions/"+sourceId).get()).data().provenanceRevoked,true);
   }else{
    assert.equal(revokeStatus,200);
    assert.deepEqual((await session.get()).data(),committed);
   }
   if(mode==="inflight")assert.equal(abortObserved,true);
   assert.equal(entry.status,"failed");assert.equal(entry.actualUsdTicks,mode==="revoked"?0:null);
   assert.equal(entry.settlementState,mode==="revoked"?"not-dispatched":"unknown-hold");
   // Revocation during secret resolution is before the trusted transport
   // boundary. In-flight revocation/deletion remain potentially billable
   // and retain their admission ticket. Only certified pre-dispatch releases its hold.
   assert.equal(record.billedPossible,mode!=="revoked",mode);
   assert.equal(record.status,mode==="revoked"?"failed_before_provider":"failed_after_provider",mode);
  }
  assert.equal((await post(previewRoute,previewPath,previewInput,identity)).status,403);
  assert.equal((await post(listener,replyPath,reply,identity)).status,403);
  assert.equal((await post(consentRoute,consentPath,{action:"list"},identity)).body.grants.length,0);
 }
 assert.equal(keys,4);assert.equal(calls,3);
 console.log("C1_S3_INFLIGHT_CONTEXT_REVOCATION_PASS");
 // Exercise the remaining commit boundary directly with actual recovery
 // and transaction reads, independent of provider timing. The real
 // listener's allowed path above also uses the newly wired guard.
 const {createAiTurnRecovery}=require("../../server/ai/aiTurnRecovery.cjs");
 const recovery=createAiTurnRecovery(common);
 for(const mode of ["revoked","edited","active"]){
  const identity=await createIdentity(),requestId=randomUUID(),grantId="grant-"+randomUUID();
  const sourceTurnId="user-"+requestId,sourceId="commit-boundary";
  const session=db.doc("artifacts/reflect-8fdc8/users/"+identity.uid+"/sessions/"+sourceId);
  const principal={uid:identity.uid,projectId:PROJECT_ID,appCheckVerified:true};
  const target={principal,grantId,sourceId,requestId,message};
  const initial={ownerUid:identity.uid,chatHistory:[{id:"prior",role:"user",content:prior}]};
  await session.set(initial);
  await store.execute({action:"grant",grantId,sourceId,scope:SCOPE,consentVersion:CONSENT_VERSION},principal);
  const preview=await memory.preview(target);
  const approved={...target,approvedDigest:preview.approvalDigest};
  const committed={...initial,chatHistory:[...initial.chatHistory,{id:sourceTurnId,role:"user",content:message}]};
  await session.set(committed);
  const attempt=await recovery.claim({uid:identity.uid,sessionId:sourceId,sourceTurnId,requestId,message,retryConfirmed:false});
  await recovery.providerStarted(attempt);
  await memory.authorize(approved);
  if(mode==="revoked")await store.execute({action:"revoke",grantId},principal);
  if(mode==="edited")await session.update({chatHistory:[{...initial.chatHistory[0],content:"SYNTHETIC_CHANGED"},committed.chatHistory[1]]});
  const receipt=db.doc(root+"attemptOwners/"+identity.uid+"/sessions/"+sourceId+"/turns/"+sourceTurnId);
  const before=(await session.get()).data(),beforeReceipt=(await receipt.get()).data();
  const persist=()=>recovery.persistReply(attempt,{text:responseText},(tx,stored)=>memory.authorizeCommit(tx,approved,stored));
  if(mode==="active"){
   assert.equal(await persist(),"assistant-"+requestId);
   assert.equal((await session.get()).data().chatHistory.length,3);
   assert.equal((await receipt.get()).data().status,"persisted_reply");
   assert.equal(await memory.authorizeDelivery(approved,responseText),true);
   await assert.rejects(()=>memory.authorizeDelivery(approved,"SYNTHETIC_WRONG_REPLY"),{code:"permission-denied"});
   await store.execute({action:"revoke",grantId},principal);
   await assert.rejects(()=>memory.authorizeDelivery(approved,responseText),{code:"permission-denied"});
   assert.equal((await receipt.get()).data().status,"persisted_reply");
   assert.equal((await session.get()).data().chatHistory.length,3);
  }else{
   await assert.rejects(persist,{code:"permission-denied"});
   assert.deepEqual((await session.get()).data(),before);
   assert.deepEqual((await receipt.get()).data(),beforeReceipt);
   await recovery.finishFailed(attempt,{beforeProvider:false});
   assert.equal((await receipt.get()).data().status,"failed_after_provider");
  }
 }
 console.log("C1_S3_REPLY_COMMIT_CONSENT_FENCE_PASS");
 console.log("C1_S3_POST_COMMIT_DELIVERY_FENCE_PASS");
 assert.equal((await makeSession(foreign).get()).data().chatHistory[0].content,foreignText);
 console.log("C1_S3_SIGNED_LISTENER_MEMORY_LIFECYCLE_PASS");
 // All fixtures belong exclusively to the disposable emulator process.
}

main().catch(error => {
  console.error("Context consent emulator QA failed:", error.message);
  process.exitCode = 1;
}).finally(async () => {
  await deleteApp(app);
});
