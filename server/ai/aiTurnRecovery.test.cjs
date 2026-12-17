"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createAiTurnRecovery, validateAttemptPayload,
  validateStatusBody, publicState, LEASE_MS } = require("./aiTurnRecovery.cjs");

const UID = "synthetic-eric", SID = "session-eric-abc123";
const ID1 = "request-original-0001", ID2 = "request-retry-0000002";
const TEXT = "Я затягиваю запуск. Можно обсудить следующий шаг?";
const USER_ID = "user-" + ID1;
const sessionPath = uid => `artifacts/reflect-8fdc8/users/${uid}/sessions/${SID}`;
const receiptPath = uid => `_reflectAiPrivate/reflect-8fdc8/attemptOwners/${uid}/sessions/${SID}/turns/${USER_ID}`;
const clone = obj => structuredClone(obj);
const {requestLedgerPath,ORDINARY_ACCOUNTING_VERSION}=require("./hostedBudget.cjs");
const knownLedger=(requestId=ID1,contextMode="single-message")=>({accountingVersion:ORDINARY_ACCOUNTING_VERSION,contextMode,status:"failed",settlementState:"actual-settled",actualUsdTicks:195000,certifiedNoDispatch:false});

class MemoryDb {
  constructor() { this.projectId = 'reflect-ai-staging'; this.docs = new Map(); this.tail = Promise.resolve(); this.reads = []; }
  seed(uid = UID) {
    this.docs.set(sessionPath(uid), {
      chatHistory: [{ id: USER_ID, role: "user", content: TEXT }],
      title: "Затягиваю запуск", ownerUid: uid
    });
  }
  doc(path) {
    const db = this;
    return {
      path, async get() {
        db.reads.push(path);
        const data = db.docs.get(path);
        return { exists: Boolean(data), data: () => clone(data) };
      }
    };
  }
  collection(path) {return {doc:id=>({...this.doc(path+"/"+id),collection:name=>this.collection(path+"/"+id+"/"+name)})};}
  runTransaction(work) {
    // Synchronous serial commit model: assertions for double-click locking.
    const execute = async () => {
      const writes = [];
      const dbHas=path=>this.docs.has(path);
      const tx = {
        get: ref => ref.get(),
        set(ref, value) { writes.push(["set", ref.path, clone(value)]); },
        update(ref, value) { writes.push(["update", ref.path, clone(value)]); },
        create(ref,value) {if(dbHas(ref.path))throw Error("already exists");writes.push(["set",ref.path,clone(value)]);}
      };
      const result = await work(tx);
      for (const [kind, path, value] of writes) {
        if (kind === "update" && !this.docs.has(path)) throw Error("missing");
        this.docs.set(path, kind === "set" ? value : {
          ...this.docs.get(path), ...value
        });
      }
      return result;
    };
    const next = this.tail.then(execute, execute);
    this.tail = next.catch(() => {});
    return next;
  }
}
const setup = (provenance = null, accountFenceEnabled = false) => {
  let time = Date.parse("2026-11-13T13:00:00Z");
  const db = new MemoryDb(); db.seed();
  const store = createAiTurnRecovery({
    db, projectId: "reflect-ai-staging", clock: () => time, provenance, accountFenceEnabled
  });
  return { store, db, tick: ms => { time += ms; } };
};
const params = (requestId = ID1, retryConfirmed = false, uid = UID) => ({
  uid, sessionId: SID, sourceTurnId: USER_ID,
  requestId, message: TEXT, retryConfirmed
});
const forbid = (run, code = "already-exists") =>
  assert.rejects(run, e => e?.code === code);

test("P0: owner-persisted user turn -> single provider attempt -> durable reply + receipt", async () => {
  const { store, db } = setup();
  const attempt = await store.claim(params());
  let status = await store.status({ uid: UID, sessionId: SID, sourceTurnId: USER_ID });
  assert.equal(status.status, "provider_pending");
  assert.equal(status.canRetry, false);
  await store.providerStarted(attempt);
  await store.persistReply(attempt, {
    text: "Достаточно одной проверяемой версии.",
    interaction: { version: "reflect.interaction.v1", stage: "synthesize" }
  });
  status = await store.status({ uid: UID, sessionId: SID, sourceTurnId: USER_ID });
  assert.equal(status.status, "persisted_reply");
  assert.equal(status.billedPossible, true);
  assert.equal(status.canRetry, false);
  assert.equal(status.assistantTurnId, "assistant-" + ID1);
  const turns = db.docs.get(sessionPath(UID)).chatHistory;
  assert.equal(turns.length, 2);
  assert.equal(turns[1].sourceTurnId, USER_ID);
  assert.equal(turns[1].content, "Достаточно одной проверяемой версии.");
  assert.equal(turns[1].interaction.version, "reflect.interaction.v1");
  assert(receiptPath(UID).startsWith("_reflectAiPrivate/reflect-8fdc8/"));
  assert(!receiptPath(UID).startsWith(sessionPath(UID)));
  assert(!JSON.stringify(db.docs.get(receiptPath(UID))).includes(TEXT));
  assert(!JSON.stringify(db.docs.get(receiptPath(UID))).includes("Достаточно одной"));
  await forbid(() => store.claim(params(ID2, true)));
});

test("A5 failed generation requires settled ledger, explicit consent and a fresh ID", async () => {
  const { store, db } = setup();
  const first = await store.claim(params());
  await store.providerStarted(first);
  await store.finishFailed(first, { error: { code: "invalid-provider-response" } });
  const old = await store.status({ uid: UID, sessionId: SID, sourceTurnId: USER_ID });
  assert.deepEqual([old.status, old.billedPossible, old.canRetry, old.errorCode],
    ["failed_after_provider", true, false, "invalid-provider-response"]);
  assert.equal(old.settlement,"unknown");
  await forbid(()=>store.claim(params(ID2,true)));
  db.docs.set(requestLedgerPath(UID,ID1),knownLedger());
  const confirmed=await store.status({uid:UID,sessionId:SID,sourceTurnId:USER_ID});
  assert.equal(confirmed.settlement,"settled");assert.equal(confirmed.canRetry,true);
  await forbid(() => store.claim(params(ID2, false)), "permission-denied");
  const second = await store.claim(params(ID2, true));
  await store.providerStarted(second);
  await store.persistReply(second, { text: "Восстановленная после явного повтора идея." });
  assert.equal(db.docs.get(sessionPath(UID)).chatHistory.length, 2);
  assert.equal(db.docs.get(sessionPath(UID)).chatHistory.filter(t=>t.role==="user").length, 1);
  assert.equal(db.docs.get(receiptPath(UID)).attemptsCount, 2);
  await forbid(() => store.claim(params(ID2, true)));
});

test("P0: double click / concurrent tabs cannot launch a second pending provider call", async () => {
  const { store } = setup();
  const results = await Promise.allSettled([
    store.claim(params(ID1)),
    store.claim(params(ID2, true))
  ]);
  assert.equal(results.filter(x => x.status === "fulfilled").length, 1);
  assert.equal(results.filter(x => x.status === "rejected").length, 1);
  const current = await store.status({ uid: UID, sessionId: SID, sourceTurnId: USER_ID });
  assert.equal(current.status, "provider_pending");
  assert.equal(current.canRetry, false);
});

test("A5 lease expiration never proves settlement or authorizes another generation", async () => {
  const { store, tick, db } = setup();
  const original = await store.claim(params());
  await store.providerStarted(original);
  await forbid(() => store.claim(params(ID2, true)));
  tick(LEASE_MS + 1);
  const state = await store.status({ uid: UID, sessionId: SID, sourceTurnId: USER_ID });
  assert.equal(state.status, "outcome_unknown");
  assert.equal(state.billedPossible, true);
  assert.equal(state.canRetry,false);assert.equal(state.settlement,"unknown");
  await forbid(()=>store.claim(params(ID2,true)));
  assert.equal(db.docs.get(receiptPath(UID)).requestId,ID1);
  await store.persistReply(original,{text:"Поздний подтверждённый ответ"});
  assert.equal(db.docs.get(sessionPath(UID)).chatHistory.length,2);
});

test("P0: request rejected BEFORE provider does not carry charge claim", async () => {
  const { store } = setup();
  const attempt = await store.claim(params());
  await store.finishFailed(attempt, { beforeProvider: true,
    error: { code: "resource-exhausted" } });
  const state = await store.status({ uid: UID, sessionId: SID, sourceTurnId: USER_ID });
  assert.equal(state.status, "failed_before_provider");
  assert.equal(state.billedPossible, false);
  assert.equal(state.canRetry, true);
});

