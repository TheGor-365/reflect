"use strict";
/**
 * One signed, owner-scoped session only. These are LIMITS, never blanket
 * authorizations for diary, profile, other sessions or silent model access.
 * Legacy clients omit contextLevel and retain the original 4/1200 boundary,
 * so a rolling staging release cannot invalidate an existing approval.
 */
const { PolicyError, LIMITS } = require("./policy.cjs");
const WINDOWS = Object.freeze({
  optimal: Object.freeze({ maxTurns: 2, maxBytes: 400 }),
  detailed: Object.freeze({ maxTurns: 4, maxBytes: 800 }),
  deep: Object.freeze({ maxTurns: 6, maxBytes: 1100 })
});
const MAX_CONTEXT_TURNS = 6;
const MAX_CONTEXT_BYTES = 1200;
function contextWindow(contextLevel) {
  if (contextLevel === undefined) {
    return Object.freeze({ contextLevel: null, maxTurns: 4, maxBytes: 1200 });
  }
  if (typeof contextLevel !== "string" ||
      !Object.hasOwn(WINDOWS, contextLevel)) {
    throw new PolicyError("invalid-argument");
  }
  return Object.freeze({ contextLevel, ...WINDOWS[contextLevel] });
}
// Ordinary context retains the owner's depth (number of recent turns), not
// the old explicit-preview byte allowance. This absolute raw upper bound
// follows from the largest permitted full-wire estimate and output reserve;
// actual serialized fit is checked independently before dispatch.
const ORDINARY_SELECTION_POLICY = "recent-user-v2";
const MAX_ORDINARY_CONTEXT_BYTES = 2 * (LIMITS.maxUserTokensPerUtcDay - 1024);
function ordinaryContextWindow(contextLevel) {
  const legacy=contextWindow(contextLevel);
  if(legacy.contextLevel===null)throw new PolicyError("invalid-argument");
  return Object.freeze({contextLevel:legacy.contextLevel,maxTurns:legacy.maxTurns,
    maxBytes:MAX_ORDINARY_CONTEXT_BYTES});
}
// Coverage is numeric descriptive metadata, not an authorization credential.
function normalizeOrdinaryCoverage(value, count) {
  if(!value||typeof value!=="object"||Array.isArray(value)||
     Object.getPrototypeOf(value)!==Object.prototype||
     Object.keys(value).sort().join(",")!=="availableTurns,clippedTurns,omittedTurns"||
     !Number.isSafeInteger(count)||count<1||count>MAX_CONTEXT_TURNS||
     !Number.isSafeInteger(value.availableTurns)||value.availableTurns<count||
     value.availableTurns>999||value.omittedTurns!==value.availableTurns-count||
     !Number.isSafeInteger(value.clippedTurns)||value.clippedTurns<0||value.clippedTurns>count)return null;
  return Object.freeze({availableTurns:value.availableTurns,
    omittedTurns:value.omittedTurns,clippedTurns:value.clippedTurns});
}
module.exports = {
  normalizeOrdinaryCoverage, WINDOWS, MAX_CONTEXT_TURNS, MAX_CONTEXT_BYTES, contextWindow,
  ORDINARY_SELECTION_POLICY, MAX_ORDINARY_CONTEXT_BYTES, ordinaryContextWindow
};
