"use strict";
// Isolated worker: no timer, public endpoint or live runtime registration.
const {createAccountRevocationFence}=require("./accountRevocationFence.cjs");
const {randomUUID} = require("node:crypto");
const { JOB_ROOT, jobId, createProvenanceRetention, requireLegacyRetentionScope } = require("./provenanceRetention.cjs");
const {eligible,afterFailure,afterSuccess,readRetry,MAX_FAILURES} = require("./provenanceRetentionRetry.cjs");
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const {validCursor}=require("./provenanceRetentionCursor.cjs");
const valid = x => typeof x === "string" && ID.test(x);
const {validateSweepClaim,requireSweep}=require("./provenanceRetentionSweepFence.cjs");
const LIMIT = 10;
const ATTEMPT_MS = 300000;
function createProvenanceRetentionWorker({db,projectId,deleteField,clock=Date.now,accountFenceEnabled=false,demoMemoryCleanup=false}) {
  // Explicitly scoped demo only. Legacy jobs retain their existing contract.
  if(typeof demoMemoryCleanup!=="boolean")throw Error("invalid-demo-memory-cleanup");
  if(demoMemoryCleanup)require("./memoryErasureWorker.cjs").createMemoryErasureWorker({db,locallyEnabled:true});
  // Validate dependencies before any queue reads.
  createProvenanceRetention({db,projectId,deleteField,clock,accountFenceEnabled});
  const fence=createAccountRevocationFence({db,projectId,locallyEnabled:accountFenceEnabled});
  async function active(tx,uid){if(!fence)return true;try{await fence.requireActive(tx,uid);return true;}catch(e){if(e.message==="account-revoked")return false;throw e;}}
  if(typeof clock!=="function") throw Error("invalid-retention-clock");
  function now(){
    const t=clock();
    if(!Number.isSafeInteger(t)||t<0||t>Number.MAX_SAFE_INTEGER-ATTEMPT_MS)
      throw Error("invalid-retention-clock");
    return t;
  }
  function target(row,id) {
    if (!row || row.schemaVersion !== 1 || !valid(row.uid) ||
        !valid(row.sessionId) || id !== jobId(row.uid,row.sessionId))
      throw Error("invalid-retention-job");
    return row;
  }
  function attempt(row){
    if(!Object.hasOwn(row,"attempt")||row.attempt===null) return null;
    const a=row.attempt;
    if(!a||typeof a.owner!=="string"||!/^[0-9a-f-]{36}$/.test(a.owner)||
       !Number.isSafeInteger(a.untilMs)||a.untilMs<1) throw Error("invalid-retention-attempt");
    return a;
  }
  // Only the already opted-in demo queue may establish a missing public
  // fence for an older flagged job. Do not repair a malformed present marker
  // or infer deletion from a job alone. Every leased derived transaction
  // must re-read the marker (and never create it during derived work).
  async function readMemoryBoundary(tx,uid,sessionId,allowMissing=false){
    const root="artifacts/reflect-8fdc8/users/"+uid;
    const publicRef=db.doc(root+"/memoryControl/sourceCleanup");
    const [ownerFence,privateOwnerFence,source,guard,publicFence]=await Promise.all([
      tx.get(db.doc(root+"/memoryControl/erasure")),
      tx.get(db.doc("_reflectAiPrivate/reflect-8fdc8/memoryErasureFences/"+uid)),
      tx.get(db.doc(root+"/sessions/"+sessionId)),
      tx.get(db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+uid+"/sessions/"+sessionId)),
      tx.get(publicRef)
    ]);
    if(ownerFence?.exists!==false||privateOwnerFence?.exists!==false)
      throw Error("owner-memory-erasure-fenced");
    if(source.exists!==false||guard.exists!==true||guard.data()?.provenanceRevoked!==true)
      throw Error("deleted-source-fence-required");
    if(publicFence.exists===false&&allowMissing)return publicRef;
    const state=publicFence.exists===true?publicFence.data():null;
    if(!state||state.schemaVersion!==1||state.ownerId!==uid||
       state.state!=="source-cleanup-unverified")
      throw Error("memory-source-cleanup-fence-required");
    return null;
  }
  // Trusted maintenance only, never called from a scheduler or public
  // deletion request. Retry is not remediation or proof of erasure.
  async function retryMemoryAttention(input) {
    if(!demoMemoryCleanup)throw Error("unsafe-memory-attention-retry");
    require("./memoryErasureWorker.cjs").createMemoryErasureWorker({db,locallyEnabled:true});
    const reasons=["unknown-descendants-blocked","descendant-inspection-limit",
      "bounded-scope-exceeded","memory-integrity-or-fence","retry-exhausted"];
    if(!input||Object.getPrototypeOf(input)!==Object.prototype||
       Object.keys(input).sort().join(",")!=="confirmed,expectedReason,expectedRevision,sessionId,uid"||
       input.confirmed!==true||!valid(input.uid)||!valid(input.sessionId)||
       !reasons.includes(input.expectedReason)||!Number.isSafeInteger(input.expectedRevision)||
       input.expectedRevision<0||input.expectedRevision>=Number.MAX_SAFE_INTEGER)
      throw Error("invalid-memory-attention-retry");
    const {uid,sessionId,expectedReason,expectedRevision}=input;
    const id=jobId(uid,sessionId),ref=db.doc(JOB_ROOT+"/"+id);
    return db.runTransaction(async tx=>{
      const snap=await tx.get(ref);
      if(!snap.exists)return {status:"missing"};
      const row=target(snap.data(),id);
      if(row.uid!==uid||row.sessionId!==sessionId||row.memoryCleanupRequired!==true)
        throw Error("invalid-retention-memory-scope");
      const revision=Object.hasOwn(row,"manualRetryRevision")?row.manualRetryRevision:0;
      if(!Number.isSafeInteger(revision)||revision<0||revision>=Number.MAX_SAFE_INTEGER)
        throw Error("invalid-memory-attention-revision");
      if(row.status!=="attention"||revision!==expectedRevision)return {status:"conflict"};
      // Attention is written only after releasing the attempt. Never
      // replace a lease, even an expired one, in this maintenance path.
      if(attempt(row)!==null)return {status:"busy"};
      const retry=readRetry(row);
      const detail=row.memoryCleanup;
      const reason=retry.failures===MAX_FAILURES?"retry-exhausted":
        retry.failures===0&&detail?.scope==="known-direct-v1"&&
        ["blocked","known-direct-pass-observed"].includes(detail.status)?detail.reason:null;
      if(reason!==expectedReason)return {status:"conflict"};
      if(!await active(tx,uid))throw Error("account-revoked");
      const missing=await readMemoryBoundary(tx,uid,sessionId,true);
      if(missing)tx.set(missing,{schemaVersion:1,ownerId:uid,state:"source-cleanup-unverified"});
      // Replace only queue fields. Retain marker, source absence, private
      // cleanup progress and all receipts. A new worker must rediscover.
      tx.update(ref,{status:"pending",attempt:null,retry:afterSuccess(),
        manualRetryRevision:revision+1,
        memoryCleanup:{scope:"known-direct-v1",status:"retry-requested"},
        lastManualRetry:{revision:revision+1,reason,requestedAtMs:now()}});
      return {status:"requeued",revision:revision+1};
    });
  }
  async function runBatch({after = null, diagnostics = false,sweepClaim = null} = {}) {
    const sweep=sweepClaim===null?null:validateSweepClaim(sweepClaim);
    if (!validCursor(after)) {
      throw Error("invalid-worker-cursor");
    }
    let query = db.collection(JOB_ROOT).where("status","==","pending")
      .orderBy("__name__").limit(LIMIT);
    if (after !== null) query = query.startAfter(after);
    const page = await query.get();
    let completed=0, pending=0, failed=0;
    const health={backoff:0,busy:0,attention:0,stale:0,invalidOrStorageFailure:0};
    for (const snapshot of page.docs) {
      try {
        const listed=target(snapshot.data(),snapshot.id);
        const ref=db.doc(JOB_ROOT+"/"+snapshot.id);
        const owner=randomUUID();
        const claimed=await db.runTransaction(async tx=>{
          const checkSweep=await requireSweep(tx,db,sweep,clock);
          const snap=await tx.get(ref);
          if(!snap.exists) return {skip:"stale"};
          const row=target(snap.data(),snapshot.id);
          if(!await active(tx,row.uid))return {skip:"stale"};
          const t=now();
          if(row.status!=="pending") return {skip:"stale"};
          if(Object.hasOwn(row,"memoryCleanupRequired")&&row.memoryCleanupRequired!==true)
            throw Error("invalid-retention-memory-scope");
          // Never reinterpret a scoped job as legacy during a claim or transaction retry.
          if(Object.hasOwn(listed,"memoryCleanupRequired")&&listed.memoryCleanupRequired!==true)
            throw Error("invalid-retention-memory-scope");
          if(Object.hasOwn(listed,"memoryCleanupRequired")!==Object.hasOwn(row,"memoryCleanupRequired"))
            return {skip:"stale"};
          if(row.memoryCleanupRequired!==true)await requireLegacyRetentionScope(tx,db,row.uid,row,listed);
          if(row.memoryCleanupRequired===true&&!demoMemoryCleanup)return {skip:"stale"};
          if(!eligible(row,t)) return {skip:"backoff"};
          const a=attempt(row);
          if(a&&a.untilMs>t) return {skip:"busy"};
          const missing=row.memoryCleanupRequired===true?
            await readMemoryBoundary(tx,row.uid,row.sessionId,true):null;
          checkSweep();
          if(missing)tx.set(missing,{schemaVersion:1,ownerId:row.uid,state:"source-cleanup-unverified"});
          tx.set(ref,{attempt:{owner,untilMs:t+ATTEMPT_MS}},{merge:true});
          return {uid:row.uid,sessionId:row.sessionId,memoryRequired:row.memoryCleanupRequired===true};
        });
        if(claimed.skip){health[claimed.skip]++;pending++;continue;}
        const {uid,sessionId,memoryRequired}=claimed;
        const retention = createProvenanceRetention({db,projectId,deleteField,clock,workerAttempt:owner,workerMemoryCleanupRequired:memoryRequired,sweepClaim:sweep,accountFenceEnabled});
        let ok=false, finished=false, memoryObservation=null, memoryAttention=null;
        // Every derived transaction must still own the same job and sweep.
        const requireLease=async(tx,ownerId,sid)=>{
          const checkSweep=await requireSweep(tx,db,sweep,clock);
          const snap=await tx.get(ref), row=snap.exists?target(snap.data(),snapshot.id):null;
          if(ownerId!==uid||sid!==sessionId||!row||row.memoryCleanupRequired!==true||
             row.uid!==uid||row.sessionId!==sessionId||!await active(tx,uid))
            throw Error("stale-retention-attempt");
          await readMemoryBoundary(tx,uid,sessionId);
          const check=()=>{
            checkSweep();
            const a=attempt(row);
            if(row.status!=="pending"||!a||a.owner!==owner||a.untilMs<=now())
              throw Error("stale-retention-attempt");
          };
          check();return check;
        };
        try {
          const turns=await retention.scrubDeletedSession({sessionId},{uid});
          const events=await retention.scrubDeletedSessionAcceptances({sessionId},{uid});
          finished=turns.done&&events.done;
          if(memoryRequired&&finished){
            const memory=require("./memoryErasureWorker.cjs").createMemoryErasureWorker({db,locallyEnabled:true,requireLease});
            const scope={ownerId:uid,sessionId,scope:"deleted-session-derived-memory",confirmed:true};
            try{
              const discovery=await memory.discoverDeletedSessionTopicsPaged(scope);
              if(discovery.topicIds.length){
                await memory.eraseDeletedSessionTopic({...scope,topicId:discovery.topicIds[0]});
                memoryObservation="topic-processed";
              }else{
                await memory.invalidateDeletedSessionCaches(scope);
                const inspection=await memory.inspectDeletedSessionMemoryDescendants(scope);
                // Never claim complete from separate metadata snapshots.
                // An unknown subtree may belong to a different source.
                memoryObservation="known-direct-pass-observed";
                memoryAttention=inspection.status==="unknown-descendants-observed"?"unknown-descendants-blocked":
                  inspection.status==="inspection-limit"?"descendant-inspection-limit":"residual-scope-unverified";
              }
              finished=false;
            }catch(e){
              const code=e?.message;
              if(["memory-source-discovery-limit","memory-source-erasure-topic-limit",
                "memory-source-erasure-source-limit","memory-cache-erasure-limit"].includes(code)){
                memoryAttention="bounded-scope-exceeded";
              }else if(typeof code==="string"&&/^(invalid-memory-|memory-(source|audit|projection)-|deleted-source-fence-required$|owner-memory-erasure-fenced$)/.test(code)){
                memoryAttention="memory-integrity-or-fence";
              }else throw e;
              finished=false;
            }
          }
          ok=true;
        } catch { /* Never persist raw errors. */ }
        const outcome=await db.runTransaction(async tx=>{
          const checkSweep=await requireSweep(tx,db,sweep,clock);
          const job=await tx.get(ref);
          if(!job.exists) return "stale";
          const row=target(job.data(),snapshot.id), a=attempt(row), t=now();
          if(row.status!=="pending"||row.uid!==uid||row.sessionId!==sessionId||
             !a||a.owner!==owner||a.untilMs<=t) return "stale";
          if(!await active(tx,uid))return "stale";
          // A malformed present flag is not an unflagged legacy job.
          if(memoryRequired ? !Object.hasOwn(row,"memoryCleanupRequired")||row.memoryCleanupRequired!==true :
            Object.hasOwn(row,"memoryCleanupRequired"))return "stale";
          if(!memoryRequired)await requireLegacyRetentionScope(tx,db,uid,row);
          if(ok&&(finished||memoryAttention||memoryObservation)){
            const marker=await tx.get(db.doc(`_reflectAiPrivate/reflect-8fdc8/attemptOwners/${uid}/sessions/${sessionId}`));
            const state=marker.exists?marker.data():null;
            if(state?.provenanceRevoked!==true||state.turnCleanup?.done!==true||
               state.turnCleanup?.cursor!==null||state.acceptanceCleanup?.done!==true)
              throw Error("invalid-retention-progress");
          }
          const patch=ok?{status:memoryAttention?"attention":finished?"complete":"pending",retry:afterSuccess()}:
            afterFailure(row,t);
          if(memoryRequired&&ok&&(memoryObservation||memoryAttention)){
            patch.memoryCleanup={scope:"known-direct-v1",status:memoryObservation||"blocked",
              ...(memoryAttention?{reason:memoryAttention}:{})};
          }
          checkSweep();
          // Replace the observation map rather than retaining a stale reason
          // from a prior attention/retry cycle.
          tx.update(ref,{...patch,attempt:null});
          return ok?(memoryAttention?"attention":finished?"completed":"pending"):(patch.status==="attention"?"attention":"failed");
        });
        if(outcome==="completed") completed++;
        else if(outcome==="failed") failed++;
        else if(outcome==="attention"){health.attention++;failed++;}
        else if(outcome==="stale"){health.stale++;pending++;}
        else pending++;
      } catch {
        // Malformed jobs or storage faults remain visible as aggregate failures.
        health.invalidOrStorageFailure++;
        failed++;
      }
    }
    return { scanned:page.docs.length,completed,pending,failed,
      nextCursor:page.docs.length===LIMIT ? page.docs[page.docs.length-1].id : null,
      ...(diagnostics ? {health} : {}) };
  }
  return Object.freeze({runBatch,retryMemoryAttention});
}
module.exports = {createProvenanceRetentionWorker,LIMIT,ATTEMPT_MS};