test("P0: free status never discloses owner text and denies Jack/Eric crossing", async () => {
  const { store, db } = setup();
  const untracked = await store.status({ uid: UID, sessionId: SID, sourceTurnId: USER_ID });
  assert.deepEqual([untracked.status, untracked.billedPossible, untracked.canRetry],
    ["not_tracked", true, false]); // historical attempt cannot be proven unbilled
  assert.equal(JSON.stringify(untracked).includes(TEXT), false);
  await forbid(() => store.status({ uid: "synthetic-jack",
    sessionId: SID, sourceTurnId: USER_ID }), "not-found");
  assert(db.reads.every(path => !path.startsWith("artifacts/production")));
});

test("P0: unknown/malformed input cannot claim a saved owner message", async () => {
  const { store, db } = setup();
  await forbid(() => store.claim({ ...params(), message: "Подмена текста" }), "permission-denied");
  await forbid(() => store.claim({ ...params(), sourceTurnId: "user-not-matched" }),
    "invalid-argument");
  await forbid(() => store.claim({ ...params(), uid: "../other-user" }),
    "invalid-argument");
  db.docs.get(sessionPath(UID)).chatHistory.push({
    id: "assistant-legacy", role: "assistant", content: "Ответ есть"
  });
  await forbid(() => store.claim(params()), "already-exists");
});

test("P0: strict new request shape never accepts other history, custom model or silent retries", () => {
  const base = { requestId: ID1, message: TEXT,
    consent: { granted: true, version: "2026-11-07", scope: "one-message" },
    sessionId: SID, sourceTurnId: USER_ID };
  assert.equal(validateAttemptPayload(base).retryConfirmed, false);
  assert.equal(validateAttemptPayload({ ...base, retryConfirmed: true }).retryConfirmed, true);
  assert.throws(() => validateAttemptPayload({ ...base, chatHistory: [] }),
    e => e.code === "invalid-argument");
  assert.throws(() => validateAttemptPayload({ ...base, retryConfirmed: false }),
    e => e.code === "invalid-argument");
  assert.deepEqual(validateStatusBody({ sessionId: SID, sourceTurnId: USER_ID }),
    { sessionId: SID, sourceTurnId: USER_ID });
  assert.throws(() => validateStatusBody({ sessionId: SID, sourceTurnId: USER_ID,
    uid: "synthetic-jack" }), e => e.code === "invalid-argument");
});

test("P0: after max explicit attempts, UI cannot offer another paid retry", () => {
  const state = publicState({
    status: "failed_after_provider", billedPossible: true,
    requestId: ID2, attemptsCount: 6, errorCode: "unavailable"
  }, false, Date.now());
  assert.equal(state.status, "failed_after_provider");
  assert.equal(state.canRetry, false);
  assert.equal(state.billedPossible, true);
});

test("P0: upstream 400 or 502 is classified in private receipt without body", async () => {
  const { store, db } = setup();
  const first = await store.claim(params());
  await store.providerStarted(first);
  const error = { code: "unavailable", secretBody: "PRIVATE_GROK_RESPONSE" };
  Object.defineProperty(error, "upstreamHttpStatus", {
    value: 400, enumerable: false
  });
  await store.finishFailed(first, { error });
  const state = await store.status({
    uid: UID, sessionId: SID, sourceTurnId: USER_ID
  });
  assert.equal(state.status, "failed_after_provider");
  assert.equal(state.errorCode, "xai-invalid-request");
  assert.equal(state.canRetry, false);
  assert.equal(JSON.stringify(db.docs.get(receiptPath(UID))).includes("PRIVATE"), false);
});

test("P0: private receipt persists only whitelisted failure stage, never raw output", async () => {
  for (const [stage, expected] of [
    ["incomplete", "xai-response-incomplete"],
    ["envelope", "xai-envelope-invalid"],
    ["interaction-contract", "xai-interaction-invalid"],
    ["transport-shape", "xai-transport-invalid"]
  ]) {
    const { store, db } = setup();
    const attempt = await store.claim(params());
    await store.providerStarted(attempt);
    const error = { code: "invalid-provider-response", output: "SENSITIVE_GROK_DATA" };
    Object.defineProperty(error, "providerFailureStage", {
      value: stage, enumerable: false
    });
    await store.finishFailed(attempt, { error });
    const state = await store.status({ uid: UID, sessionId: SID, sourceTurnId: USER_ID });
    assert.equal(state.status, "failed_after_provider");
    assert.equal(state.errorCode, expected);
    assert.equal(state.billedPossible, true);
    const receipt = db.docs.get(receiptPath(UID));
    assert.equal(receipt.errorCode, expected);
    assert.equal(JSON.stringify(receipt).includes("SENSITIVE"), false);
    assert.equal(JSON.stringify(state).includes("SENSITIVE"), false);
  }
});


test("M4.2: owner committed turn locks chosen mode into one receipt and assistant reply", async () => {
  const { store, db } = setup();
  db.docs.get(sessionPath(UID)).chatHistory[0].interactionMode = "coach";
  const attempt = await store.claim(params());
  assert.equal(attempt.interactionMode, "coach");
  await store.providerStarted(attempt);
  await store.persistReply(attempt, { text: "Проверенный ответ коучинга" });
  const turns = db.docs.get(sessionPath(UID)).chatHistory;
  assert.equal(turns[1].interactionMode, "coach");
  assert.equal(db.docs.get(receiptPath(UID)).interactionMode, undefined);
  assert.equal(JSON.stringify(db.docs.get(receiptPath(UID))).includes(TEXT), false);
});

test("M4.2: tampered/unknown mode blocks receipt before provider and cost", async () => {
  for (const bad of ["admin", "therapist", "unlimited", "", {}, null]) {
    const { store, db } = setup();
    db.docs.get(sessionPath(UID)).chatHistory[0].interactionMode = bad;
    await forbid(() => store.claim(params()), "invalid-session-history");
    assert.equal(db.docs.has(receiptPath(UID)), false);
  }
});

test("M4.2: old owner turn without mode is still compatible with account preference", async () => {
  const { store } = setup();
  const attempt = await store.claim(params());
  assert.equal(attempt.interactionMode, undefined);
});


test("M5b V2: trusted source summary travels in ephemeral owner attempt, NOT private receipt",async()=>{
  const { store, db } = setup();
  const sourceQuote = TEXT.slice(0,20).trim();
  db.docs.get(sessionPath(UID)).readinessEvidence = {
    situation: {
      sourceTurnId: USER_ID, quote: sourceQuote,
      confirmedByOwner:true,status:"confirmed"
    },
    desiredResult: {
      sourceTurnId: USER_ID, quote:"The quote is not actually present",
      confirmedByOwner:true,status:"confirmed"
    }
  };
  const attempt = await store.claim({ ...params(), collectEvidence:true });
  assert.deepEqual(attempt.evidenceSnapshot.confirmedSlots,["situation"]);
  assert.deepEqual(attempt.evidenceSnapshot.missingSlots,[
    "desiredResult","circumstances","constraints"
  ]);
  assert.equal(JSON.stringify(db.docs.get(receiptPath(UID))).includes(TEXT),false);
  assert.equal(db.docs.get(receiptPath(UID)).evidenceSnapshot,undefined);
  await store.providerStarted(attempt);
  await store.persistReply(attempt, {text:"Это допустимый синтетический ответ.",
    interaction:{
      version:"reflect.interaction.v2",stage:"synthesize",
      clarifyingQuestion:"", evidenceClaims:[{
        quote:sourceQuote,sourceRef:"current-message",
        sourceTurnId: USER_ID,
        provenance:"owner-stated-not-independently-verified"
      }],evidenceSummary:{
        confirmedSlots:["situation"],missingSlots:[
          "desiredResult","circumstances","constraints"],
        disputedSlots:[],completeCount:1
      }
    }});
  const turns=db.docs.get(sessionPath(UID)).chatHistory;
  assert.equal(turns[1].interaction.version,"reflect.interaction.v2");
  assert.equal(turns[1].interaction.evidenceSummary.completeCount,1);
  assert.equal(db.docs.get(receiptPath(UID)).interaction,undefined);
});

