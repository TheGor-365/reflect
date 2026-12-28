"use strict";
const {createAccountRevocationFence}=require("./accountRevocationFence.cjs");

// C3c.2c prototype. No runtime route, scheduler or live activation.
// Caller must provide an authenticated server principal and an explicit
// Firestore FieldValue.delete() factory. Never delete accounting receipts.
const {validateSweepClaim,requireSweep}=require("./provenanceRetentionSweepFence.cjs");
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const valid = x => typeof x === "string" && ID.test(x);
const MAX_BATCH = 100;
const DIRECTORY_PAGE_SIZE=128,DIRECTORY_SCAN_LIMIT=160;
const { createHash } = require("node:crypto");
const DELETION_FLAG = "_reflectAiPrivate/reflect-8fdc8/runtimeFlags/sessionDeletion";
// Shared private gate for quota admission and the final deletion transaction.
// A scoped marker never admits another owner; malformed scope fails closed.
// Explicit legacy enabled-only configuration remains compatible.
function sessionDeletionAllowed(snapshot,uid){
  const data=snapshot?.exists?snapshot.data():null;
  if(!valid(uid)||!data)return false;
  const scoped=["scope","ownerUid","ownerEnabled"].some(field=>Object.hasOwn(data,field));
  if(!scoped)return data.enabled===true;
  // Keep the legacy/global gate OFF: rolling back to a pre-scope runtime
  // cannot accidentally turn this private permission into a global one.
  return data.enabled===false&&data.ownerEnabled===true&&data.scope==="owner-only-v1"&&
    valid(data.ownerUid)&&data.ownerUid===uid;
}
const JOB_ROOT = "_reflectAiPrivate/reflect-8fdc8/retentionJobs";
const jobId = (uid, sid) => createHash("sha256").update(JSON.stringify([uid,sid])).digest("hex");

// A missing queue flag is not proof of legacy scope. The durable owner
// source fence is intentionally conservative: it cannot identify which
// legacy job belongs to the deleted source. Any present/ambiguous marker
// or retained derived-work evidence blocks legacy processing, including
// after a new sweep. Never normalize the marker or infer erasure from it.
async function requireLegacyRetentionScope(tx,db,uid,...rows){
  if(rows.some(row=>["memoryCleanupRequired","memoryCleanup","manualRetryRevision","lastManualRetry"]
    .some(field=>Object.hasOwn(row,field))))
    throw Error("invalid-retention-memory-scope");
  const fence=await tx.get(db.doc("artifacts/reflect-8fdc8/users/"+uid+"/memoryControl/sourceCleanup"));
  if(fence?.exists!==false)throw Error("invalid-retention-memory-scope");
}

