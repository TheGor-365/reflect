"use strict";

// Isolated whole-owner derived-memory erasure candidate, NOT a live
// deletion endpoint or authorization system. Only the existing trusted
// owner erasure marker permits direct memory document deletion.
// No source documents, private accounting, recursive deletion or marker
// mutations; unknown descendants and source-specific rebuild remain open.
const PROJECT = "demo-reflect-r139";
const ROOT = "artifacts/reflect-8fdc8/users";
const COLLECTIONS = Object.freeze(["memoryProjections","memoryEvents","memoryTopics"]);
const MAX_PAGE = 50;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const plain = v => v !== null && typeof v === "object" &&
  Object.getPrototypeOf(v) === Object.prototype;
const exact = (v,keys) => plain(v) && Object.keys(v).length === keys.length &&
  keys.every(k => Object.hasOwn(v,k));

function createMemoryErasureWorker({ db, locallyEnabled = false, env = process.env } = {}) {
  if (typeof locallyEnabled !== "boolean") throw Error("unsafe-memory-erasure");
  if (!locallyEnabled) return null;
  function requireDemo() {
    if (db?.projectId !== PROJECT || typeof db.doc !== "function" ||
        typeof db.collection !== "function" || typeof db.runTransaction !== "function" ||
        env.GCLOUD_PROJECT !== PROJECT || env.REFLECT_R139_EMULATOR !== "1" ||
        env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:19381" ||
        env.GOOGLE_APPLICATION_CREDENTIALS || env.REFLECT_FIREBASE_SERVICE_ACCOUNT_JSON ||
        env.REFLECT_XAI_KEY) throw Error("unsafe-memory-erasure");
  }
  requireDemo();

  async function runPage(input) {
    requireDemo();
    if (!exact(input,["ownerId","scope","confirmed","batchSize"]) ||
        typeof input.ownerId !== "string" || !ID.test(input.ownerId) ||
        input.scope !== "owner-derived-memory" || input.confirmed !== true ||
        !Number.isSafeInteger(input.batchSize) || input.batchSize < 1 ||
        input.batchSize > MAX_PAGE) throw Error("invalid-memory-erasure-scope");
    const { ownerId, batchSize } = input;
    const root = ROOT + "/" + ownerId;
    return db.runTransaction(async tx => {
      requireDemo();
      const marker = await tx.get(db.doc(root + "/memoryControl/erasure"));
      const state = marker?.exists === true ? marker.data() : null;
      if (!exact(state,["schemaVersion","ownerId","state","createdAtMs"]) ||
          state.schemaVersion !== 1 || state.ownerId !== ownerId ||
          state.state !== "erasure-fenced" || !Number.isSafeInteger(state.createdAtMs) ||
          state.createdAtMs < 0) throw Error("memory-erasure-fence-required");
      // Read bounded pages in one transaction before any delete. Repeated
      // calls always start at the first remaining row; no volatile cursor.
      const targets = [];
      const deletedByCollection = Object.fromEntries(COLLECTIONS.map(c => [c,0]));
      for (const collection of COLLECTIONS) {
        const remaining = batchSize - targets.length;
        if (remaining === 0) break;
        const prefix = root + "/" + collection;
        const page = await tx.get(db.collection(prefix).orderBy("__name__").limit(remaining));
        if (!Array.isArray(page?.docs) || page.docs.length > remaining ||
            page.size !== page.docs.length) throw Error("invalid-memory-erasure-page");
        for (const snap of page.docs) {
          if (snap.exists !== true || typeof snap.id !== "string" ||
              !snap.id || snap.id.includes("/") || snap.ref?.path !== prefix + "/" + snap.id ||
              targets.some(ref => ref.path === snap.ref.path)) {
            throw Error("invalid-memory-erasure-document");
          }
          targets.push(snap.ref);
          deletedByCollection[collection]++;
        }
      }
      requireDemo();
      for (const ref of targets) tx.delete(ref);
      // An empty, read-only transaction is evidence of direct collection
      // emptiness at that snapshot only, not complete/account-wide erasure.
      return Object.freeze({
        status: targets.length ? "page-deleted" : "direct-memory-empty",
        deleted: targets.length,
        deletedByCollection: Object.freeze(deletedByCollection)
      });
    });
  }
  return Object.freeze({runPage});
}
module.exports = { createMemoryErasureWorker, MAX_PAGE };