test("M5b V2: foreign principal cannot sample or claim another owner's evidence",async()=>{
  const { store } = setup();
  await assert.rejects(
    store.claim({ ...params(ID1,false,"synthetic-jack"), collectEvidence:true }),
    error=>error?.code==="not-found"||error?.code==="permission-denied"
  );
});

test("M5b V2: legacy owner claim has no evidence payload",async()=>{
  const { store }=setup();
  const attempt=await store.claim(params());
  assert.equal(attempt.evidenceSnapshot,undefined);
  assert.equal(attempt.requestId,ID1);
});


const signingKey = Buffer.alloc(32, 19); // synthetic only
const signingOptions = { key: signingKey, keyId: "fixture-key-v1" };
const signedReply = {
  text: "Проверяемый ответ",
  interaction: { version: "reflect.interaction.v1", stage: "synthesize",
    clarifyingQuestion: "", unknowns: [], insights: [],
    recommendationCandidates: [{ title: "Проверить", rationale: "Есть задача",
      sourceRefs: ["current-message"] }] }
};

test("R139 C3c2 opt-in recovery atomically binds the saved reply to exact claimed input", async () => {
  const { verify } = require("./recommendationProvenance.cjs");
  const { store, db } = setup(signingOptions);
  const attempt = await store.claim(params());
  assert.equal(JSON.stringify(attempt).includes(TEXT), false);
  await store.providerStarted(attempt);
  await store.persistReply(attempt, signedReply);
  const receipt = db.docs.get(receiptPath(UID));
  const reply = db.docs.get(sessionPath(UID)).chatHistory[1];
  assert.equal(receipt.provenance.keyId, signingOptions.keyId);
  assert.equal(verify({ projectId: "reflect-ai-staging", uid: UID, sessionId: SID,
    sourceTurnId: USER_ID, assistantTurnId: reply.id, sourceText: TEXT,
    assistantText: reply.content, interaction: reply.interaction },
    receipt.provenance, signingKey), true);
  assert(!JSON.stringify(receipt).includes(TEXT));
  assert(!JSON.stringify(receipt).includes(signedReply.text));
  const status = await store.status({ uid: UID, sessionId: SID, sourceTurnId: USER_ID });
  assert.equal(status.provenance, undefined);
});

test("R139 C3c2 source changed during provider request cannot receive attested reply", async () => {
  const { store, db } = setup(signingOptions);
  const attempt = await store.claim(params());
  await store.providerStarted(attempt);
  db.docs.get(sessionPath(UID)).chatHistory[0].content = "Изменённый текст";
  await forbid(() => store.persistReply(attempt, signedReply), "permission-denied");
  assert.equal(db.docs.get(sessionPath(UID)).chatHistory.length, 1);
  assert.equal(db.docs.get(receiptPath(UID)).provenance, undefined);
});

test("R139 C3c2 copied attempt and duplicate source IDs fail closed", async () => {
  const { store, db } = setup(signingOptions);
  const attempt = await store.claim(params());
  await store.providerStarted(attempt);
  await forbid(() => store.persistReply({ ...attempt }, signedReply), "permission-denied");
  db.docs.get(sessionPath(UID)).chatHistory.unshift({ id: USER_ID, role: "assistant", content: "Дубликат" });
  await forbid(() => store.persistReply(attempt, signedReply), "permission-denied");
  assert.equal(db.docs.get(receiptPath(UID)).provenance, undefined);
});

test("R139 C3c2 default recovery remains unsigned and invalid signing configuration fails", async () => {
  const { store, db } = setup();
  const attempt = await store.claim(params());
  await store.providerStarted(attempt);
  await store.persistReply(attempt, signedReply);
  assert.equal(db.docs.get(receiptPath(UID)).provenance, undefined);
  assert.throws(() => setup({ key: Buffer.alloc(16), keyId: "fixture" }),
    e => e.code === "unsafe-environment");
});


const guardPath = receiptPath(UID).split("/turns/")[0];

test("R139 retention guard denies a new signed claim for a recreated session", async () => {
  const { store, db } = setup(signingOptions);
  db.docs.set(guardPath, { provenanceRevoked: true });
  await forbid(() => store.claim(params()), "permission-denied");
  assert.equal(db.docs.has(receiptPath(UID)), false);
});

test("R139 retention guard denies provider start after revocation", async () => {
  const { store, db } = setup(signingOptions);
  const attempt = await store.claim(params());
  db.docs.set(guardPath, { provenanceRevoked: true });
  await forbid(() => store.providerStarted(attempt), "permission-denied");
  assert.equal(db.docs.get(receiptPath(UID)).billedPossible, false);
  await store.finishFailed(attempt, { beforeProvider: true });
  assert.equal(db.docs.get(receiptPath(UID)).status, "failed_before_provider");
});

test("R139 late reply cannot restore revoked provenance even after session recreation", async () => {
  const { store, db } = setup(signingOptions);
  const attempt = await store.claim(params());
  await store.providerStarted(attempt);
  db.docs.delete(sessionPath(UID));
  db.docs.set(guardPath, { provenanceRevoked: true });
  db.seed();
  await forbid(() => store.persistReply(attempt, signedReply), "permission-denied");
  assert.equal(db.docs.get(sessionPath(UID)).chatHistory.length, 1);
  assert.equal(db.docs.get(receiptPath(UID)).provenance, undefined);
  await store.finishFailed(attempt, { beforeProvider: false });
  assert.equal(db.docs.get(receiptPath(UID)).billedPossible, true);
});

test("C1 S3 both signing modes deny malformed or revoked private guard before source reads", async () => {
  for(const signing of [null,signingOptions]) for(const guard of [{},{provenanceRevoked:true},{provenanceRevoked:"false"}]){
    const {store,db}=setup(signing);
    db.docs.set(guardPath,guard);
    await forbid(()=>store.claim(params()),"permission-denied");
    await forbid(()=>store.status({uid:UID,sessionId:SID,sourceTurnId:USER_ID}),"permission-denied");
    assert.deepEqual(db.reads,[guardPath,guardPath]);
    assert.equal(db.docs.has(receiptPath(UID)),false);
  }
});

test("C1 S3 unsigned recovery cannot start or persist after deletion; accounting closeout survives",async()=>{
  for(const started of [false,true]){
    const {store,db}=setup();
    const attempt=await store.claim(params());
    if(started)await store.providerStarted(attempt);
    db.docs.set(guardPath,{provenanceRevoked:true});
    const before=clone(db.docs);
    await forbid(()=>store.providerStarted(attempt),"permission-denied");
    await forbid(()=>store.persistReply(attempt,signedReply),"permission-denied");
    await forbid(()=>store.status({uid:UID,sessionId:SID,sourceTurnId:USER_ID}),"permission-denied");
    assert.deepEqual(db.docs,before);
    await store.finishFailed(attempt,{beforeProvider:!started});
    assert.equal(db.docs.get(receiptPath(UID)).billedPossible,started);
    assert.equal(db.docs.get(sessionPath(UID)).chatHistory.length,1);
  }
});


test("R139 keyring recovery signs with active key and rotated ring verifies old receipts", async () => {
  const { createProvenanceKeyring } = require("./recommendationProvenanceKeyring.cjs");
  const a = { keyId: "a", key: Buffer.alloc(32, 1) };
  const b = { keyId: "b", key: Buffer.alloc(32, 2) };
  const config = { activeKeyId: "b", keys: [a, b] };
  const { store, db } = setup(config);
  const attempt = await store.claim(params());
  await store.providerStarted(attempt);
  await store.persistReply(attempt, signedReply);
  const receipt = db.docs.get(receiptPath(UID)).provenance;
  const reply = db.docs.get(sessionPath(UID)).chatHistory[1];
  const input = { projectId: "reflect-ai-staging", uid: UID, sessionId: SID,
    sourceTurnId: USER_ID, assistantTurnId: reply.id, sourceText: TEXT,
    assistantText: reply.content, interaction: reply.interaction };
  const ring = createProvenanceKeyring(config);
  assert.equal(receipt.keyId, "b");
  assert.equal(ring.verify(input, receipt), true);
  const old = createProvenanceKeyring({ activeKeyId: "a", keys: [a] }).sign(input);
  assert.equal(ring.verify(input, old), true);
  assert.equal(createProvenanceKeyring({ activeKeyId: "b", keys: [b] }).verify(input, old), false);
});

