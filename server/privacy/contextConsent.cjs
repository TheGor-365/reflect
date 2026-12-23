"use strict";
const {createAccountRevocationFence}=require("./accountRevocationFence.cjs");

/**
 * AI-01F / P1: server-side-only, intentionally unconnected context consent.
 *
 * This module has NO HTTP route, browser entrypoint, automatic provider call,
 * grant issuance on import, or historical-content reader. It must only be
 * invoked AFTER verified Firebase Auth + consumable App Check, and a separate
 * server-side account entitlement and source-access policy.
 *
 * An untrusted browser must never be able to create these private records via
 * Firestore SDK; the active _reflectAiPrivate rules deny all client access.
 */
const { PolicyError } = require("../ai/policy.cjs");

const PROJECT_ID = "reflect-ai-staging";
const NAMESPACE = "reflect-8fdc8";
const CONSENT_VERSION = "2026-11-10-01";
const SCHEMA_VERSION = 1;
const TTL_MS = 15 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_GRANTS_PER_DAY = 12; // server-side per-UID counter; no client overrides
const SCOPE = "session-turns";
const ID = /^[A-Za-z0-9_-]{16,80}$/;
const SOURCE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const UID = /^[A-Za-z0-9_-]{1,128}$/;

const fail = code => { throw new PolicyError(code); };
const isPlain = value => value !== null && typeof value === "object" &&
  !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const exactly = (value, keys) => isPlain(value) &&
  Object.keys(value).length === keys.length &&
  keys.every(key => Object.hasOwn(value, key));
const safeTime = time => Number.isSafeInteger(time) && time >= 0 &&
  time <= 8640000000000000;

function assertPrincipal(principal) {
  if (!isPlain(principal) ||
      principal.projectId !== PROJECT_ID ||
      principal.appCheckVerified !== true ||
      typeof principal.uid !== "string" || !UID.test(principal.uid)) {
    fail("unauthenticated");
  }
  return principal.uid;
}

function parseContextConsentCommand(body, principal) {
  const uid = assertPrincipal(principal);
  if (!isPlain(body) || (body.action !== "grant" && body.action !== "revoke") ||
      typeof body.grantId !== "string" || !ID.test(body.grantId)) {
    fail("invalid-argument");
  }
  if (body.action === "revoke") {
    if (!exactly(body, ["action", "grantId"])) fail("invalid-argument");
    return Object.freeze({ uid, action: "revoke", grantId: body.grantId });
  }
  if (!exactly(body, ["action", "grantId", "scope", "sourceId", "consentVersion"]) ||
      body.scope !== SCOPE ||
      body.consentVersion !== CONSENT_VERSION ||
      typeof body.sourceId !== "string" || !SOURCE_ID.test(body.sourceId)) {
    fail("invalid-argument");
  }
  // Only a single explicitly chosen session, not "all history", profile,
  // diary, goals, summaries, a time range, or arbitrary Firestore paths.
  return Object.freeze({
    uid, action: "grant", grantId: body.grantId,
    scope: SCOPE, sourceId: body.sourceId
  });
}

function isActiveContextGrant(record, expected) {
  if (!isPlain(record) || !isPlain(expected) ||
      !safeTime(expected.nowMs) ||
      record.schemaVersion !== SCHEMA_VERSION ||
      record.consentVersion !== CONSENT_VERSION ||
      record.status !== "active" ||
      record.revokedAtMs !== null ||
      record.uid !== expected.uid ||
      record.grantId !== expected.grantId ||
      record.scope !== SCOPE || expected.scope !== SCOPE ||
      record.sourceId !== expected.sourceId ||
      !safeTime(record.grantedAtMs) ||
      !safeTime(record.expiresAtMs) ||
      record.expiresAtMs - record.grantedAtMs !== TTL_MS ||
      expected.nowMs < record.grantedAtMs ||
      expected.nowMs >= record.expiresAtMs) return false;
  return true;
}

