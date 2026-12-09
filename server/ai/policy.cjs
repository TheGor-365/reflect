"use strict";

/**
 * Stage 04A: server-only, provider-neutral policy primitives.
 * NOT a deployed Cloud Function; NOT imported into src/ or a browser bundle.
 * No provider calls, logging, persistence, secrets or personal data retrieval.
 */
const CONSENT_VERSION = "2026-11-07";
const LIMITS = Object.freeze({
  maxMessageChars: 4000,
  maxMessageBytes: 12000,
  maxReplyChars: 2400,
  maxInputTokens: 1200,
  maxOutputTokens: 512,
  maxPerMinute: 2,
  maxPerUtcDay: 10,
  maxUserTokensPerUtcDay: 18000,
  maxGlobalTokensPerUtcDay: 120000
});
const ALLOWED_INPUT_KEYS = Object.freeze(["requestId", "message", "consent"]);
const ALLOWED_CONSENT_KEYS = Object.freeze(["granted", "version", "scope"]);
const ID = /^[a-zA-Z0-9_-]{12,80}$/;
const REDACTED_ERROR = "AI request rejected by server policy.";
const plain = value => value !== null && typeof value === "object" &&
  !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const only = (value, keys) => Object.keys(value).every(k => keys.includes(k));
const validTime = time => Number.isSafeInteger(time) && time >= 0 &&
  time <= 8640000000000000;
const dayUTC = time => new Date(time).toISOString().slice(0, 10);
const bytes = message => Buffer.byteLength(message, "utf8");
const cleanMessage = value => typeof value === "string" &&
  value.trim().length > 0 &&
  value.length <= LIMITS.maxMessageChars &&
  bytes(value) <= LIMITS.maxMessageBytes &&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);

class PolicyError extends Error {
  constructor(code) {
    super(REDACTED_ERROR);
    this.name = "PolicyError";
    this.code = code;
  }
}
const fail = code => { throw new PolicyError(code); };
// Keep legacy internal resource-exhausted semantics. Only a fixed category,
// never scope, counters, limits or balances, crosses the public boundary.
const CAPACITY_CODES=Object.freeze(["reflect-rate-limited","reflect-daily-request-limit",
  "reflect-token-limit","reflect-budget-limit"]);
function failCapacity(category){
  if(!CAPACITY_CODES.includes(category))fail("unsafe-environment");
  const error=new PolicyError("resource-exhausted");
  Object.defineProperty(error,"capacityCategory",{value:category,enumerable:false});
  throw error;
}
function capacityCode(error){
  return error instanceof PolicyError&&error.code==="resource-exhausted"&&
    CAPACITY_CODES.includes(error.capacityCategory)?error.capacityCategory:null;
}

// Reflect-owned estimate ceiling, NOT a tokenizer, model window or effective
// key TPM. Default reuses the existing local owner/day token ceiling; operators
// can narrow it without changing any client or provider setting. A4 revisits
// aggregate accounting; invalid configuration fails closed.
function ordinaryCapacityPolicy(configured=process.env.REFLECT_ORDINARY_MAX_ESTIMATED_TOTAL_TOKENS) {
  const maxEstimatedTotalTokens=configured===undefined?LIMITS.maxUserTokensPerUtcDay:
    (typeof configured==="string"&&/^[1-9][0-9]*$/.test(configured)?Number(configured):NaN);
  if(!Number.isSafeInteger(maxEstimatedTotalTokens)||maxEstimatedTotalTokens<=1024||
     maxEstimatedTotalTokens>LIMITS.maxUserTokensPerUtcDay)fail("unsafe-environment");
  return Object.freeze({version:"ordinary-wire-capacity-v1",estimator:"wire-utf8-div2-v1",
    maxEstimatedTotalTokens});
}

function assertAssembledFootprint(f, expectedOutputTokens) {
  const capacity=ordinaryCapacityPolicy();
  if(![LIMITS.maxOutputTokens,1024].includes(expectedOutputTokens)||!plain(f)||Object.keys(f).sort().join(",")!==
    "estimatedInputTokens,estimatedTotalTokens,estimator,maxOutputTokens,serializedBytes"||
    f.estimator!==capacity.estimator||!Number.isSafeInteger(f.serializedBytes)||f.serializedBytes<1||
    f.estimatedInputTokens!==Math.ceil(f.serializedBytes/2)||f.maxOutputTokens!==expectedOutputTokens||
    !Number.isSafeInteger(f.estimatedTotalTokens)||
    f.estimatedTotalTokens!==f.estimatedInputTokens+f.maxOutputTokens)fail("invalid-argument");
  if(f.estimatedTotalTokens>capacity.maxEstimatedTotalTokens)fail("context-capacity-exceeded");
  // Copy only validated numerical metadata. Never persist the request body.
  return Object.freeze({estimator:f.estimator,serializedBytes:f.serializedBytes,
    estimatedInputTokens:f.estimatedInputTokens,maxOutputTokens:f.maxOutputTokens,
    estimatedTotalTokens:f.estimatedTotalTokens});
}