test("R139 recovery rejects ambiguous and invalid keyring options at construction", () => {
  const a = { keyId: "a", key: Buffer.alloc(32, 1) };
  for (const config of [
    { activeKeyId: "missing", keys: [a] },
    { activeKeyId: "a", keys: [a, a] },
    { activeKeyId: "a", keys: [a], ...a },
    { activeKeyId: "a", keys: [] }
  ]) assert.throws(() => setup(config), e => e.code === "unsafe-environment");
});

test("R139 rotated recovery configuration still honors private revocation", async () => {
  const { store, db } = setup({ activeKeyId: "b", keys: [
    { keyId: "a", key: Buffer.alloc(32, 1) },
    { keyId: "b", key: Buffer.alloc(32, 2) }
  ] });
  const attempt = await store.claim(params());
  await store.providerStarted(attempt);
  db.docs.set(guardPath, { provenanceRevoked: true });
  await forbid(() => store.persistReply(attempt, signedReply), "permission-denied");
  assert.equal(db.docs.get(receiptPath(UID)).provenance, undefined);
});

const accountMarker = uid => "_reflectAiPrivate/reflect-8fdc8/accountRevocations/"+uid;
const statusInput = {uid:UID,sessionId:SID,sourceTurnId:USER_ID};
test("AD3 account fence denies claim and status before reading owner data",async()=>{
 const {store,db}=setup(null,true);
 db.docs.set(accountMarker(UID),{});
 const before=clone(db.docs);
 await assert.rejects(store.claim(params()),/account-revoked/);
 await assert.rejects(store.status(statusInput),/account-revoked/);
 assert.deepEqual(db.reads,[accountMarker(UID),accountMarker(UID)]);
 assert.deepEqual(db.docs,before);
});
test("AD3 revocation after claim blocks provider start and failure mutation",async()=>{
 const {store,db}=setup(null,true);
 const attempt=await store.claim(params());
 db.docs.set(accountMarker(UID),{revoked:false});
 const before=clone(db.docs);
 await assert.rejects(store.providerStarted(attempt),/account-revoked/);
 await assert.rejects(store.finishFailed(attempt,{beforeProvider:true}),/account-revoked/);
 assert.deepEqual(db.docs,before);
});
test("AD3 late provider reply cannot persist after account revocation",async()=>{
 for(const provenance of [null,signingOptions]){
  const {store,db}=setup(provenance,true);
  const attempt=await store.claim(params());
  await store.providerStarted(attempt);
  db.docs.set(accountMarker(UID),{});
  const before=clone(db.docs);
  await assert.rejects(store.persistReply(attempt,signedReply),/account-revoked/);
  await assert.rejects(store.finishFailed(attempt,{beforeProvider:false}),/account-revoked/);
  assert.deepEqual(db.docs,before);
  assert.equal(db.docs.get(receiptPath(UID)).billedPossible,true);
 }
});
test("AD3 active owner completes fenced recovery despite foreign marker",async()=>{
 const {store,db}=setup(signingOptions,true);
 db.docs.set(accountMarker("other"),{});
 const attempt=await store.claim(params());
 await store.providerStarted(attempt);
 await store.persistReply(attempt,signedReply);
 assert.equal((await store.status(statusInput)).status,"persisted_reply");
 assert.ok(db.docs.get(receiptPath(UID)).provenance);
});
test("AD3 default off preserves original recovery behavior",async()=>{
 const {store,db}=setup();
 db.docs.set(accountMarker(UID),{});
 const attempt=await store.claim(params());
 await store.providerStarted(attempt);
 await store.persistReply(attempt,signedReply);
 assert.equal((await store.status(statusInput)).status,"persisted_reply");
 assert.equal(db.reads.includes(accountMarker(UID)),false);
});

 test("C1 ordinary contextual attempts cannot use the single-message or legacy grant route",async()=>{
 const {store,db}=setup();
 const data=db.docs.get(sessionPath(UID));
 data.chatHistory[0].contextMode="current-session";
 for(const expectedContextMode of ["single-message","consented-session"]){
  await forbid(()=>store.claim({...params(),expectedContextMode}),"permission-denied");
  assert.equal(db.docs.has(receiptPath(UID)),false);
 }
 const attempt=await store.claim({...params(),expectedContextMode:"current-session"});
 await store.finishFailed(attempt,{beforeProvider:true,error:{code:"unavailable"}});
 await forbid(()=>store.claim({...params(ID2,true),expectedContextMode:"single-message"}),"permission-denied");
 assert.equal(db.docs.get(receiptPath(UID)).requestId,ID1);
});

test("A3 commits ordinary coverage atomically with the reply and private receipt",async()=>{
  const {store,db}=setup(),path=sessionPath(UID);
  const session=db.docs.get(path);
  session.chatHistory=[{id:"user-prior",role:"user",content:"Старый факт"},
    {id:"assistant-prior",role:"assistant",content:"Старый ответ"},
    {...session.chatHistory[0],contextMode:"current-session"}];
  const attempt=await store.claim({...params(),expectedContextMode:"current-session"});
  await store.providerStarted(attempt);
  const coverage={availableTurns:2,omittedTurns:0,clippedTurns:1};
  const reply={text:"Новый проверенный ответ"};
  const before=clone(db.docs.get(path)),receiptBefore=clone(db.docs.get(receiptPath(UID)));
  await forbid(()=>store.persistReply(attempt,reply,null,coverage),"invalid-argument");
  await forbid(()=>store.persistReply(attempt,reply,async()=>true,{...coverage,clippedTurns:3}),"invalid-argument");
  await forbid(()=>store.persistReply(attempt,reply,async()=>true,{...coverage,availableTurns:3}),"permission-denied");
  await forbid(()=>store.persistReply(attempt,reply,async()=>false,coverage),"permission-denied");
  assert.deepEqual(db.docs.get(path),before);
  assert.deepEqual(db.docs.get(receiptPath(UID)),receiptBefore);
  await store.persistReply(attempt,reply,async()=>true,coverage);
  assert.deepEqual(db.docs.get(path).chatHistory.at(-1).contextCoverage,coverage);
  assert.deepEqual(db.docs.get(receiptPath(UID)).contextCoverage,coverage);
  assert.equal(db.docs.get(path).chatHistory.length,4);
  await forbid(()=>store.persistReply(attempt,reply,async()=>true,coverage));
});
test("A3 legacy or one-message replies cannot be labeled with ordinary coverage",async()=>{
  const {store,db}=setup();
  const attempt=await store.claim(params());
  await store.providerStarted(attempt);
  await forbid(()=>store.persistReply(attempt,{text:"Ответ"},async()=>true,
    {availableTurns:1,omittedTurns:0,clippedTurns:0}),"permission-denied");
  await store.persistReply(attempt,{text:"Ответ"});
  assert.equal(db.docs.get(sessionPath(UID)).chatHistory.at(-1).contextCoverage,undefined);
  assert.equal(db.docs.get(receiptPath(UID)).contextCoverage,undefined);
});

test("A4 free status retains only safe capacity category for pre-provider refusal",async()=>{
 const {failCapacity}=require("./policy.cjs");
 const {store}=setup();
 const attempt=await store.claim(params());
 let error;try{failCapacity("reflect-budget-limit");}catch(e){error=e;}
 await store.finishFailed(attempt,{beforeProvider:true,error});
 const state=await store.status({uid:UID,sessionId:SID,sourceTurnId:USER_ID});
 assert.equal(state.status,"failed_before_provider");assert.equal(state.billedPossible,false);
 assert.equal(state.errorCode,"reflect-budget-limit");
});

