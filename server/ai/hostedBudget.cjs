"use strict";
const {createAccountRevocationFence}=require("../privacy/accountRevocationFence.cjs");

/**
 * Durable staging budget. No plaintext user content, model output or
 * credentials are written to Firestore. Authoritative writes use one
 * transaction: owner/day, global/day, kill switch, immutable request ledger.
 * An in-flight/failed call keeps its full money/token reservation.
 */
const { createHash } = require("node:crypto");
const { PolicyError, LIMITS, planQuotaReservation, assertAssembledFootprint, aggregateQuotaPolicy, planRollingRequestRate, failCapacity } = require("./policy.cjs");
const { MAX_STRUCTURED_OUTPUT_TOKENS } = require("./xaiContract.cjs");
const { MAX_ORDINARY_CONTEXT_BYTES } = require("./contextLevels.cjs");
const { planMoneyReservation, estimateReservationTicks, normalizeObservedUsage, replaceReservation } = require("./xaiCost.cjs");

const ROOT = "_reflectAiPrivate";
const NAMESPACE = "reflect-8fdc8";
const MAX_MESSAGE_BYTES = 2000;
// Conservative provisional limits for signed staging only, in 10^10 ticks/$.
const LIMITS_TICKS = Object.freeze({
  maxPerRequestTicks: 100_000_000, // $0.01 reserved per request
  maxOwnerDayTicks: 500_000_000,   // $0.05 reserved / owner / UTC day
  maxGlobalDayTicks: 2_000_000_000 // $0.20 reserved / staging project / UTC day
});
// Ordinary full-wire reservation can legitimately exceed the former fixed
// $0.01 hold. Defaults retain the existing owner/project daily ceilings;
// the maximum per-request estimate follows the existing A3 ceiling.
const ORDINARY_ACCOUNTING_VERSION="ordinary-actual-v1";
function ordinaryMoneyLimits(env=process.env) {
  const defaults={
    maxPerRequestTicks:estimateReservationTicks(LIMITS.maxUserTokensPerUtcDay-MAX_STRUCTURED_OUTPUT_TOKENS,MAX_STRUCTURED_OUTPUT_TOKENS),
    maxOwnerDayTicks:LIMITS_TICKS.maxOwnerDayTicks,
    maxGlobalDayTicks:LIMITS_TICKS.maxGlobalDayTicks
  };
  const fields={maxPerRequestTicks:"REFLECT_AI_MAX_REQUEST_TICKS",
    maxOwnerDayTicks:"REFLECT_AI_MAX_OWNER_DAY_TICKS",maxGlobalDayTicks:"REFLECT_AI_MAX_PROJECT_DAY_TICKS"};
  const result={};
  for(const [field,key] of Object.entries(fields)){
    const value=env[key]===undefined?defaults[field]:
      typeof env[key]==="string"&&/^[1-9][0-9]*$/.test(env[key])?Number(env[key]):NaN;
    if(!Number.isSafeInteger(value)||value<1)fail("unsafe-environment");
    result[field]=value;
  }
  if(result.maxPerRequestTicks>result.maxOwnerDayTicks||
     result.maxOwnerDayTicks>result.maxGlobalDayTicks)fail("unsafe-environment");
  return Object.freeze(result);
}
const STAGING_ID = /^(?:reflect-ai-staging|reflect-ai-stage-[a-z0-9-]{4,30})$/;
const fail = code => { throw new PolicyError(code); };
const hash = value => createHash("sha256").update(value).digest("hex");
const int = value => Number.isSafeInteger(value) && value >= 0;
const requestLedgerPath=(uid,requestId)=>`${ROOT}/${NAMESPACE}/requestLedger/${hash("request\0"+uid+"\0"+requestId)}`;