function createContextConsentStore({ db, projectId, clock = Date.now, accountFenceEnabled = false }) {
  if (!db || typeof db.doc !== "function" ||
      typeof db.runTransaction !== "function" ||
      projectId !== PROJECT_ID ||
      typeof clock !== "function") fail("unsafe-environment");

  const accountFence=createAccountRevocationFence({db,projectId,locallyEnabled:accountFenceEnabled});

  async function requireActive(tx,uid) {
    if(!accountFence)return;
    try { await accountFence.requireActive(tx,uid); }
    catch(error) { fail(error?.message==="account-revoked"?"permission-denied":"unavailable"); }
  }

  function privateGrantRef(uid, grantId) {
    return db.doc(`_reflectAiPrivate/${NAMESPACE}/contextGrants/${uid}/grants/${grantId}`);
  }

  function privateQuotaRef(uid) {
    return db.doc(`_reflectAiPrivate/${NAMESPACE}/contextConsentQuotas/${uid}`);
  }

  // Historical owner-memory erasure used two durable markers. Either one
  // blocks an explicit external-source history grant, even when a legacy
  // erasure operation left only one marker. Never repair or clear them here.
  // Ordinary same-session context is a distinct policy in sessionMemory.
  async function requireNoLegacyMemoryErasure(tx, uid) {
    let privateFence, publicFence;
    try {
      privateFence = await tx.get(db.doc(
        `_reflectAiPrivate/${NAMESPACE}/memoryErasureFences/${uid}`
      ));
      publicFence = await tx.get(db.doc(
        `artifacts/${NAMESPACE}/users/${uid}/memoryControl/erasure`
      ));
    } catch { fail("unavailable"); }
    if (privateFence?.exists === true || publicFence?.exists === true) {
      fail("permission-denied");
    }
    if (privateFence?.exists !== false || publicFence?.exists !== false) {
      fail("unavailable");
    }
  }

  // The secure session deletion transaction writes this permanent marker
  // atomically with source removal. A stale grant must not regain access if
  // the same session ID is accidentally restored by a privileged writer.
  async function sourceRevoked(tx, uid, sourceId) {
    const marker = await tx.get(db.doc(
      `_reflectAiPrivate/${NAMESPACE}/attemptOwners/${uid}/sessions/${sourceId}`
    ));
    // Match AI recovery and goal acceptance: only absence or an explicit
    // false permits source access. Malformed historical guards fail closed.
    return marker.exists !== false && marker.data()?.provenanceRevoked !== false;
  }

  async function execute(body, principal) {
    const cmd = parseContextConsentCommand(body, principal);
    const nowMs = clock();
    if (!safeTime(nowMs) || nowMs > 8640000000000000 - TTL_MS) {
      fail("invalid-server-time");
    }

    const recordRef = privateGrantRef(cmd.uid, cmd.grantId);
    // Immutable grantId makes old grant requests unable to reactivate an
    // individually revoked record; keep the tombstone, do not delete it.
    return db.runTransaction(async tx => {
      await requireActive(tx,cmd.uid);
      // Revoking an existing grant remains available after memory erasure.
      if (cmd.action === "grant") await requireNoLegacyMemoryErasure(tx, cmd.uid);
      const currentSnapshot = await tx.get(recordRef);
      const existing = currentSnapshot.exists ? currentSnapshot.data() : null;

      if (cmd.action === "revoke") {
        if (!existing) return Object.freeze({ status: "revoked" });
        if (!isPlain(existing) || existing.uid !== cmd.uid ||
            existing.grantId !== cmd.grantId) fail("invalid-consent-state");
        if (existing.status !== "revoked") {
          tx.update(recordRef, { status: "revoked", revokedAtMs: nowMs });
        }
        return Object.freeze({ status: "revoked" });
      }

      if (existing) {
        if (isActiveContextGrant(existing, {
          uid: cmd.uid, grantId: cmd.grantId, sourceId: cmd.sourceId,
          scope: cmd.scope, nowMs
        })) {
          if (await sourceRevoked(tx, cmd.uid, cmd.sourceId)) fail("permission-denied");
          return Object.freeze({ status: "active", expiresAtMs: existing.expiresAtMs });
        }
        // Never replay an expired, revoked, malformed or collided grant ID.
        fail("already-exists");
      }

      // Session ownership must be checked with an Admin Firestore server read.
      // No collection query and no transcript extraction occurs here.
      const sessionRef = db.doc(
        `artifacts/${NAMESPACE}/users/${cmd.uid}/sessions/${cmd.sourceId}`
      );
      const sessionSnapshot = await tx.get(sessionRef);
      if (!sessionSnapshot.exists) fail("not-found");
      if (await sourceRevoked(tx, cmd.uid, cmd.sourceId)) fail("permission-denied");

      // A single server-private quota document is read and written inside
      // the SAME Firestore transaction as the grant. Concurrent requests
      // cannot both consume the final slot, even across Railway replicas.
      // The counter resets on a UTC day boundary; revoke does not refund it.
      const dayKey = Math.floor(nowMs / DAY_MS);
      const quotaRef = privateQuotaRef(cmd.uid);
      const quotaSnapshot = await tx.get(quotaRef);
      const quota = quotaSnapshot.exists ? quotaSnapshot.data() : null;
      if (quotaSnapshot.exists &&
          (!isPlain(quota) || quota.uid !== cmd.uid ||
            !Number.isSafeInteger(quota.dayKey) || quota.dayKey < 0 ||
            !Number.isSafeInteger(quota.issuedCount) ||
            quota.issuedCount < 0 || quota.issuedCount > MAX_GRANTS_PER_DAY)) {
        fail("invalid-consent-state");
      }
      const todayCount = quota?.dayKey === dayKey ? quota.issuedCount : 0;
      if (todayCount >= MAX_GRANTS_PER_DAY) fail("resource-exhausted");

      const nextQuota = Object.freeze({
        uid: cmd.uid, dayKey, issuedCount: todayCount + 1
      });
      if (quotaSnapshot.exists) tx.update(quotaRef, nextQuota);
      else tx.create(quotaRef, nextQuota);

      const record = Object.freeze({
        schemaVersion: SCHEMA_VERSION,
        consentVersion: CONSENT_VERSION,
        uid: cmd.uid,
        grantId: cmd.grantId,
        scope: cmd.scope,
        sourceId: cmd.sourceId,
        status: "active",
        grantedAtMs: nowMs,
        expiresAtMs: nowMs + TTL_MS,
        revokedAtMs: null
      });
      tx.create(recordRef, record);
      // No session content, personal data, UID or paths in the response.
      return Object.freeze({ status: "active", expiresAtMs: record.expiresAtMs });
    });
  }

  // The caller may use this read in its own protected write transaction.
  // No nested transactions and no grant authorization from cached data.
  async function checkInTransaction(tx,{uid,grantId,sourceId,scope}) {
    if (typeof uid !== "string" || !UID.test(uid) ||
        typeof grantId !== "string" || !ID.test(grantId) ||
        typeof sourceId !== "string" || !SOURCE_ID.test(sourceId) ||
        scope !== SCOPE || !safeTime(clock()) || typeof tx?.get !== "function") return false;
    try {
      await requireActive(tx,uid);
      await requireNoLegacyMemoryErasure(tx, uid);
      const doc=await tx.get(privateGrantRef(uid,grantId));
      if (!doc.exists || !isActiveContextGrant(doc.data(),{
        uid,grantId,sourceId,scope,nowMs:clock()
      })) return false;
      if (await sourceRevoked(tx,uid,sourceId)) return false;
      return isActiveContextGrant(doc.data(),{uid,grantId,sourceId,scope,nowMs:clock()});
    }catch{return false;}
  }
  async function check(target) {
    try{return await db.runTransaction(tx=>checkInTransaction(tx,target));}
    catch{return false;}
  }
  async function list(principal) {
    const uid = assertPrincipal(principal);
    const nowMs = clock();
    if (!safeTime(nowMs)) fail("invalid-server-time");
    // A private owner-scoped collection, never a collectionGroup query.
    // A bounded snapshot never includes raw session content or private UID.
    const query = () => db.collection("_reflectAiPrivate").doc(NAMESPACE)
      .collection("contextGrants").doc(uid).collection("grants")
      .where("status", "==", "active").limit(100);
    return db.runTransaction(async tx => {
      await requireActive(tx,uid);
      await requireNoLegacyMemoryErasure(tx, uid);
      const snap = await tx.get(query());
      // Prefer an explicit failure over an incomplete consent ledger.
      if (snap.size >= 100) fail("resource-exhausted");
      const grants = [];
      const revocations = new Map();
      for (const item of snap.docs) {
        const d = item.data();
        if (typeof d?.sourceId !== "string" || !SOURCE_ID.test(d.sourceId) ||
            !isActiveContextGrant(d, {
              uid, grantId: item.id, sourceId: d.sourceId, scope: SCOPE, nowMs
            })) continue;
        // Deduplicate bounded private marker reads for repeated source IDs.
        if (!revocations.has(d.sourceId)) {
          revocations.set(d.sourceId, await sourceRevoked(tx, uid, d.sourceId));
        }
        if (!revocations.get(d.sourceId) && isActiveContextGrant(d, {
          uid, grantId: item.id, sourceId: d.sourceId, scope: SCOPE, nowMs: clock()
        })) grants.push(Object.freeze({
          grantId: item.id, sourceId: d.sourceId,
          scope: SCOPE, expiresAtMs: d.expiresAtMs
        }));
      }
      return Object.freeze({ grants });
    });
  }
  return Object.freeze({ execute, check, checkInTransaction, list });
}

module.exports = {
  PROJECT_ID, NAMESPACE, CONSENT_VERSION, SCHEMA_VERSION, TTL_MS, MAX_GRANTS_PER_DAY, SCOPE,
  parseContextConsentCommand, isActiveContextGrant, createContextConsentStore
};