test("A5 pre-dispatch receipt requires no ledger or certified zero closeout, not a reserved hold",async()=>{
 const {store,db}=setup();const a=await store.claim(params());
 await store.finishFailed(a,{beforeProvider:true});
 assert.equal((await store.status(statusInput)).settlement,"not-dispatched");
 const key=requestLedgerPath(UID,ID1);
 db.docs.set(key,{...knownLedger(),status:"reserved"});
 assert.equal((await store.status(statusInput)).canRetry,false);
 await forbid(()=>store.claim(params(ID2,true)));
 db.docs.set(key,{...knownLedger(),settlementState:"not-dispatched",certifiedNoDispatch:true,actualUsdTicks:0,actualUsage:{inputTokens:0,outputTokens:0}});
 assert.equal((await store.status(statusInput)).canRetry,true);
 await store.claim(params(ID2,true));
 assert.equal(db.docs.get(receiptPath(UID)).requestId,ID2);
});
test("A5 missing and old receipts, changed scope/source, and newer turns cannot authorize retry",async()=>{
 for(const change of ["missing","legacy","mode","content","interaction","newer","archived"]){
  const {store,db}=setup();const a=await store.claim(params());
  await store.finishFailed(a,{beforeProvider:true});
  const row=db.docs.get(receiptPath(UID)),session=db.docs.get(sessionPath(UID));
  if(change==="missing")db.docs.delete(receiptPath(UID));
  if(change==="legacy"){delete row.contextMode;delete row.sourceFingerprint;}
  if(change==="mode")session.chatHistory[0].contextMode="current-session";
  if(change==="content")session.chatHistory[0].content="изменено";
  if(change==="interaction")session.chatHistory[0].interactionMode="changed";
  if(change==="newer")session.chatHistory.push({id:"user-newer",role:"user",content:"Другой вопрос"});
  if(change==="archived")session.archivedAt=new Date();
  assert.equal((await store.status(statusInput)).canRetry,false);
  await forbid(()=>store.claim({...params(ID2,true),message:session.chatHistory[0].content,
   expectedContextMode:change==="mode"?"current-session":"single-message"}),change==="interaction"?"invalid-session-history":"permission-denied");
 }
});
test("A5 original context route is bound even on unmarked legacy explicit source",async()=>{
 const {store,db}=setup();
 const a=await store.claim({...params(),expectedContextMode:"consented-session"});
 await store.finishFailed(a,{beforeProvider:true});
 assert.equal(db.docs.get(receiptPath(UID)).contextMode,"consented-session");
 const status=await store.status(statusInput);
 assert.equal(status.settlement,"not-dispatched");assert.equal(status.canRetry,false);
 await forbid(()=>store.claim({...params(ID2,true),expectedContextMode:"consented-session"}),"permission-denied");
 await forbid(()=>store.claim({...params(ID2,true),expectedContextMode:"single-message"}),"permission-denied");
 assert.equal(db.docs.get(receiptPath(UID)).requestId,ID1);
});
test("A5 settled retry still requires exact saved source and no duplicate concurrent attempt",async()=>{
 const {store,db}=setup();const a=await store.claim(params());
 await store.providerStarted(a);await store.finishFailed(a,{beforeProvider:false});
 const key=requestLedgerPath(UID,ID1);
 for(const ledger of [{...knownLedger(),settlementState:"unknown-hold",actualUsdTicks:null},
  {...knownLedger(),contextMode:"current-session"},{...knownLedger(),accountingVersion:undefined},
  {...knownLedger(),status:"completed"}]){
  db.docs.set(key,ledger);assert.equal((await store.status(statusInput)).canRetry,false);
  await forbid(()=>store.claim(params(ID2,true)));
 }
 db.docs.set(key,knownLedger());
 const results=await Promise.allSettled([store.claim(params(ID2,true)),store.claim(params("request-retry-0000003",true))]);
 assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
 const second=results.find(x=>x.status==="fulfilled").value;
 await store.providerStarted(second);await store.persistReply(second,{text:"Проверенный ответ"});
 assert.equal(db.docs.get(sessionPath(UID)).chatHistory.length,2);
});

test("A5 fresh attempt ID cannot recycle an earlier proven local refusal",async()=>{
 const {store,db}=setup();
 const first=await store.claim(params());
 await store.finishFailed(first,{beforeProvider:true});
 const second=await store.claim(params(ID2,true));
 await store.finishFailed(second,{beforeProvider:true});
 const third=await store.claim(params("request-retry-0000003",true));
 await store.finishFailed(third,{beforeProvider:true});
 await forbid(()=>store.claim(params(ID2,true)));
 assert.equal(db.docs.get(receiptPath(UID)).requestId,third.requestId);
});
test("A5 ordinary recovery composes real selector, receipt, budget and adapter with injected transport",async()=>{
 const {createHostedBudget}=require("./hostedBudget.cjs");
 const {createSessionMemoryAdapter}=require("./sessionMemory.cjs");
 const {createMemoryReplyExecutor,APP_ID}=require("./memoryReply.cjs");
 const {createXaiProviderAdapter}=require("./xaiProviderAdapter.cjs");
 const {CONSENT_VERSION}=require("./policy.cjs");
 const question="Мне предложили работу в небольшой команде с большей зарплатой, но без чётких задач. На нынешней работе спокойно, зато почти не расту. Не могу решить, что важнее";
 const prefs={schemaVersion:1,contextLevel:"deep",sessionContextEnabled:true,askClarifyingQuestions:true};
 const replyText=JSON.stringify({version:"reflect.interaction.v1",answer:"Важно сравнить ваши критерии, не торопясь с решением.",intent:"decide",stage:"clarify",
  clarifyingQuestion:"Какой уровень неопределённости допустим?",insights:[],recommendationCandidates:[],goalCandidates:[],sourceRefs:["current-message"],unknowns:["Обязанности на новой должности"],safetyFlags:[]});
 for(const mode of ["no-dispatch","settled","unknown"]) for(const auto of [false,true]){
  const {store,db}=setup(null,true);const clock=()=>Date.parse("2026-11-13T13:00:00Z");
  const path=sessionPath(UID),history=[{id:"user-prior",role:"user",content:"Старый факт"},
   {id:"assistant-prior",role:"assistant",content:"Старый ответ"},
   {id:USER_ID,role:"user",content:question,contextMode:"current-session",...(auto?{interactionMode:"auto"}:{})}];
  db.docs.set(path,{ownerUid:UID,chatHistory:history});
  db.docs.set("artifacts/reflect-8fdc8/users/"+UID+"/aiSettings/preferences",prefs);
  db.docs.set("_reflectAiPrivate/reflect-8fdc8/runtimeFlags/ai",{enabled:true});
  const memory=createSessionMemoryAdapter({db,projectId:"reflect-ai-staging",allowCurrentSession:true,accountFenceEnabled:true,
   consentStore:{check:async()=>{throw Error("legacy consent not allowed");}}});
  const budget=createHostedBudget(db,"reflect-ai-staging",{accountFenceEnabled:true,quotaEnv:{}});
  let phase=0,calls=0;
  const adapter=createXaiProviderAdapter({readSecret:()=>mode==="no-dispatch"&&phase===0?"invalid":"xai-"+"A".repeat(40),
   requireOwnerActive:async()=>true,transport:async(_url,options)=>{
    calls++;
    const wire=JSON.parse(options.body);
    assert(!options.body.includes(USER_ID));assert(!options.body.includes(ID2));
    assert(wire.input.some(x=>x.content.includes("Старый факт")));
    assert(wire.input[0].content.includes(auto?"Аналитика (analytic)":"Рефлексия (reflection)"));
    const bound=db.docs.get(receiptPath(UID)).executionIdentity;
    assert.equal(bound.method,auto?"analytic":"reflection");
    assert.equal(bound.selection,auto?"auto":"inherited");
    if(phase===0&&mode==="unknown")throw Error("lost transport");
    const payload={model:"grok-4.3",status:"completed",output:phase===0?[]:[{
     type:"message",role:"assistant",content:[{type:"output_text",text:replyText}]}],
     usage:{input_tokens:120,output_tokens:28,cost_in_usd_ticks:195000}};
    return new Response(JSON.stringify(payload),{status:200,headers:{"content-type":"application/json"}});
   }});
  const execute=createMemoryReplyExecutor({budget,recovery:store,memory,adapter,readSettings:async()=>prefs,clock,
   allowCurrentSession:true,requireKnownSettlement:true,requireOwnerActive:async()=>true,
   admitted:async(_uid,work)=>work({markDispatched(){},markCompleted(){}})});
  const request=(id,retry=false)=>({auth:{uid:UID},app:{appId:APP_ID,alreadyConsumed:false},data:{
   requestId:id,sourceTurnId:USER_ID,sessionId:SID,message:question,consent:{granted:true,scope:"one-message",version:CONSENT_VERSION},
   contextLevel:"deep",currentSessionContext:true,...(retry?{retryConfirmed:true}:{})}});
  await forbid(()=>execute(request(ID1)),mode==="settled"?"invalid-provider-response":"unavailable");
  const status=await store.status(statusInput);
  assert.equal(status.settlement,mode==="no-dispatch"?"not-dispatched":mode==="settled"?"settled":"unknown");
  assert.equal(status.canRetry,mode!=="unknown");
  phase=1;
  if(mode==="unknown"){
   await forbid(()=>execute(request(ID2,true)));
   assert.equal(calls,1);assert.equal(db.docs.get(path).chatHistory.length,3);continue;
  }
  const originalBinding=db.docs.get(receiptPath(UID));
  const originalDigest=originalBinding.executionDispatchDigest;
  assert.match(originalDigest,/^[a-f0-9]{64}$/);
  // A fresh, still-authorized context must not alter previously bound bytes.
  const changed=clone(history);changed[0].content="Изменённый старый факт";
  db.docs.set(path,{ownerUid:UID,chatHistory:changed});
  const rejectedId="retry-changed-context-001";
  await forbid(()=>execute(request(rejectedId,true)),"permission-denied");
  assert(!db.docs.has(requestLedgerPath(UID,rejectedId)));
  assert.equal(calls,mode==="no-dispatch"?0:1);
  assert.equal(db.docs.get(receiptPath(UID)).executionDispatchDigest,originalDigest);
  assert.deepEqual(db.docs.get(receiptPath(UID)).executionIdentity,originalBinding.executionIdentity);
  db.docs.set(path,{ownerUid:UID,chatHistory:history});
  const result=await execute(request(ID2,true));
  assert.equal(result.sourceTurnId,USER_ID);assert.equal(result.requestId,ID2);
  assert.deepEqual(result.contextCoverage,{availableTurns:2,omittedTurns:0,clippedTurns:0});
  const saved=db.docs.get(path).chatHistory;
  assert.equal(saved.length,4);assert.equal(saved.filter(x=>x.id===USER_ID).length,1);
  assert.equal(saved.at(-1).sourceTurnId,USER_ID);assert.equal(saved.at(-1).id,"assistant-"+ID2);
  const executionIdentity=db.docs.get(receiptPath(UID)).executionIdentity;
  assert.equal(executionIdentity.method,auto?"analytic":"reflection");
  assert.equal(executionIdentity.selection,auto?"auto":"inherited");
  assert.equal(executionIdentity.promptVersion,"reflect.interaction.v1");
  assert.equal((await store.status(statusInput)).status,"persisted_reply");
  await forbid(()=>execute(request("request-retry-0000003",true)),"permission-denied");
  assert.equal(calls,mode==="no-dispatch"?1:2);
 }
});