function createHostedBudget(db, projectId, {accountFenceEnabled=false, quotaEnv=process.env, verifySettlementEvidence=null}={}) {
  if (!STAGING_ID.test(projectId || "") ||
      !db || db.projectId !== projectId ||
      typeof db.runTransaction !== "function" ||
      typeof db.collection !== "function") fail("unsafe-environment");
  if(verifySettlementEvidence!==null&&typeof verifySettlementEvidence!=="function")fail("unsafe-environment");
  const accountFence=createAccountRevocationFence({db,projectId,locallyEnabled:accountFenceEnabled});
  const root = db.collection(ROOT).doc(NAMESPACE);
  const flag = root.collection("runtimeFlags").doc("ai");
  const ledger = (uid, requestId) => root.collection("requestLedger")
    .doc(hash("request\0" + uid + "\0" + requestId));
  const dayRefsForDay = (uid, day) => {
    if(typeof day!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(day)||
       !Number.isFinite(Date.parse(day+"T00:00:00.000Z"))||
       new Date(day+"T00:00:00.000Z").toISOString().slice(0,10)!==day)fail("invalid-budget-state");
    return {
      day,
      owner: root.collection("ownerDays")
        .doc(hash("owner\0" + uid + "\0" + day)),
      global: root.collection("globalDays").doc(day)
    };
  };
  const dayRefs=(uid,now)=>dayRefsForDay(uid,new Date(now).toISOString().slice(0,10));
  async function reserve({ uid, requestId, message, nowMs, structured = false, trustedContextBytes = 0,
    assembledRequestFootprint = null, contextMode = assembledRequestFootprint===null?null:"current-session" }) {
    if (!Number.isSafeInteger(nowMs) || nowMs < 0 ||
        nowMs > 8640000000000000 ||
        typeof uid !== "string" || uid.length < 1 || uid.length > 128 ||
        typeof requestId !== "string" ||
        typeof message !== "string" ||
        Buffer.byteLength(message, "utf8") > MAX_MESSAGE_BYTES ||
        !Number.isSafeInteger(trustedContextBytes) ||
        trustedContextBytes < 0 || trustedContextBytes > (assembledRequestFootprint===null?1200:MAX_ORDINARY_CONTEXT_BYTES)) {
      fail("invalid-argument");
    }
    // All live AI routes supply a server-built footprint. The route mode
    // only constrains trusted excerpts; it cannot be chosen by HTTP input.
    if(assembledRequestFootprint===null?contextMode!==null:
      !["single-message","consented-session","current-session"].includes(contextMode)||
      (contextMode==="single-message"?trustedContextBytes!==0:
        !structured||trustedContextBytes<1||
        (contextMode==="consented-session"&&trustedContextBytes>1200)))fail("invalid-argument");
    const footprint=assembledRequestFootprint===null?null:
      assertAssembledFootprint(assembledRequestFootprint,structured?MAX_STRUCTURED_OUTPUT_TOKENS:LIMITS.maxOutputTokens);
    if(footprint&&trustedContextBytes>footprint.serializedBytes)fail("invalid-argument");
    const moneyLimits=footprint?ordinaryMoneyLimits():LIMITS_TICKS;
    const reserveTicks=footprint?estimateReservationTicks(footprint.estimatedInputTokens,footprint.maxOutputTokens):LIMITS_TICKS.maxPerRequestTicks;
    const quotaLimits=aggregateQuotaPolicy(quotaEnv);
    const keys = dayRefs(uid, nowMs);
    const dayStart=Date.parse(keys.day+"T00:00:00.000Z");
    const previousKeys=dayStart>0&&nowMs-dayStart<60000?dayRefs(uid,dayStart-1):null;
    const req = ledger(uid, requestId);
    // Context bytes are SERVER-owned output of memory.authorize(), never
    // client budget parameters. Fail closed when estimated prompt grows
    // past the established staging per-request input ceiling.
    const estimatedRaw = Math.ceil(
      (Buffer.byteLength(message, "utf8") + trustedContextBytes) / 2
    ) + 100;
    if (!footprint && trustedContextBytes && estimatedRaw > LIMITS.maxInputTokens) {
      failCapacity("reflect-token-limit");
    }
    const estimated = footprint?footprint.estimatedInputTokens:Math.min(LIMITS.maxInputTokens, estimatedRaw);
    return db.runTransaction(async tx => {
      if(accountFence) await accountFence.requireActive(tx,uid);
      const [flagSnap, ledgerSnap, ownerSnap, globalSnap] = await Promise.all([
        tx.get(flag), tx.get(req), tx.get(keys.owner), tx.get(keys.global)
      ]);
      if (!flagSnap.exists || flagSnap.data()?.enabled !== true) {
        fail("unavailable");
      }
      // Immutable, cross-day ledger, no TTL. Prevents double provider charge
      // for a requestId even when a response was lost or the process crashed.
      if (ledgerSnap.exists) fail("already-exists");
      const owner = ownerSnap.exists ? ownerSnap.data() : null;
      const global = globalSnap.exists ? globalSnap.data() : null;
      // These documents are keyed by the exact UTC day. A mismatched
      // existing day is corruption, not permission to reset prior totals.
      if((ownerSnap.exists&&owner?.day!==keys.day)||(globalSnap.exists&&global?.day!==keys.day))
        fail("invalid-budget-state");
      const globalTokens = global?.reservedTokens ?? 0;
      if (!int(globalTokens)) fail("invalid-quota-state");
      // Historical project-day documents have no request count/window.
      // Preserve money/token totals; track only newly observed admissions.
      function projectRate(data,day){
        if(data==null)return {count:0,recent:[],trackedSinceMs:null};
        if(data.day!==day)fail("invalid-quota-state");
        const fields=["rateTrackedCount","rateRecent","rateTrackedSinceMs"];
        const present=fields.filter(k=>Object.hasOwn(data,k)).length;
        if(present===0)return {count:0,recent:[],trackedSinceMs:null};
        if(present!==fields.length||!int(data.rateTrackedCount)||!Array.isArray(data.rateRecent)||
           data.rateRecent.length>100||data.rateRecent.length>data.rateTrackedCount||
           !int(data.rateTrackedSinceMs)||data.rateTrackedSinceMs>nowMs||
           new Date(data.rateTrackedSinceMs).toISOString().slice(0,10)!==day||
           data.rateRecent.some(t=>!int(t)||t<data.rateTrackedSinceMs||t>nowMs||
             new Date(t).toISOString().slice(0,10)!==day))fail("invalid-quota-state");
        return {count:data.rateTrackedCount,recent:data.rateRecent,trackedSinceMs:data.rateTrackedSinceMs};
      }
      const currentProjectRate=projectRate(global,keys.day);
      let previousOwnerRecent=[],previousProjectRecent=[];
      if(previousKeys){
        const [prevOwnerSnap,prevGlobalSnap]=await Promise.all([tx.get(previousKeys.owner),tx.get(previousKeys.global)]);
        if(prevOwnerSnap.exists){
          const previous=prevOwnerSnap.data();
          if(previous?.day!==previousKeys.day||!Array.isArray(previous.recent))fail("invalid-quota-state");
          previousOwnerRecent=previous.recent;
        }
        if(prevGlobalSnap.exists)previousProjectRecent=projectRate(prevGlobalSnap.data(),previousKeys.day).recent;
      }
      const projectRateAfter=planRollingRequestRate({nowMs,count:currentProjectRate.count,
        recent:currentProjectRate.recent,previousRecent:previousProjectRecent,
        maxPerMinute:quotaLimits.maxProjectPerMinute,maxPerDay:quotaLimits.maxProjectPerUtcDay});
      const tokens = planQuotaReservation(owner && {
        day: owner.day, count: owner.count,
        reservedTokens: owner.reservedTokens,
        recent: owner.recent, ids: []
      }, {
        nowMs, requestId, estimatedInputTokens: estimated,
        projectReservedTokens: globalTokens,quotaLimits,previousRecent:previousOwnerRecent,
        maxOutputTokens: structured ? MAX_STRUCTURED_OUTPUT_TOKENS : LIMITS.maxOutputTokens,
        ...(footprint?{assembledRequestFootprint:footprint}:{})
      });
      const spend = planMoneyReservation({
        nowMs, reserveTicks,
        limits: moneyLimits,
        counters: {
          day: keys.day,
          ownerCommittedAndReservedTicks: owner?.moneyTicks ?? 0,
          globalCommittedAndReservedTicks: global?.moneyTicks ?? 0
        }
      });
      tx.set(keys.owner, {
        day: keys.day, count: tokens.count,
        reservedTokens: tokens.reservedTokens,
        recent: tokens.recent, ids: [],
        moneyTicks: spend.ownerCommittedAndReservedTicksAfter
      });
      tx.set(keys.global, {
        day: keys.day,
        reservedTokens: tokens.projectReservedTokensAfter,
        moneyTicks: spend.globalCommittedAndReservedTicksAfter,
        rateTrackedCount:projectRateAfter.count,rateRecent:projectRateAfter.recent,
        rateTrackedSinceMs:currentProjectRate.trackedSinceMs??nowMs
      });
      tx.create(req, {
        status: "reserved", day: keys.day,
        reservedUsdTicks: spend.reserveTicks,
        reservedTokens: tokens.reservationTokens,
        ...(footprint?{assembledRequestFootprint:footprint,accountingVersion:ORDINARY_ACCOUNTING_VERSION,contextMode}:{}),
        createdAt: new Date(nowMs)
      });
      return Object.freeze({ reservedUsdTicks: spend.reserveTicks });
    });
  }

  // Shared original-day reconciliation: the caller must establish exactly
  // one unsettled hold in the same transaction before invoking this helper.
  async function settleKnown(tx,uid,state,actualUsdTicks,actualTokens){
    const keys=dayRefsForDay(uid,state.day);
    const [ownerSnap,globalSnap]=await Promise.all([tx.get(keys.owner),tx.get(keys.global)]);
    const owner=ownerSnap.data(),global=globalSnap.data();
    if(!ownerSnap.exists||!globalSnap.exists||owner?.day!==keys.day||global?.day!==keys.day||
       !int(owner.reservedTokens)||!int(global.reservedTokens)||
       owner.reservedTokens<state.reservedTokens||global.reservedTokens<state.reservedTokens)
      fail("invalid-budget-state");
    const ownerPatch={moneyTicks:replaceReservation(owner.moneyTicks,state.reservedUsdTicks,actualUsdTicks)};
    const globalPatch={moneyTicks:replaceReservation(global.moneyTicks,state.reservedUsdTicks,actualUsdTicks)};
    if(actualTokens!==null){
      ownerPatch.reservedTokens=replaceReservation(owner.reservedTokens,state.reservedTokens,actualTokens);
      globalPatch.reservedTokens=replaceReservation(global.reservedTokens,state.reservedTokens,actualTokens);
    }
    tx.update(keys.owner,ownerPatch);
    tx.update(keys.global,globalPatch);
  }

  // Settlement remains available after revocation. Only new versioned
  // ordinary entries reconcile aggregates; historical entries retain their
  // previous conservative accounting, with no migration or retroactive refund.
  async function finish({ uid, requestId, status, nowMs, actualUsdTicks = null, actualUsage = null, certifiedNoDispatch = false }) {
    if (!["completed", "failed"].includes(status) ||
        (actualUsdTicks !== null && !int(actualUsdTicks)) ||
        !Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs>8640000000000000 ||
        typeof uid!=="string"||uid.length<1||uid.length>128||
        typeof requestId!=="string"||!/^[-A-Za-z0-9_]{12,80}$/.test(requestId))fail("invalid-argument");
    const usage=normalizeObservedUsage(actualUsage);
    if(typeof certifiedNoDispatch!=="boolean"||(certifiedNoDispatch&&
      (status!=="failed"||actualUsdTicks!==0||usage?.inputTokens!==0||usage?.outputTokens!==0)))
      fail("invalid-argument");
    const ref = ledger(uid, requestId);
    return db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) fail("missing-reservation");
      const state = snap.data();
      if(state?.accountingVersion===ORDINARY_ACCOUNTING_VERSION){
        if(state.status===status){
          if(state.actualUsdTicks!==actualUsdTicks||
             (state.certifiedNoDispatch===true)!==certifiedNoDispatch||
             JSON.stringify(normalizeObservedUsage(state.actualUsage))!==JSON.stringify(usage))
            fail("already-exists");
          return;
        }
        if(state.status!=="reserved")fail("already-exists");
        if(!int(state.reservedUsdTicks)||state.reservedUsdTicks===0||
           !int(state.reservedTokens)||state.reservedTokens===0)fail("invalid-budget-state");
        const known=actualUsdTicks!==null;
        const actualTokens=usage?usage.inputTokens+usage.outputTokens:null;
        const overReserved=known&&actualUsdTicks>state.reservedUsdTicks;
        const overReservedTokens=known&&actualTokens!==null&&actualTokens>state.reservedTokens;
        if(known)await settleKnown(tx,uid,state,actualUsdTicks,actualTokens);
        tx.update(ref,{status,actualUsdTicks,actualUsage:usage,overReserved,overReservedTokens,
          certifiedNoDispatch,
          settlementState:certifiedNoDispatch?"not-dispatched":!known?"unknown-hold":overReserved||overReservedTokens?"actual-exceeds-reserve":"actual-settled",
          finishedAt:new Date(nowMs)});
        // The aggregate limits govern subsequent admissions; an observed excess
        // is recorded truthfully, never a routine global runtime flag mutation.
        return;
      }
      if(state?.accountingVersion!==undefined||certifiedNoDispatch)fail("invalid-budget-state");
      if (state.status === status) return;
      if (state.status !== "reserved") fail("already-exists");
      tx.update(ref, {
        status, actualUsdTicks,
        overReserved: actualUsdTicks !== null &&
          actualUsdTicks > state.reservedUsdTicks,
        finishedAt: new Date(nowMs)
      });
      // Unknown/failed outcome never releases the reservation. A charge
      // exceeding the provisional reserve shuts off new reservations.
      if (actualUsdTicks !== null &&
          actualUsdTicks > state.reservedUsdTicks) {
        tx.set(flag, { enabled: false, reason: "over-reservation" }, { merge: true });
      }
    });
  }
  // Trusted server-only reconciliation seam. Disabled by default and never
  // wired to an HTTP route. The verifier must independently establish the
  // exact original request association and actual terminal provider charge;
  // a day total, estimate, operator-supplied number or elapsed time is NOT
  // evidence. No provider API verifier is assumed or enabled here.
  async function reconcileUnknown({uid,requestId,nowMs}={}){
    if(verifySettlementEvidence===null)fail("unsafe-environment");
    if(typeof uid!=="string"||uid.length<1||uid.length>128||
       typeof requestId!=="string"||!/^[-A-Za-z0-9_]{12,80}$/.test(requestId)||
       !int(nowMs)||nowMs>8640000000000000)fail("invalid-argument");
    const ref=ledger(uid,requestId),requestKey=hash("request\0"+uid+"\0"+requestId);
    function targetOf(state){
      if(!state||state.accountingVersion!==ORDINARY_ACCOUNTING_VERSION||
         !["completed","failed"].includes(state.status)||state.certifiedNoDispatch===true||
         !int(state.reservedUsdTicks)||!state.reservedUsdTicks||
         !int(state.reservedTokens)||!state.reservedTokens)fail("invalid-budget-state");
      dayRefsForDay(uid,state.day);
      if(state.settlementState!=="unknown-hold"&&!state.reconciledEvidenceHash)fail("already-exists");
      return Object.freeze({requestKey,day:state.day,status:state.status,
        reservedUsdTicks:state.reservedUsdTicks,reservedTokens:state.reservedTokens});
    }
    const original=await db.runTransaction(async tx=>{
      const snap=await tx.get(ref);if(!snap.exists)fail("missing-reservation");
      return targetOf(snap.data());
    });
    // No external calls in a retried transaction. The result is an internal
    // verifier attestation, not a receipt accepted from a browser or operator.
    const proof=await verifySettlementEvidence(original);
    if(!proof||Object.getPrototypeOf(proof)!==Object.prototype||
       Object.keys(proof).sort().join(",")!=="actualUsage,actualUsdTicks,day,evidenceHash,requestKey"||
       proof.requestKey!==requestKey||proof.day!==original.day||
       typeof proof.evidenceHash!=="string"||! /^[a-f0-9]{64}$/.test(proof.evidenceHash)||
       !int(proof.actualUsdTicks))fail("permission-denied");
    const usage=normalizeObservedUsage(proof.actualUsage);
    const evidenceHash=proof.evidenceHash,actualUsdTicks=proof.actualUsdTicks;
    // Separate private evidence index keeps request ledger rows homogeneous.
    // It prevents one verified receipt being applied to two request IDs.
    const evidenceRef=root.collection("settlementEvidence").doc(hash("settlement-evidence\0"+evidenceHash));
    return db.runTransaction(async tx=>{
      const [snap,evidenceSnap]=await Promise.all([tx.get(ref),tx.get(evidenceRef)]);
      if(!snap.exists)fail("missing-reservation");
      const state=snap.data();
      if(JSON.stringify(targetOf(state))!==JSON.stringify(original))fail("permission-denied");
      const savedUsage=normalizeObservedUsage(state.actualUsage);
      if(savedUsage&&usage&&JSON.stringify(savedUsage)!==JSON.stringify(usage))fail("already-exists");
      const finalUsage=usage||savedUsage;
      if(state.reconciledEvidenceHash){
        if(state.reconciledEvidenceHash!==evidenceHash||state.actualUsdTicks!==actualUsdTicks||
           JSON.stringify(savedUsage)!==JSON.stringify(finalUsage)||
           !evidenceSnap.exists||evidenceSnap.data()?.requestKey!==requestKey||
           evidenceSnap.data()?.day!==state.day||evidenceSnap.data()?.kind!=="settlement-evidence-v1")fail("already-exists");
        return Object.freeze({status:"already-reconciled"});
      }
      if(evidenceSnap.exists||state.actualUsdTicks!==null||state.settlementState!=="unknown-hold")fail("already-exists");
      const actualTokens=finalUsage?finalUsage.inputTokens+finalUsage.outputTokens:null;
      const overReserved=actualUsdTicks>state.reservedUsdTicks;
      const overReservedTokens=actualTokens!==null&&actualTokens>state.reservedTokens;
      await settleKnown(tx,uid,state,actualUsdTicks,actualTokens);
      tx.create(evidenceRef,{kind:"settlement-evidence-v1",requestKey,day:state.day});
      tx.update(ref,{actualUsdTicks,actualUsage:finalUsage,overReserved,overReservedTokens,
        settlementState:overReserved||overReservedTokens?"actual-exceeds-reserve":"actual-settled",
        reconciledEvidenceHash:evidenceHash,reconciledAt:new Date(nowMs)});
      return Object.freeze({status:"reconciled"});
    });
  }
  return Object.freeze({ reserve, finish, reconcileUnknown });
}

module.exports = {
  createHostedBudget, STAGING_ID, LIMITS_TICKS, MAX_MESSAGE_BYTES,
  ROOT, NAMESPACE, ordinaryMoneyLimits, ORDINARY_ACCOUNTING_VERSION, requestLedgerPath
};