function assertOrdinaryFootprint(f) { return assertAssembledFootprint(f,1024); }

function validateRequest(body, server) {
  if (!plain(server) || typeof server.uid !== "string" ||
      server.uid.length < 1 || server.uid.length > 128 ||
      server.appCheckVerified !== true) fail("unauthenticated");
  if (!plain(body) || !only(body, ALLOWED_INPUT_KEYS) ||
      Object.keys(body).length !== ALLOWED_INPUT_KEYS.length ||
      typeof body.requestId !== "string" || !ID.test(body.requestId)) {
    fail("invalid-argument");
  }
  if (!plain(body.consent) ||
      !only(body.consent, ALLOWED_CONSENT_KEYS) ||
      Object.keys(body.consent).length !== ALLOWED_CONSENT_KEYS.length ||
      body.consent.granted !== true ||
      body.consent.version !== CONSENT_VERSION ||
      body.consent.scope !== "one-message") {
    fail("permission-denied");
  }
  if (!cleanMessage(body.message)) fail("invalid-argument");

  // Never accept user-selected provider, model, system prompt, UID, existing
  // archive, profile, chatHistory or arbitrary context via request body.
  // Only the deliberately chosen single message crosses this trust boundary.
  return Object.freeze({
    uid: server.uid,
    requestId: body.requestId,
    message: body.message.trim()
  });
}

function validateAssistantReply(value) {
  if (!plain(value) || !only(value, ["text"]) ||
      typeof value.text !== "string" || !value.text.trim() ||
      value.text.length > LIMITS.maxReplyChars ||
      bytes(value.text) > LIMITS.maxReplyChars * 4) {
    fail("invalid-provider-response");
  }
  return Object.freeze({ text: value.text.trim() });
}

// Local admission controls, not the effective xAI key/model RPM or TPM.
function aggregateQuotaPolicy(env=process.env) {
  const fields={
    maxPerMinute:["REFLECT_AI_OWNER_RPM",LIMITS.maxPerMinute,100],
    maxPerUtcDay:["REFLECT_AI_OWNER_REQUESTS_PER_DAY",LIMITS.maxPerUtcDay,1000000],
    maxUserTokensPerUtcDay:["REFLECT_AI_OWNER_TOKENS_PER_DAY",LIMITS.maxUserTokensPerUtcDay,1000000000],
    maxProjectPerMinute:["REFLECT_AI_PROJECT_RPM",20,100],
    maxProjectPerUtcDay:["REFLECT_AI_PROJECT_REQUESTS_PER_DAY",100,1000000],
    maxGlobalTokensPerUtcDay:["REFLECT_AI_PROJECT_TOKENS_PER_DAY",LIMITS.maxGlobalTokensPerUtcDay,1000000000]
  };
  const policy={};
  for(const [field,[key,defaultValue,max]] of Object.entries(fields)){
    const raw=env[key];
    const value=raw===undefined?defaultValue:typeof raw==="string"&&/^[1-9][0-9]*$/.test(raw)?Number(raw):NaN;
    if(!Number.isSafeInteger(value)||value<1||value>max)fail("unsafe-environment");
    policy[field]=value;
  }
  if(policy.maxPerMinute>policy.maxProjectPerMinute||
     policy.maxPerUtcDay>policy.maxProjectPerUtcDay||
     policy.maxUserTokensPerUtcDay>policy.maxGlobalTokensPerUtcDay)fail("unsafe-environment");
  return Object.freeze(policy);
}
function planRollingRequestRate({nowMs,count,recent,previousRecent=[],maxPerMinute,maxPerDay}){
  if(!validTime(nowMs)||!Number.isSafeInteger(count)||count<0||
     !Number.isSafeInteger(maxPerMinute)||maxPerMinute<1||maxPerMinute>100||
     !Number.isSafeInteger(maxPerDay)||maxPerDay<1||maxPerDay>1000000)fail("invalid-quota-state");
  const day=dayUTC(nowMs),start=Date.parse(day+"T00:00:00.000Z");
  const validRecent=(list,from,to)=>Array.isArray(list)&&list.length<=100&&
    list.every(t=>validTime(t)&&t>=from&&t<=to);
  if(!validRecent(recent,start,nowMs)||recent.length>count||
     !validRecent(previousRecent,Math.max(0,start-86400000),start-1))
    fail("invalid-quota-state");
  const active=recent.filter(t=>t>nowMs-60000);
  const carried=previousRecent.filter(t=>t>nowMs-60000);
  if(active.length+carried.length>=maxPerMinute)failCapacity("reflect-rate-limited");
  if(count>=maxPerDay)failCapacity("reflect-daily-request-limit");
  return Object.freeze({count:count+1,recent:[...active,nowMs]});
}
function safeState(input, nowMs) {
  if (!validTime(nowMs)) fail("invalid-server-time");
  const day = dayUTC(nowMs);
  if (input == null) {
    return { day, count: 0, reservedTokens: 0, recent: [], ids: [] };
  }
  if (!plain(input) || typeof input.day !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(input.day) ||
      !Number.isSafeInteger(input.count) || input.count < 0 ||
      !Number.isSafeInteger(input.reservedTokens) || input.reservedTokens < 0 ||
      !Array.isArray(input.recent) || !Array.isArray(input.ids) ||
      input.recent.length > 100 || input.ids.length > 100 ||
      input.recent.some(t => !validTime(t)) ||
      input.ids.some(id => typeof id !== "string" || !ID.test(id))) {
    fail("invalid-quota-state");
  }
  if (input.day !== day) {
    // A real adapter MUST also keep a separate durable request-ID ledger
    // across UTC-day boundaries to prevent idempotency bypass.
    return { day, count: 0, reservedTokens: 0, recent: [], ids: [] };
  }
  return {
    day, count: input.count, reservedTokens: input.reservedTokens,
    recent: input.recent, ids: input.ids
  };
}