test("A6 Instructor structured result crosses real ordinary executor, signed receipt and recovery without duplicate dispatch",async()=>{
 const {createHostedBudget}=require("./hostedBudget.cjs");
 const {createSessionMemoryAdapter}=require("./sessionMemory.cjs");
 const {createMemoryReplyExecutor,APP_ID}=require("./memoryReply.cjs");
 const {createXaiProviderAdapter}=require("./xaiProviderAdapter.cjs");
 const {CONSENT_VERSION}=require("./policy.cjs");
 const {verify}=require("./recommendationProvenance.cjs");
 const question="Анализ сохранённой цели";
 const prefs={schemaVersion:1,contextLevel:"deep",sessionContextEnabled:true,askClarifyingQuestions:true};
 const visitId="private-visit-exact-123",goalId="private-goal-456",recordedAt=new Date("2026-11-13T12:00:00Z");
 for(const evidenceV2Enabled of [false,true]){
  const {store,db}=setup(signingOptions,true),clock=()=>Date.parse("2026-11-13T13:00:00Z");
  const path=sessionPath(UID),root="artifacts/reflect-8fdc8/users/"+UID;
  const goal={text:"Проверить оплату",status:"active",sessionId:SID,sourceType:"user-accepted-ai-recommendation",
   sourceRecommendationKey:"r",sourceAssistantMessageId:"assistant-prior",successCriteria:"Оплата получена",subItems:[{text:"Напомнить",completed:true}]};
  const history=[{id:"user-prior",role:"user",content:"Ожидаю оплату"},
   {id:"assistant-prior",role:"assistant",content:"Напомните о переводе"},
   {id:USER_ID,role:"user",content:question,contextMode:"current-session",goalReview:{version:"reflect.goal-review.v1",goalId,sourceAssistantMessageId:"assistant-prior"}}];
  db.docs.set(path,{ownerUid:UID,chatHistory:history,recommendationDecisions:{r:{status:"accepted",goalId,assistantMessageId:"assistant-prior"}},
   returnCheckIns:[{id:visitId,author:"user",type:"return-check-in",goalId,text:"Проверил счёт, оплата пока не подтверждена.",nextStep:"Проверить позднее",recordedAtClient:recordedAt}]});
  db.docs.set(root+"/goals/"+goalId,goal);
  db.docs.set(root+"/aiSettings/preferences",prefs);
  db.docs.set("_reflectAiPrivate/reflect-8fdc8/runtimeFlags/ai",{enabled:true});
  const memory=createSessionMemoryAdapter({db,projectId:"reflect-ai-staging",allowCurrentSession:true,accountFenceEnabled:true,
   consentStore:{check:async()=>{throw Error("legacy consent not allowed");}}});
  const budget=createHostedBudget(db,"reflect-ai-staging",{accountFenceEnabled:true,quotaEnv:{}});
  const assessment={version:"reflect.goal-assessment.v1",criterionStatus:"unconfirmed",outcome:"Оплата не подтверждена.",nextAction:"Проверьте счёт.",evidenceRefs:["observation-1"]};
  const raw={version:evidenceV2Enabled?"reflect.interaction.v2":"reflect.interaction.v1",answer:"Шаг выполнен, оплата не подтверждена.",
   intent:"plan",stage:"synthesize",clarifyingQuestion:"",insights:[],recommendationCandidates:[],goalCandidates:[],sourceRefs:[],
   unknowns:["Поступление"],safetyFlags:[],goalAssessment:assessment,...(evidenceV2Enabled?{evidenceClaims:[],clarificationSlot:"none"}:{})};
  let calls=0;
  const adapter=createXaiProviderAdapter({readSecret:()=>"xai-"+"A".repeat(40),evidenceV2Enabled,requireOwnerActive:async()=>true,
   transport:async(_url,options)=>{
    calls++;
    const wire=JSON.parse(options.body);
    assert(!options.body.includes(visitId));assert(!options.body.includes(goalId));
    const snap=wire.input.map(x=>{try{return JSON.parse(x.content)}catch{return null}}).find(x=>x?.kind==="reflect.goal-instructor.snapshot.v1");
    assert.deepEqual(snap.evidenceRefs,["observation-1"]);
    assert.equal(snap.steps[0].checked,true);
    return new Response(JSON.stringify({model:"grok-4.3",status:"completed",output:[{type:"message",role:"assistant",
     content:[{type:"output_text",text:JSON.stringify(raw)}]}],usage:{input_tokens:120,output_tokens:100,cost_in_usd_ticks:195000}}),
     {status:200,headers:{"content-type":"application/json"}});
   }});
  const execute=createMemoryReplyExecutor({budget,recovery:store,memory,adapter,readSettings:async()=>prefs,clock,evidenceV2Enabled,
   allowCurrentSession:true,requireKnownSettlement:true,requireOwnerActive:async()=>true,
   admitted:async(_uid,work)=>work({markDispatched(){},markCompleted(){}})});
  const request=(id,retry=false)=>({auth:{uid:UID},app:{appId:APP_ID,alreadyConsumed:false},data:{
   requestId:id,sourceTurnId:USER_ID,sessionId:SID,message:question,consent:{granted:true,scope:"one-message",version:CONSENT_VERSION},
   contextLevel:"deep",currentSessionContext:true,...(retry?{retryConfirmed:true}:{})}});
  const result=await execute(request(ID1));
  const saved=db.docs.get(path).chatHistory;
  assert.equal(saved.length,4);
  const answer=saved.at(-1);
  assert.equal(answer.goalInstructorVersion,"reflect.goal-instructor.v1");
  assert.equal(answer.sourceTurnId,USER_ID);
  assert.deepEqual(answer.interaction,result.interaction);
  assert.deepEqual(answer.interaction.goalAssessment,{...assessment,sources:[{ref:"observation-1",recordId:visitId,recordedAt:recordedAt.toISOString()}]});
  assert.deepEqual(db.docs.get(root+"/goals/"+goalId),goal,"assessment cannot mutate goal");
  const receipt=db.docs.get(receiptPath(UID));
  assert(!JSON.stringify(receipt).includes(visitId));
  assert(!JSON.stringify(receipt).includes(assessment.outcome));
  assert.equal(receipt.executionIdentity.taskRole,"goal-instructor");
  assert.equal(receipt.executionIdentity.method,null);
  assert.equal(receipt.executionIdentity.selection,"goal-review");
  assert.deepEqual(receipt.executionIdentity.effectiveSettings,{addressForm:"vy"});
  assert.equal(receipt.executionIdentity.promptVersion,raw.version);
  assert.equal(verify({projectId:"reflect-ai-staging",uid:UID,sessionId:SID,sourceTurnId:USER_ID,assistantTurnId:answer.id,
   sourceText:question,assistantText:answer.content,interaction:answer.interaction},receipt.provenance,signingKey),true);
  const reopened=createAiTurnRecovery({db,projectId:"reflect-ai-staging",clock,provenance:signingOptions,accountFenceEnabled:true});
  const status=await reopened.status(statusInput);
  const projected=await reopened.status({...statusInput,includeExecutionIdentity:true});
  assert.deepEqual(projected.executionIdentity,receipt.executionIdentity);
  assert.equal(projected.executionIdentity.taskRole,"goal-instructor");
  assert.equal(status.status,"persisted_reply");assert.equal(status.assistantTurnId,answer.id);assert.equal(status.canRetry,false);
  await forbid(()=>execute(request(ID2,true)),"permission-denied");
  assert.equal(calls,1);assert.deepEqual(db.docs.get(path).chatHistory,saved);
 }
});

