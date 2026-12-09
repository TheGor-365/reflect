"use strict";

/**
 * Stage04F: pure xAI billing primitives, no persistence and no provider calls.
 * The xAI billing documentation reports exact per-response charges as
 * usage.cost_in_usd_ticks, where USD 1 == 10^10 ticks.
 *
 * Neither a calculated token estimate nor a pure reservation proposal is a
 * HARD spending cap: that requires a durable, atomic server transaction and
 * independent provider-side controls. A failed/ambiguous provider request
 * must retain the reservation until reconciliation; never auto-retry.
 */
const { PolicyError, failCapacity } = require("./policy.cjs");

const TICKS_PER_USD = 10_000_000_000;
const fail = code => { throw new PolicyError(code); };
const nonnegativeTicks = x => Number.isSafeInteger(x) && x >= 0;
const positiveTicks = x => Number.isSafeInteger(x) && x > 0;
const plain = x => x !== null && typeof x === "object" &&
  !Array.isArray(x) && Object.getPrototypeOf(x) === Object.prototype;
const utcDay = x => new Date(x).toISOString().slice(0, 10);

/**
 * Never treat a missing receipt as a $0 charge. The response might have
 * succeeded (and billed) even if the vendor or version omits cost metadata.
 * Callers must preserve the budget reservation and reconcile via Usage.
 */
function readProviderCharge(usage) {
  if (!plain(usage)) fail("invalid-provider-response");
  if (!Object.prototype.hasOwnProperty.call(usage, "cost_in_usd_ticks")) {
    return Object.freeze({ actualUsdTicks: null, actualUsd: null });
  }
  const ticks = usage.cost_in_usd_ticks;
  if (!nonnegativeTicks(ticks)) fail("invalid-provider-response");
  return Object.freeze({
    actualUsdTicks: ticks,
    actualUsd: ticks / TICKS_PER_USD
  });
}

/**
 * Pure plan to run WITHIN ONE ATOMIC datastore transaction that reads
 * owner+global budget and a durable request-ID ledger before committing.
 * This function alone grants NO permission to spend.
 *
 * The server, never browser input, chooses limits and reserveTicks.
 * Storage must retain spend + pending reservations and be keyed by the
 * trusted server-side UTC day. All failed/unknown calls retain their reserve.
 */
function planMoneyReservation({
  nowMs, reserveTicks, limits, counters
}) {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 ||
      nowMs > 8640000000000000 || !positiveTicks(reserveTicks) ||
      !plain(limits) ||
      !positiveTicks(limits.maxPerRequestTicks) ||
      !positiveTicks(limits.maxOwnerDayTicks) ||
      !positiveTicks(limits.maxGlobalDayTicks) ||
      !plain(counters) || typeof counters.day !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(counters.day) ||
      !nonnegativeTicks(counters.ownerCommittedAndReservedTicks) ||
      !nonnegativeTicks(counters.globalCommittedAndReservedTicks)) {
    fail("invalid-budget-state");
  }
  const day = utcDay(nowMs);
  // A trusted transactional ledger must stop rollover/replay separately.
  const sameDay = counters.day === day;
  const owner = sameDay ? counters.ownerCommittedAndReservedTicks : 0;
  const global = sameDay ? counters.globalCommittedAndReservedTicks : 0;
  if (reserveTicks > limits.maxPerRequestTicks ||
      owner > limits.maxOwnerDayTicks - reserveTicks ||
      global > limits.maxGlobalDayTicks - reserveTicks) {
    failCapacity("reflect-budget-limit");
  }
  return Object.freeze({
    day, reserveTicks,
    ownerCommittedAndReservedTicksAfter: owner + reserveTicks,
    globalCommittedAndReservedTicksAfter: global + reserveTicks
  });
}

// Full-wire estimates use uncached published rates; no discount assumed.
// Integer ticks per token (USD 1 = 10^10 ticks). Not a provider-side cap.
const { MODEL, INPUT_USD_PER_MILLION, OUTPUT_USD_PER_MILLION } = require("./xaiContract.cjs");
function estimateReservationTicks(inputTokens, outputTokens) {
  if(!positiveTicks(inputTokens)||!positiveTicks(outputTokens))fail("invalid-budget-state");
  const inputRate=INPUT_USD_PER_MILLION*TICKS_PER_USD/1000000;
  const outputRate=OUTPUT_USD_PER_MILLION*TICKS_PER_USD/1000000;
  const ticks=inputTokens*inputRate+outputTokens*outputRate;
  if(!positiveTicks(inputRate)||!positiveTicks(outputRate)||!positiveTicks(ticks))
    fail("invalid-budget-state");
  return ticks;
}
function normalizeObservedUsage(usage) {
  if(usage===null||usage===undefined)return null;
  if(!plain(usage)||Object.keys(usage).sort().join(",")!=="inputTokens,outputTokens"||
     !nonnegativeTicks(usage.inputTokens)||!nonnegativeTicks(usage.outputTokens)||
     !nonnegativeTicks(usage.inputTokens+usage.outputTokens))fail("invalid-budget-state");
  return Object.freeze({inputTokens:usage.inputTokens,outputTokens:usage.outputTokens});
}
// A terminal response's numeric receipt is independent of answer validity.
// Called only after bounded JSON reading on the locked provider HTTP 200 path.
// Never infer settlement from HTTP errors, cancellation, other models, or
// nonterminal/malformed envelopes. Missing/invalid charge remains unknown.
function readTerminalReceipt(payload) {
  if(!plain(payload)||payload.model!==MODEL||
     !["completed","incomplete"].includes(payload.status)||!plain(payload.usage))return null;
  let actualUsdTicks=null, actualUsage=null;
  try{actualUsdTicks=readProviderCharge(payload.usage).actualUsdTicks;}catch{}
  try{actualUsage=normalizeObservedUsage({inputTokens:payload.usage.input_tokens,
    outputTokens:payload.usage.output_tokens});}catch{}
  return Object.freeze({actualUsdTicks,actualUsage});
}
const NO_DISPATCH_SETTLEMENT=Object.freeze({actualUsdTicks:0,
  actualUsage:Object.freeze({inputTokens:0,outputTokens:0}),certifiedNoDispatch:true});
// Replace exactly one known hold with the observed amount. Refuse corrupted
// or missing aggregates rather than reset or clamp existing balances.
function replaceReservation(total, reserved, actual) {
  if(!nonnegativeTicks(total)||!positiveTicks(reserved)||!nonnegativeTicks(actual)||
     total<reserved||!nonnegativeTicks(total-reserved+actual))fail("invalid-budget-state");
  return total-reserved+actual;
}
module.exports = {
  TICKS_PER_USD, readProviderCharge, planMoneyReservation,
  estimateReservationTicks, normalizeObservedUsage, replaceReservation, readTerminalReceipt, NO_DISPATCH_SETTLEMENT
};