/**
 * Synchronous deterministic *proposal*, NOT a concurrency-safe quota.
 * The future backend must read/write BOTH owner + project-wide quota
 * documents and idempotency ledger in one Firestore server transaction.
 * When the provider fails, retain reservations (no free spam retries).
 */
function planQuotaReservation(state, {
  nowMs, requestId, estimatedInputTokens, projectReservedTokens = 0,
  maxOutputTokens = LIMITS.maxOutputTokens, assembledRequestFootprint = null,
  quotaLimits = aggregateQuotaPolicy({}), previousRecent = []
}) {
  const prior = safeState(state, nowMs);
  const ordinary=assembledRequestFootprint===null?null:assertAssembledFootprint(assembledRequestFootprint,maxOutputTokens);
  if (typeof requestId !== "string" || !ID.test(requestId) ||
      !Number.isSafeInteger(estimatedInputTokens) ||
      estimatedInputTokens < 1 ||
      (ordinary?(estimatedInputTokens!==ordinary.estimatedInputTokens||
        maxOutputTokens!==ordinary.maxOutputTokens):estimatedInputTokens>LIMITS.maxInputTokens) ||
      !Number.isSafeInteger(projectReservedTokens) ||
      projectReservedTokens < 0 ||
      ![LIMITS.maxOutputTokens, 1024].includes(maxOutputTokens)) fail("invalid-argument");
  if (prior.ids.includes(requestId)) fail("already-exists");
  const rate=planRollingRequestRate({nowMs,count:prior.count,recent:prior.recent,previousRecent,
    maxPerMinute:quotaLimits.maxPerMinute,maxPerDay:quotaLimits.maxPerUtcDay});
  const tokens = estimatedInputTokens + maxOutputTokens;
  if(!Number.isSafeInteger(quotaLimits.maxUserTokensPerUtcDay)||quotaLimits.maxUserTokensPerUtcDay<1||
     !Number.isSafeInteger(quotaLimits.maxGlobalTokensPerUtcDay)||quotaLimits.maxGlobalTokensPerUtcDay<1)
    fail("invalid-quota-state");
  if (prior.reservedTokens > quotaLimits.maxUserTokensPerUtcDay - tokens ||
      projectReservedTokens > quotaLimits.maxGlobalTokensPerUtcDay - tokens) {
    failCapacity("reflect-token-limit");
  }
  return Object.freeze({
    day: prior.day,
    count: rate.count,
    reservedTokens: prior.reservedTokens + tokens,
    recent: rate.recent,
    ids: [...prior.ids, requestId],
    projectReservedTokensAfter: projectReservedTokens + tokens,
    reservationTokens: tokens
  });
}

module.exports = {
  CONSENT_VERSION, LIMITS, PolicyError, validateRequest,
  validateAssistantReply, planQuotaReservation, ordinaryCapacityPolicy, assertOrdinaryFootprint, assertAssembledFootprint,
  aggregateQuotaPolicy, planRollingRequestRate, CAPACITY_CODES, failCapacity, capacityCode
};