test("A6 actual execution identity is private, atomic, normalized and not inferred from later preferences", async () => {
  const {prepareXaiRequest}=require("./xaiProviderAdapter.cjs");
  const {settingsForCommittedTurn}=require("./hostedHandler.cjs");
  for (const explicit of [undefined,"support"]) {
    const {store,db}=setup();
    if(explicit) db.docs.get(sessionPath(UID)).chatHistory[0].interactionMode=explicit;
    const attempt=await store.claim(params());
    const raw={schemaVersion:1,responseDepth:"deep",responseTone:"strategic",
      interactionMode:"coach",assistantRole:"mentor",empathyLevel:"high",addressForm:"ty",
      askClarifyingQuestions:true,recommendationsEnabled:true,recommendationFrequency:"rare",
      autoSaveRecommendations:false,irrelevant:"private-not-a-policy-field"};
    const prepared=prepareXaiRequest(TEXT,settingsForCommittedTurn(raw,attempt));
    raw.interactionMode="analytic"; raw.assistantRole="challenger";
    await store.providerStarted(attempt);
    const reply={text:"Проверенный ответ.",model:prepared.request.body.model,
      interaction:{version:"reflect.interaction.v1"}};
    await store.persistReply(attempt,reply,null,null,prepared);
    const saved=db.docs.get(receiptPath(UID));
    assert.equal(saved.assistantTurnId,"assistant-"+ID1);
    assert.equal(saved.executionIdentity.version,"reflect.execution-identity.v1");
    assert.equal(saved.executionIdentity.method,explicit||"coach");
    assert.equal(saved.executionIdentity.selection,explicit?"manual":"inherited");
    assert.equal(saved.executionIdentity.effectiveSettings.assistantRole,"mentor");
    assert.equal(saved.executionIdentity.effectiveSettings.responseDepth,"deep");
    assert.equal(saved.executionIdentity.effectiveSettings.addressForm,"ty");
    assert(!JSON.stringify(saved.executionIdentity).includes("private-not-a-policy-field"));
    assert(!JSON.stringify(saved.executionIdentity).includes(TEXT));
    assert.equal(db.docs.get(sessionPath(UID)).chatHistory[1].executionIdentity,undefined);
    assert.equal((await store.status({uid:UID,sessionId:SID,sourceTurnId:USER_ID})).executionIdentity,undefined);
    await forbid(()=>store.persistReply(attempt,reply,null,null,prepared));
    assert.deepEqual(db.docs.get(receiptPath(UID)).executionIdentity,saved.executionIdentity);
  }
});

test("A6 mismatched manual mode or prompt version cannot create a completed identity", async () => {
  const {prepareXaiRequest}=require("./xaiProviderAdapter.cjs");
  const {settingsForCommittedTurn}=require("./hostedHandler.cjs");
  const {store,db}=setup();
  db.docs.get(sessionPath(UID)).chatHistory[0].interactionMode="support";
  const attempt=await store.claim(params());
  await store.providerStarted(attempt);
  const wrong=prepareXaiRequest(TEXT,{});
  const correct=prepareXaiRequest(TEXT,settingsForCommittedTurn({},attempt));
  const reply={text:"Проверенный ответ.",model:correct.request.body.model,interaction:{version:"reflect.interaction.v1"}};
  await forbid(()=>store.persistReply(attempt,reply,null,null,wrong),"permission-denied");
  await forbid(()=>store.persistReply(attempt,{...reply,interaction:{version:"reflect.interaction.v2"}},null,null,correct),"invalid-provider-response");
  assert.equal(db.docs.get(sessionPath(UID)).chatHistory.length,1);
  assert.equal(db.docs.get(receiptPath(UID)).executionIdentity,undefined);
});

test("A6 signed owner status projects only exact private execution identity, without another dispatch",async()=>{
 const {prepareXaiRequest}=require("./xaiProviderAdapter.cjs");
 const {settingsForCommittedTurn}=require("./hostedHandler.cjs");
 const {createHash}=require("node:crypto");
 for(const explicit of [undefined,"support"]){
  const {store,db}=setup(signingOptions,true);
  if(explicit)db.docs.get(sessionPath(UID)).chatHistory[0].interactionMode=explicit;
  const a=await store.claim(params());
  const prepared=prepareXaiRequest(TEXT,settingsForCommittedTurn({},a));
  await store.providerStarted(a);
  await store.persistReply(a,{...signedReply,model:prepared.request.body.model},null,null,prepared);
  const request={...statusInput,includeExecutionIdentity:true};
  assert.equal(validateStatusBody({sessionId:SID,sourceTurnId:USER_ID,includeExecutionIdentity:true}).includeExecutionIdentity,true);
  for(const extra of [{includeExecutionIdentity:false},{includeExecutionIdentity:"true"},{includeExecutionIdentity:true,uid:UID}]){
   assert.throws(()=>validateStatusBody({sessionId:SID,sourceTurnId:USER_ID,...extra}),e=>e.code==="invalid-argument");
  }
  const before=clone(db.docs);
  const response=await store.status(request);
  assert.deepEqual(response.executionIdentity,db.docs.get(receiptPath(UID)).executionIdentity);
  assert.equal(response.executionIdentity.method,explicit||"reflection");
  assert.equal(response.assistantContentSha256,createHash("sha256").update(signedReply.text,"utf8").digest("hex"));
  assert(!JSON.stringify(response).includes(TEXT));assert(!JSON.stringify(response).includes(signedReply.text));
  assert.equal(response.provenance,undefined);assert.equal(response.canRetry,false);
  assert.equal((await store.status(statusInput)).executionIdentity,undefined);
  assert.deepEqual(db.docs,before);
  for(const change of ["source","answer","interaction","duplicate","link","role","identity","receipt"]){
   db.docs=clone(before);
   const h=db.docs.get(sessionPath(UID)).chatHistory;
   const receipt=db.docs.get(receiptPath(UID));
   if(change==="source")h[0].content="Подмена вопроса";
   if(change==="answer")h[1].content="Подмена ответа";
   if(change==="interaction")h[1].interaction.stage="clarify";
   if(change==="duplicate")h.push({...h[1]});
   if(change==="link")h[1].sourceTurnId="user-other-123456";
   if(change==="role")h[1].goalInstructorVersion="reflect.goal-instructor.v1";
   if(change==="identity")receipt.executionIdentity.effectiveSettings.untrusted="private-field";
   if(change==="receipt")receipt.uid="other-owner";
   const rejected=await store.status(request);
   assert.equal(rejected.executionIdentity,undefined,change);
   assert.equal(rejected.assistantContentSha256,undefined,change);
   assert.equal(rejected.canRetry,false,change);
  }
  db.docs=clone(before);
  await forbid(()=>store.status({...request,uid:"other-owner"}),"not-found");
  db.docs.set(guardPath,{provenanceRevoked:true});
  await forbid(()=>store.status(request),"permission-denied");
  db.docs=clone(before);db.docs.set(accountMarker(UID),{});
  await assert.rejects(store.status(request),/account-revoked/);
 }
});

