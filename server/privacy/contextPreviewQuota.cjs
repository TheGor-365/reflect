"use strict";
const {createAccountRevocationFence}=require("./accountRevocationFence.cjs");

/**
 * AI-01K: server-private, durable per-owner preview rate limiter.
 * Metadata only. Uses Firestore Admin transactions across Railway replicas.
 */
const { PolicyError } = require("../ai/policy.cjs");
const { PROJECT_ID, NAMESPACE } = require("./contextConsent.cjs");

const MAX_PREVIEWS_PER_UTC_HOUR = 20;
const MAX_DIRECTORY_PAGES_PER_UTC_HOUR=120;
const HOUR_MS = 60 * 60 * 1000;
const UID = /^[A-Za-z0-9_-]{1,128}$/;
const fail = code => { throw new PolicyError(code); };
const plain = x => x && typeof x === "object" && !Array.isArray(x) &&
  Object.getPrototypeOf(x) === Object.prototype;

// Shared exact directory-counter validation for admission and read-only preflight.
function validDirectoryQuota(value,uid,hour){
  return plain(value)&&Object.keys(value).sort().join(",")==="count,hour,uid"&&value.uid===uid&&
    Number.isSafeInteger(value.hour)&&value.hour>=0&&value.hour<=hour&&
    Number.isSafeInteger(value.count)&&value.count>=0&&value.count<=MAX_DIRECTORY_PAGES_PER_UTC_HOUR;
}
function createPreviewQuota({ db, projectId, clock = Date.now, accountFenceEnabled = false, purpose = "context-preview" }) {
  if (!db || typeof db.doc !== "function" ||
      typeof db.runTransaction !== "function" ||
      projectId !== PROJECT_ID || typeof clock !== "function" ||
      !["context-preview","session-directory"].includes(purpose) ||
      (purpose==="session-directory"&&accountFenceEnabled!==true)) {
    fail("unsafe-environment");
  }

  // Independent admission for owner directory pages; no AI quota sharing.
  const directory=purpose==="session-directory";
  const limit=directory?MAX_DIRECTORY_PAGES_PER_UTC_HOUR:MAX_PREVIEWS_PER_UTC_HOUR;
  const accountFence=createAccountRevocationFence({db,projectId,locallyEnabled:accountFenceEnabled});
  return Object.freeze({
    async consume(uid) {
      if (typeof uid !== "string" || !UID.test(uid)) fail("unauthenticated");
      const now = clock();
      if (!Number.isSafeInteger(now) || now < 0 || now > 8640000000000000) {
        fail("invalid-server-time");
      }
      const hour = Math.floor(now / HOUR_MS);
      // Exact owner-tree disposition, not a shared/global accounting row.
      const ref = db.doc(directory?
        `_reflectAiPrivate/${NAMESPACE}/attemptOwners/${uid}/directoryControl/quota`:
        `_reflectAiPrivate/${NAMESPACE}/contextPreviewQuotas/${uid}`);
      const old=directory?db.doc(`_reflectAiPrivate/${NAMESPACE}/sessionDirectoryQuotas/${uid}`):null;
      return db.runTransaction(async tx => {
      if(accountFence) await accountFence.requireActive(tx,uid);
        // This candidate was never accepted for deployment. Do not assume
        // old counter absence, silently reset admission, or erase a legacy
        // record. A present/uncertain legacy row requires operator review.
        if(old && (await tx.get(old))?.exists!==false) fail('legacy-directory-quota-present');
        const snap = await tx.get(ref);
        const prev = snap.exists ? snap.data() : null;
        if(directory&&(snap.exists!==true&&snap.exists!==false))fail('invalid-preview-quota');
        if (snap.exists &&
            (!plain(prev) || prev.uid !== uid ||
             !Number.isSafeInteger(prev.hour) || prev.hour < 0 ||
             !Number.isSafeInteger(prev.count) || prev.count < 0 ||
             prev.count > limit || (directory&&!validDirectoryQuota(prev,uid,hour)))) {
          fail("invalid-preview-quota");
        }
        const count = prev?.hour === hour ? prev.count : 0;
        if (count >= limit) fail("resource-exhausted");
        const value = Object.freeze({ uid, hour, count: count + 1 });
        if (snap.exists) tx.update(ref, value);
        else tx.create(ref, value);
        return true;
      });
    }
  });
}

module.exports = {
  MAX_PREVIEWS_PER_UTC_HOUR, MAX_DIRECTORY_PAGES_PER_UTC_HOUR, HOUR_MS, validDirectoryQuota, createPreviewQuota
};