// Same exact field disposition for session and drained-account cleanup.
function privateTurnProvenancePatch(data,deleteField){
  const patch={};
  for(const field of ["provenance","executionIdentity","executionDispatchDigest"]){
    if(Object.hasOwn(data,field))patch[field]=deleteField();
  }
  return patch;
}
function createProvenanceRetention({ db, projectId, deleteField, workerAttempt = null, workerMemoryCleanupRequired = false, clock = Date.now, sweepClaim = null, requireDeletionFlag = false, accountFenceEnabled = false, demoMemoryCleanup = false, isolateDerivedMemory = false }) {
  if (projectId !== "reflect-ai-staging" || !db ||
      typeof db.doc !== "function" || typeof db.collection !== "function" ||
      typeof db.runTransaction !== "function" || typeof deleteField !== "function") {
    throw Error("unsafe-retention-environment");
  }
  // Server-only construction context. Direct isolated service calls retain
  // their existing contract; the worker always supplies its attempt owner.
  if (typeof clock !== "function" || (workerAttempt !== null &&
      (typeof workerAttempt !== "string" || !/^[0-9a-f-]{36}$/.test(workerAttempt)))) {
    throw Error("invalid-retention-attempt");
  }
  if(typeof workerMemoryCleanupRequired!=="boolean" || (workerMemoryCleanupRequired&&workerAttempt===null))
    throw Error("invalid-retention-memory-scope");
  if(typeof requireDeletionFlag!=="boolean") throw Error("invalid-deletion-flag");
  if(typeof demoMemoryCleanup!=="boolean") throw Error("invalid-demo-memory-cleanup");
  // Hosted candidate isolation is NOT permission to execute demo cleanup.
  // It can only accompany the existing account-fenced, flag-gated deletion.
  if(typeof isolateDerivedMemory!=="boolean"||
     (isolateDerivedMemory&&(demoMemoryCleanup||accountFenceEnabled!==true||requireDeletionFlag!==true)))
    throw Error("invalid-derived-memory-isolation");
  if(demoMemoryCleanup) require("./memoryErasureWorker.cjs").createMemoryErasureWorker({db,locallyEnabled:true});
  const memoryRequired=demoMemoryCleanup||isolateDerivedMemory;
  const accountFence=createAccountRevocationFence({db,projectId,locallyEnabled:accountFenceEnabled});
  const sweep=sweepClaim===null?null:validateSweepClaim(sweepClaim);
  if(sweep&&workerAttempt===null) throw Error("invalid-sweep-claim");
  async function requireAttempt(tx, uid, sessionId) {
    const checkSweep=await requireSweep(tx,db,sweep,clock);
    if (workerAttempt === null) return checkSweep;
    const snap = await tx.get(db.doc(JOB_ROOT + "/" + jobId(uid,sessionId)));
    const row = snap.exists ? snap.data() : null;
    const check = () => {
      checkSweep();
      const time = clock(), a = row?.attempt;
      // A lease binds the cleanup scope as well as the job identity. Do not
      // scrub on an old claim after an Admin/maintenance scope mutation.
      const scopeMatches = row && (workerMemoryCleanupRequired ?
        Object.hasOwn(row,"memoryCleanupRequired")&&row.memoryCleanupRequired===true :
        !Object.hasOwn(row,"memoryCleanupRequired"));
      if (!scopeMatches || !Number.isSafeInteger(time) || time < 0 ||
          row?.schemaVersion !== 1 || row.uid !== uid || row.sessionId !== sessionId ||
          row.status !== "pending" || a?.owner !== workerAttempt ||
          !Number.isSafeInteger(a.untilMs) || a.untilMs <= time) {
        throw Error("stale-retention-attempt");
      }
    };
    check();
    if(!workerMemoryCleanupRequired)await requireLegacyRetentionScope(tx,db,uid,row);
    return check;
  }
  async function scrubDeletedSession(body, principal) {
    if (!body || Object.keys(body).length !== 1 ||
        !valid(principal?.uid) || !valid(body.sessionId)) {
      throw Error("invalid-retention-target");
    }
    const { sessionId } = body, uid = principal.uid;
    const session = db.doc(`artifacts/reflect-8fdc8/users/${uid}/sessions/${sessionId}`);
    const privateRoot = `_reflectAiPrivate/reflect-8fdc8/attemptOwners/${uid}/sessions/${sessionId}`;
    const guard = db.doc(privateRoot);
    return db.runTransaction(async tx => {
      if(accountFence) await accountFence.requireActive(tx,uid);
      const checkAttempt = await requireAttempt(tx, uid, sessionId);
      const [live, marker] = await Promise.all([tx.get(session), tx.get(guard)]);
      const state = marker.exists ? marker.data() : null;
      const revoked = state?.provenanceRevoked === true;
      if (live.exists && !revoked) throw Error("session-still-exists");
      // Only the server deletion transaction may initiate a cleanup job.
      if (!revoked) throw Error("revocation-required");
      const progress = state.turnCleanup;
      if (progress !== undefined && (!progress ||
          typeof progress.done !== "boolean" ||
          (progress.done ? progress.cursor !== null : !valid(progress.cursor)))) {
        throw Error("invalid-retention-progress");
      }
      if (progress?.done) return { scrubbed: 0, done: true };
      let query = db.collection(privateRoot + "/turns").orderBy("__name__").limit(MAX_BATCH);
      if (progress) query = query.startAfter(progress.cursor);
      const page = await tx.get(query);
      checkAttempt();
      let scrubbed = 0;
      for (const snapshot of page.docs) {
        const patch = privateTurnProvenancePatch(snapshot.data(),deleteField);
        if (Object.keys(patch).length) {
          tx.update(snapshot.ref, patch);
          scrubbed++;
        }
      }
      const done = page.docs.length < MAX_BATCH;
      tx.set(guard, { turnCleanup: { done,
        cursor: done ? null : page.docs[page.docs.length - 1].id } }, { merge: true });
      return { scrubbed, done };
    });
  }
  // Acceptance events are not billing records. Delete only this exact
  // revoked session's private acceptance documents, never owner goals.
  // Deleting the first bounded page repeatedly requires no cursor.
  async function scrubDeletedSessionAcceptances(body, principal) {
    if (!body || Object.getPrototypeOf(body) !== Object.prototype ||
        Object.keys(body).length !== 1 || !valid(body.sessionId) ||
        !valid(principal?.uid)) throw Error("invalid-retention-target");
    const { sessionId } = body, uid = principal.uid;
    const root = `_reflectAiPrivate/reflect-8fdc8/attemptOwners/${uid}/sessions/${sessionId}`;
    const guard = db.doc(root);
    return db.runTransaction(async tx => {
      if(accountFence) await accountFence.requireActive(tx,uid);
      const checkAttempt = await requireAttempt(tx, uid, sessionId);
      const marker = await tx.get(guard);
      const state = marker.exists ? marker.data() : null;
      if (state?.provenanceRevoked !== true) throw Error("revocation-required");
      if (state.acceptanceCleanup !== undefined &&
          (state.acceptanceCleanup === null ||
           typeof state.acceptanceCleanup.done !== "boolean")) {
        throw Error("invalid-retention-progress");
      }
      const page = await tx.get(db.collection(root + "/acceptances")
        .orderBy("__name__").limit(MAX_BATCH));
      checkAttempt();
      for (const snapshot of page.docs) tx.delete(snapshot.ref);
      const done = page.docs.length < MAX_BATCH;
      tx.set(guard, { acceptanceCleanup: { done } }, { merge: true });
      return { deleted: page.docs.length, done };
    });
  }
  // Prototype server deletion entry: the revocation marker and removal
  // of the session must share one transaction. No public route yet.
  async function revokeAndDeleteSession(body, principal) {
    if (!body || Object.getPrototypeOf(body) !== Object.prototype ||
        Object.keys(body).sort().join(",") !== "confirmed,sessionId" ||
        !valid(principal?.uid) || !valid(body.sessionId) || body.confirmed !== true) {
      throw Error("invalid-retention-target");
    }
    const {sessionId} = body, uid = principal.uid;
    const session = db.doc(`artifacts/reflect-8fdc8/users/${uid}/sessions/${sessionId}`);
    const guard = db.doc(`_reflectAiPrivate/reflect-8fdc8/attemptOwners/${uid}/sessions/${sessionId}`);
    const job = db.doc(JOB_ROOT + "/" + jobId(uid, sessionId));
    return db.runTransaction(async tx => {
      if(accountFence) await accountFence.requireActive(tx,uid);
      if(requireDeletionFlag){
        const flag=await tx.get(db.doc(DELETION_FLAG));
        if(!sessionDeletionAllowed(flag,uid)) throw Error("session-deletion-disabled");
      }
      const [live, marker, queued] = await Promise.all([tx.get(session), tx.get(guard), tx.get(job)]);
      const revoked = marker.exists && marker.data()?.provenanceRevoked === true;
      if (!live.exists && !revoked) throw Error("session-not-found");
      if (live.exists && live.data()?.archivedAt != null) throw Error("archived-session-deletion-blocked");
      // Preserve any existing valid fence. Do not normalize malformed
      // markers or report a legacy job as covered by this new scope.
      const sourceFence=db.doc(`artifacts/reflect-8fdc8/users/${uid}/memoryControl/sourceCleanup`);
      let needsFence=false;
      if(isolateDerivedMemory){
        const snapshot=await tx.get(sourceFence);
        if(snapshot.exists===false) needsFence=true;
        else{
          const value=snapshot.exists===true?snapshot.data():null;
          if(!value||value.schemaVersion!==1||value.ownerId!==uid||
             value.state!=="source-cleanup-unverified")
            throw Error("memory-source-cleanup-fence-required");
        }
      }
      // Coordinated prototype directory change signal. Read before writes,
      // increment only on actual removal (idempotent replay is unchanged).
      const revision=db.doc(`artifacts/reflect-8fdc8/users/${uid}/sessionDirectoryControl/revision`);
      let nextVersion=null;
      if(isolateDerivedMemory&&live.exists){
        const snapshot=await tx.get(revision);
        const value=snapshot.exists===true?snapshot.data():null;
        if(snapshot.exists!==false&&(!value||Object.keys(value).join(',')!=="version"||
          !Number.isSafeInteger(value.version)||value.version<1||value.version>=Number.MAX_SAFE_INTEGER))
          throw Error("invalid-session-directory-revision");
        nextVersion=(value?.version??0)+1;
      }
      let retentionStatus="pending";
      if (queued.exists) {
        const prior = queued.data();
        retentionStatus=prior.status;
        if (memoryRequired && (prior?.memoryCleanupRequired!==true||
            (isolateDerivedMemory&&prior.status==="complete"))) throw Error("invalid-retention-memory-scope");
        if (!revoked || prior.uid !== uid || prior.sessionId !== sessionId ||
            prior.schemaVersion !== 1 || !["pending","complete","attention"].includes(prior.status)) {
          throw Error("invalid-retention-job");
        }
      } else {
        tx.set(job, {schemaVersion:1, uid, sessionId, status:"pending",
          ...(memoryRequired?{memoryCleanupRequired:true}:{})});
      }
      // A shared topic may contain multiple sources. Keep derived data
      // intact and fenced; no bounded worker observation clears this marker.
      // Flagged hosted jobs remain pending, not complete, with the existing
      // non-demo worker. The demo worker still rejects hosted environments.
      if (demoMemoryCleanup||needsFence) tx.set(sourceFence,
        {schemaVersion:1,ownerId:uid,state:"source-cleanup-unverified"},{merge:true});
      if (!revoked) tx.set(guard, {provenanceRevoked:true}, {merge:true});
      if (live.exists) tx.delete(session);
      if(nextVersion!==null)tx.set(revision,{version:nextVersion});
      return {
        revoked:true,
        retentionStatus,
        // Queue completion is not proof that every shared/indirect record was erased.
        derivedDataStatus:memoryRequired?"fenced-unverified":"not-scheduled",
        // Deletion does not inspect provider receipts or settle a possible charge.
        providerSettlement:"unverified"
      };
    });
  }
  // Read-side migration primitive for the same canonical tombstone. Metadata
  // only, no transcript or raw revoked ID egress. Not an HTTP route.
  // The future directory transport must reuse verified owner admission;
  // caller supplies only the trusted principal UID, never a request UID.
  async function listReadableSessionIds({after=null}={},principal){
    if(accountFence===null||!valid(principal?.uid)||!(after===null||valid(after)))
      throw Error("invalid-session-directory-scope");
    const uid=principal.uid,root="artifacts/reflect-8fdc8/users/"+uid+"/sessions";
    const privateRoot="_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+uid+"/sessions/";
    const pageSize=DIRECTORY_PAGE_SIZE,scanLimit=DIRECTORY_SCAN_LIMIT;
    return db.runTransaction(async tx=>{
      await accountFence.requireActive(tx,uid);
      let q=db.collection(root).orderBy("__name__").select("uid","ownerUid");
      if(after!==null)q=q.startAfter(after);
      const snapshot=await tx.get(q.limit(scanLimit+1));
      const rows=snapshot.docs.slice(0,scanLimit);
      if(rows.some(row=>!valid(row.id)))throw Error("invalid-session-directory-id");
      const markers=await Promise.all(rows.map(row=>tx.get(db.doc(privateRoot+row.id))));
      const ids=[];
      let more=snapshot.docs.length>scanLimit;
      for(let i=0;i<rows.length;i++){
        const marker=markers[i],data=rows[i].data();
        if(marker?.exists!==false&&!(marker?.exists===true&&marker.data()?.provenanceRevoked===false))continue;
        if(!data||(data.uid!=null&&data.uid!==uid)||(data.ownerUid!=null&&data.ownerUid!==uid))continue;
        if(ids.length===pageSize){more=true;break;}
        ids.push(rows[i].id);
      }
      // Never return a revoked source as cursor or silently claim that
      // a bounded scan with no progress is the owner's complete history.
      if(more&&!ids.length)throw Error("session-directory-scan-blocked");
      return {ids,nextAfter:more?ids.at(-1):null};
    });
  }
  // Operator-only, read-only readiness observation. No raw IDs, source
  // content, UID, counter contents, tokens or quota consumption in output.
  // Each page is guarded; revision stability is NOT proof against old
  // clients/Admin writes that bypass the coordinated revision protocol.
  async function inspectSessionDirectoryReadiness(principal){
    if(accountFence===null||!valid(principal?.uid))throw Error("invalid-session-directory-scope");
    const uid=principal.uid;
    const {validDirectoryQuota,MAX_DIRECTORY_PAGES_PER_UTC_HOUR,HOUR_MS}=require("./contextPreviewQuota.cjs");
    const MAX_PAGES=32;
    const revisionRef=db.doc("artifacts/reflect-8fdc8/users/"+uid+"/sessionDirectoryControl/revision");
    const oldRef=db.doc("_reflectAiPrivate/reflect-8fdc8/sessionDirectoryQuotas/"+uid);
    const quotaRef=db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+uid+"/directoryControl/quota");
    async function metadata(){
      const now=clock();
      if(!Number.isSafeInteger(now)||now<0||now>8640000000000000)throw Error("invalid-server-time");
      const hour=Math.floor(now/HOUR_MS);
      return db.runTransaction(async tx=>{
        await accountFence.requireActive(tx,uid);
        const [rev,old,quota]=await Promise.all([tx.get(revisionRef),tx.get(oldRef),tx.get(quotaRef)]);
        if([rev,old,quota].some(s=>typeof s?.exists!=="boolean"))throw Error("directory-preflight-unavailable");
        const value=rev.exists?rev.data():null;
        const version=rev.exists?value?.version:0;
        const validRevision=!rev.exists||(value&&Object.keys(value).join(",")==="version"&&
          Number.isSafeInteger(version)&&version>=1&&version<Number.MAX_SAFE_INTEGER);
        const counter=quota.exists?quota.data():null;
        const validQuota=!quota.exists||validDirectoryQuota(counter,uid,hour);
        const remaining=validQuota?MAX_DIRECTORY_PAGES_PER_UTC_HOUR-(counter?.hour===hour?counter.count:0):null;
        return {version:validRevision?version:null,revision:!rev.exists?"absent":validRevision?"valid":"invalid",
          legacyQuota:old.exists?"present":"absent",
          quota:!quota.exists?"absent":validQuota?"valid":"invalid",remaining,hour};
      });
    }
    function blocked(meta,reason){
      return {status:"blocked",reason,revision:meta.revision,legacyQuota:meta.legacyQuota,
        quota:meta.quota,activeIds:null,pages:null,remainingPageRequests:meta.remaining,
        fullRefreshesRemaining:null,exportFits:false};
    }
    const initial=await metadata();
    const issue=m=>m.revision==="invalid"?"invalid-revision":m.legacyQuota==="present"?"legacy-quota-present":
      m.quota==="invalid"?"invalid-quota":null;
    if(issue(initial))return blocked(initial,issue(initial));
    let after=null,activeIds=0,pages=0;
    try{
      for(;pages<MAX_PAGES;){
        const page=await listReadableSessionIds({after},{uid});
        pages++;activeIds+=page.ids.length;
        if(page.nextAfter===null){after=null;break;}
        if(after!==null&&page.nextAfter<=after)throw Error("directory-preflight-no-progress");
        after=page.nextAfter;
      }
    }catch(error){
      if(error?.message==="account-revoked")throw error;
      return blocked(initial,"directory-scan-unavailable");
    }
    const final=await metadata();
    if(issue(final))return blocked(final,issue(final));
    if(initial.version!==final.version||initial.revision!==final.revision)
      return blocked(final,"revision-changed");
    if(after!==null)return blocked(final,"directory-page-bound");
    const fullRefreshesRemaining=Math.floor(final.remaining/pages);
    // One initial library scan and one two-scan export in the current
    // window, not a capacity SLA, reservation or guarantee for later reads.
    const ready=fullRefreshesRemaining>=3;
    return {status:ready?"ready-observed":"blocked",reason:ready?null:"insufficient-current-quota",
      revision:final.revision,legacyQuota:final.legacyQuota,quota:final.quota,
      activeIds,pages,remainingPageRequests:final.remaining,fullRefreshesRemaining,
      exportFits:fullRefreshesRemaining>=2};
  }
  return Object.freeze({ scrubDeletedSession, scrubDeletedSessionAcceptances, revokeAndDeleteSession, listReadableSessionIds, inspectSessionDirectoryReadiness });
}
module.exports = { createProvenanceRetention, privateTurnProvenancePatch, requireLegacyRetentionScope, JOB_ROOT, jobId, DELETION_FLAG, DIRECTORY_PAGE_SIZE, DIRECTORY_SCAN_LIMIT, sessionDeletionAllowed };