test("A6 unsigned, unfenced and historical responses remain unknown even on explicit projection",async()=>{
 const {prepareXaiRequest}=require("./xaiProviderAdapter.cjs");
 for(const [signing,fenced,preparedIdentity] of [[null,true,true],[signingOptions,false,true],[signingOptions,true,false]]){
  const {store}=setup(signing,fenced);
  const a=await store.claim(params());await store.providerStarted(a);
  const prepared=prepareXaiRequest(TEXT,{});
  await store.persistReply(a,{...signedReply,model:prepared.request.body.model},null,null,preparedIdentity?prepared:null);
  const status=await store.status({...statusInput,includeExecutionIdentity:true});
  assert.equal(status.status,"persisted_reply");assert.equal(status.executionIdentity,undefined);
 }
});


test("A6 semantic Auto chooses only bounded methods from current intent and permitted complete owner context",()=>{
 const {resolveAutoMode,validAutoRouting}=require("./interactionModes.cjs");
 const cases=[
  ["Мне тяжело, просто хочу выговориться, без советов","support","listen-only"],
  ["Мне нужна поддержка","support","emotional-support"],
  ["Помоги понять свои чувства","reflection","self-understanding"],
  ["Составь мне план на завтра","coach","explicit-plan"],
  ["Сравни плюсы и минусы","analytic","compare-options"],
  ["Привет!","companion","casual-dialogue"],
  ["Сегодня был обычный день","reflection","ambiguous-purpose"]
 ];
 for(const [message,method,reason] of cases){
  const value=resolveAutoMode(message);
  assert.equal(value.method,method);assert.equal(value.reasonCode,reason);assert(validAutoRouting(value));
  assert(!JSON.stringify(value).includes(message));
 }
 const history=[{role:"user",content:"Составь мне план",truncated:false},
  {role:"assistant",content:"Сравни варианты",truncated:false}];
 assert.equal(resolveAutoMode("Продолжим",history).method,"coach");
 assert.equal(resolveAutoMode("Просто хочу выговориться",history).method,"support");
 assert.equal(resolveAutoMode("Продолжим",[{...history[0],truncated:true},history[1]]).method,"reflection");
 assert.equal(resolveAutoMode("Продолжим",[history[1]]).method,"reflection");
});

test("A6 Auto is bound to committed source and prepared dispatch; manual mode never silently switches",async()=>{
 const {prepareXaiRequest}=require("./xaiProviderAdapter.cjs");
 const {settingsForCommittedTurn}=require("./hostedHandler.cjs");
 for(const mode of ["auto","coach"]){
  const {store,db}=setup(signingOptions,true);
  const source=db.docs.get(sessionPath(UID)).chatHistory[0];
  source.interactionMode=mode;source.content="Просто хочу выговориться, без советов";
  const a=await store.claim({...params(),message:source.content});
  const prepared=prepareXaiRequest(source.content,settingsForCommittedTurn({},a));
  assert.equal(prepared.request.settings.interactionMode,mode==="auto"?"support":"coach");
  assert.equal(prepared.request.classification.routing?.reasonCode,mode==="auto"?"listen-only":undefined);
  assert.equal(prepared.request.settings.recommendationsEnabled,false);
  if(mode==="auto")await forbid(()=>store.providerStarted(a),"permission-denied");
  await store.providerStarted(a,prepared);
  const receipt=db.docs.get(receiptPath(UID));
  assert.equal(receipt.executionIdentity.selection,mode==="auto"?"auto":"manual");
  assert.equal(receipt.executionIdentity.method,mode==="auto"?"support":"coach");
  assert.equal((await store.status({...statusInput,includeExecutionIdentity:true})).executionIdentity,undefined);
  const other=prepareXaiRequest("Составь мне план",settingsForCommittedTurn({},a));
  const reply={...signedReply,model:prepared.request.body.model};
  await forbid(()=>store.persistReply(a,reply,null,null,other),"permission-denied");
  await store.persistReply(a,reply,null,null,prepared);
  const projected=await store.status({...statusInput,includeExecutionIdentity:true});
  assert.deepEqual(projected.executionIdentity,db.docs.get(receiptPath(UID)).executionIdentity);
  assert.equal(db.docs.get(sessionPath(UID)).chatHistory[1].interactionMode,mode==="auto"?"support":"coach");
  await forbid(()=>store.claim({...params(ID2,true),message:source.content}),"already-exists");
 }
 // A client-controlled account preference cannot supply the internal marker.
 assert.equal(settingsForCommittedTurn({committedAutoMode:true},null).committedAutoMode,undefined);
});

test("A6 account Auto retains other effective settings without retroactively routing old unmarked turns",()=>{
 const {prepareXaiRequest}=require("./xaiProviderAdapter.cjs");
 const {settingsForCommittedTurn}=require("./hostedHandler.cjs");
 const raw={schemaVersion:1,responseDepth:"deep",responseTone:"strategic",interactionMode:"auto",
  assistantRole:"mentor",empathyLevel:"high",addressForm:"ty",askClarifyingQuestions:true,
  recommendationsEnabled:true,autoSaveRecommendations:false,recommendationFrequency:"rare"};
 for(const mode of [undefined,"auto","coach"]){
  const prepared=prepareXaiRequest("Просто хочу выговориться, без советов",settingsForCommittedTurn(raw,{interactionMode:mode}));
  assert.equal(prepared.request.settings.interactionMode,mode==="auto"?"support":mode||"reflection");
  assert.equal(prepared.request.settings.responseDepth,"deep");
  assert.equal(prepared.request.settings.assistantRole,"mentor");
  assert.equal(prepared.request.classification.routing?.reasonCode,mode==="auto"?"listen-only":undefined);
 }
});

test("A6 retry refuses changed effective policy before budget and preserves original binding across claims",async()=>{
 const {prepareXaiRequest}=require("./xaiProviderAdapter.cjs");
 const {settingsForCommittedTurn}=require("./hostedHandler.cjs");
 for(const mode of [undefined,"auto","coach"]){
  const {store,db}=setup(signingOptions,true);
  if(mode)db.docs.get(sessionPath(UID)).chatHistory[0].interactionMode=mode;
  const raw={schemaVersion:1,responseDepth:"deep",responseTone:"strategic",interactionMode:"support",assistantRole:"mentor",
   empathyLevel:"high",addressForm:"ty",askClarifyingQuestions:true,recommendationsEnabled:false,
   autoSaveRecommendations:false,recommendationFrequency:"rare"};
  const first=await store.claim(params());
  const prepared=prepareXaiRequest(TEXT,settingsForCommittedTurn(raw,first));
  await store.providerStarted(first,prepared);
  await forbid(()=>store.providerStarted(first,prepared));
  const original=db.docs.get(receiptPath(UID));
  await store.finishFailed(first,{beforeProvider:false,error:{code:"invalid-provider-response"}});
  db.docs.set(requestLedgerPath(UID,ID1),knownLedger());
  const second=await store.claim(params(ID2,true));
  const drift=prepareXaiRequest(TEXT,settingsForCommittedTurn({...raw,responseDepth:"concise"},second));
  assert.throws(()=>store.assertPreparedRetry(second,drift),e=>e.code==="permission-denied");
  await forbid(()=>store.providerStarted(second,drift),"permission-denied");
  assert.equal(db.docs.get(receiptPath(UID)).billedPossible,false);
  await store.finishFailed(second,{beforeProvider:true,error:{code:"permission-denied"}});
  const saved=db.docs.get(receiptPath(UID));
  assert.deepEqual(saved.executionIdentity,original.executionIdentity);
  assert.equal(saved.executionDispatchDigest,original.executionDispatchDigest);
  assert.equal((await store.status({...statusInput,includeExecutionIdentity:true})).executionDispatchDigest,undefined);
  const third=await store.claim(params("request-retry-0000003",true));
  const same=prepareXaiRequest(TEXT,settingsForCommittedTurn(raw,third));
  store.assertPreparedRetry(third,same);
  await store.providerStarted(third,same);
  await store.persistReply(third,{...signedReply,model:same.request.body.model},null,null,same);
  assert.equal(db.docs.get(sessionPath(UID)).chatHistory.length,2);
  assert.deepEqual(db.docs.get(receiptPath(UID)).executionIdentity,original.executionIdentity);
 }
});
