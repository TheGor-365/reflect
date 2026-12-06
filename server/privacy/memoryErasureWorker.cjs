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
// Match the existing full replay audit ceiling. Never perform partial compaction.
const MAX_TOPIC_EVENTS = 250;
// At most 20 existing adapter calls (10s each), below the 5min job lease.
const MAX_DESCENDANT_INSPECTION_REQUESTS = 20;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const plain = v => v !== null && typeof v === "object" &&
  Object.getPrototypeOf(v) === Object.prototype;
const exact = (v,keys) => plain(v) && Object.keys(v).length === keys.length &&
  keys.every(k => Object.hasOwn(v,k));

function createMemoryErasureWorker({ db, locallyEnabled = false, env = process.env, requireLease = null } = {}) {
  if (typeof locallyEnabled !== "boolean" || (requireLease!==null && typeof requireLease!=="function")) throw Error("unsafe-memory-erasure");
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

  // All pages are read in ONE transaction. Independent invocations or
  // mutable cursors cannot be concatenated into an erasure attestation.
  async function readBoundedPages(tx, query, cap, errorCode) {
    const rows = [], seen = new Set();
    let cursor = null;
    for (;;) {
      const count = Math.min(MAX_PAGE, cap + 1 - rows.length);
      let next = query.orderBy("__name__");
      if (cursor !== null) next = next.startAfter(cursor);
      const page = await tx.get(next.limit(count));
      if (!Array.isArray(page?.docs) || page.size !== page.docs.length ||
          page.size > count) throw Error(errorCode);
      for (const row of page.docs) {
        if (typeof row.id !== "string" || !row.id || seen.has(row.id)) throw Error(errorCode);
        seen.add(row.id);
        rows.push(row);
      }
      if (rows.length > cap) throw Error(errorCode);
      if (page.size < count) return {docs:rows,size:rows.length};
      cursor = page.docs[page.docs.length-1].id;
    }
  }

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
  // Bounded one-topic repair in the demo only. The sequence is a derived
  // index, not new evidence: keep event IDs, payloads and order, compact
  // indices only after validating the original complete ledger and all
  // surviving sources. This is not an approved hosted migration policy.
  async function eraseDeletedSessionTopic(input) {
    requireDemo();
    if (!exact(input,["ownerId","sessionId","topicId","scope","confirmed"]) ||
        ![input.ownerId,input.sessionId,input.topicId].every(v => typeof v === "string" && ID.test(v)) ||
        input.scope !== "deleted-session-derived-memory" || input.confirmed !== true) {
      throw Error("invalid-memory-source-erasure-scope");
    }
    const {ownerId,sessionId,topicId} = input;
    const root = ROOT + "/" + ownerId;
    const markerRef = sid => db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+ownerId+"/sessions/"+sid);
    const sourceRef = sid => db.doc(root+"/sessions/"+sid);
    const {projectTopicMemory} = await import("../../src/features/Memory/topicMemoryProjection.js");
    const {auditTopicMemorySnapshot,MAX_AUDIT_SESSIONS} = await import("../../src/features/Memory/topicMemoryAudit.r102c.js");
    return db.runTransaction(async tx => {
      requireDemo();
      const checkLease=requireLease===null?()=>{}:await requireLease(tx,ownerId,sessionId);
      const [wholeOwner,marker,source,head,cache] = await Promise.all([
        tx.get(db.doc(root+"/memoryControl/erasure")),tx.get(markerRef(sessionId)),
        tx.get(sourceRef(sessionId)),tx.get(db.doc(root+"/memoryTopics/"+topicId)),
        tx.get(db.doc(root+"/memoryProjections/"+topicId))
      ]);
      if (wholeOwner.exists !== false) throw Error("owner-memory-erasure-fenced");
      if (marker.exists !== true || marker.data()?.provenanceRevoked !== true ||
          source.exists !== false) throw Error("deleted-source-fence-required");
      const prefix = root+"/memoryEvents";
      const page = await readBoundedPages(tx,
        db.collection(prefix).where("topicId","==",topicId),
        MAX_TOPIC_EVENTS,"memory-source-erasure-topic-limit");
      if (!head.exists) {
        if (page.size || cache.exists) throw Error("memory-source-erasure-incomplete-topic");
        return {status:"topic-absent",deleted:0,retained:0};
      }
      const topic = head.data();
      if (topic?.ownerId !== ownerId || topic.topicId !== topicId ||
          !Number.isSafeInteger(topic.lastSequence) || topic.lastSequence < 1 ||
          topic.lastSequence !== page.size || !ID.test(topic.lastEventId || "")) {
        throw Error("memory-source-erasure-incomplete-topic");
      }
      const rows = page.docs.map(snap => {
        const event = snap.data();
        if (snap.exists !== true || !ID.test(snap.id) || snap.ref.path !== prefix+"/"+snap.id ||
            event?.eventId !== snap.id || event.ownerId !== ownerId || event.topicId !== topicId ||
            typeof event.sessionId !== "string" || !ID.test(event.sessionId) ||
            event.source?.collection !== "sessions" || event.source.documentId !== event.sessionId) {
          throw Error("invalid-memory-source-erasure-event");
        }
        return {ref:snap.ref,event};
      }).sort((a,b) => a.event.sequence-b.event.sequence);
      const original = projectTopicMemory({ownerId,topicId,events:rows.map(x=>x.event)});
      if (original.lastProcessedSequence !== topic.lastSequence ||
          original.lastEventId !== topic.lastEventId || original.topicScope !== topic.scopeMode) {
        throw Error("memory-source-erasure-head-mismatch");
      }
      const removed = rows.filter(x=>x.event.sessionId===sessionId);
      const retained = rows.filter(x=>x.event.sessionId!==sessionId);
      const events = retained.map((x,i)=>({...x.event,sequence:i+1}));
      const survivorIds = [...new Set(events.map(x=>x.sessionId))];
      if (survivorIds.length > MAX_AUDIT_SESSIONS) throw Error("memory-source-erasure-source-limit");
      const sessionsById = Object.create(null);
      for (const sid of survivorIds) {
        const [saved,fence] = await Promise.all([tx.get(sourceRef(sid)),tx.get(markerRef(sid))]);
        if (saved.exists !== true || (fence.exists && fence.data()?.provenanceRevoked === true)) {
          throw Error("memory-source-erasure-survivor-unavailable");
        }
        sessionsById[sid] = saved.data();
      }
      const newHead = events.length ? {...topic,lastSequence:events.length,lastEventId:events.at(-1).eventId} : null;
      if (events.length) {
        const report = auditTopicMemorySnapshot({ownerId,topicId,topic:newHead,events,
          sessionsById,checkpoint:removed.length || !cache.exists ? null : cache.data()});
        if (!removed.length && report.status === "checkpoint-diverged") {
          throw Error("memory-source-erasure-cache-diverged");
        }
      }
      if (!removed.length) return {status:"source-not-in-topic",deleted:0,retained:retained.length};
      // All reads and source/correction validation have completed. Invalidate
      // the old cache, never copy removed payloads into a new projection.
      requireDemo();
      checkLease();
      for (const row of removed) tx.delete(row.ref);
      if (cache.exists) tx.delete(cache.ref);
      if (!events.length) tx.delete(head.ref);
      else {
        retained.forEach((row,i) => {
          if (row.event.sequence !== events[i].sequence) tx.update(row.ref,{sequence:events[i].sequence});
        });
        tx.update(head.ref,{lastSequence:newHead.lastSequence,lastEventId:newHead.lastEventId});
      }
      return {status:"topic-source-erased",deleted:removed.length,retained:retained.length};
    });
  }
  // Discover direct event references from the owner ledger, never from a
  // caller-supplied topic list. This is a bounded snapshot, not a global
  // deletion receipt. Cache-only or nested references require other review.
  async function discoverDeletedSessionTopicsBounded(input, cap) {
    requireDemo();
    if (!exact(input,["ownerId","sessionId","scope","confirmed"]) ||
        ![input.ownerId,input.sessionId].every(v=>typeof v==="string" && ID.test(v)) ||
        input.scope !== "deleted-session-derived-memory" || input.confirmed !== true) {
      throw Error("invalid-memory-source-discovery-scope");
    }
    const {ownerId,sessionId}=input;
    const root=ROOT+"/"+ownerId;
    return db.runTransaction(async tx=>{
      requireDemo();
      const checkLease=requireLease===null?()=>{}:await requireLease(tx,ownerId,sessionId);
      const [wholeOwner,marker,source]=await Promise.all([
        tx.get(db.doc(root+"/memoryControl/erasure")),
        tx.get(db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+ownerId+"/sessions/"+sessionId)),
        tx.get(db.doc(root+"/sessions/"+sessionId))
      ]);
      if (wholeOwner.exists !== false) throw Error("owner-memory-erasure-fenced");
      if (marker.exists !== true || marker.data()?.provenanceRevoked !== true ||
          source.exists !== false) throw Error("deleted-source-fence-required");
      const prefix=root+"/memoryEvents";
      const events=db.collection(prefix);
      // Two independent indexes catch a mismatched session/source pointer
      // instead of incorrectly treating malformed rows as absent.
      const [bySession,bySource]=await Promise.all([
        readBoundedPages(tx,events.where("sessionId","==",sessionId),cap,"memory-source-discovery-limit"),
        readBoundedPages(tx,events.where("source.documentId","==",sessionId),cap,"memory-source-discovery-limit")
      ]);
      const collect=page=>{
        if (!Array.isArray(page?.docs) || page.size !== page.docs.length ||
            page.size > cap) throw Error("memory-source-discovery-limit");
        const ids=new Map();
        for (const snap of page.docs) {
          const e=snap.data();
          if (snap.exists !== true || typeof snap.id !== "string" || !ID.test(snap.id) ||
              snap.ref.path !== prefix+"/"+snap.id || ids.has(snap.id) ||
              e?.schemaVersion !== 1 || e.eventId !== snap.id || e.ownerId !== ownerId ||
              e.sessionId !== sessionId || e.source?.collection !== "sessions" ||
              e.source.documentId !== sessionId || typeof e.topicId !== "string" || !ID.test(e.topicId)) {
            throw Error("invalid-memory-source-discovery-event");
          }
          ids.set(snap.id,e.topicId);
        }
        return ids;
      };
      const first=collect(bySession), second=collect(bySource);
      if(first.size!==second.size || [...first].some(([id,topic])=>second.get(id)!==topic)) {
        throw Error("memory-source-discovery-index-mismatch");
      }
      requireDemo();
      checkLease();
      return Object.freeze({status:first.size?"direct-event-topics-found":"no-direct-event-references",
        eventCount:first.size,topicIds:Object.freeze([...new Set(first.values())].sort())});
    });
  }
  // Remove only explicitly source-linked direct rebuildable caches, even
  // when the corresponding event no longer exists. No ledger/head writes,
  // arbitrary recursive erasure or claim about unknown cache schemas.
  async function invalidateDeletedSessionCaches(input) {
    requireDemo();
    if (!exact(input,["ownerId","sessionId","scope","confirmed"]) ||
        ![input.ownerId,input.sessionId].every(v=>typeof v==="string" && ID.test(v)) ||
        input.scope !== "deleted-session-derived-memory" || input.confirmed !== true) {
      throw Error("invalid-memory-cache-erasure-scope");
    }
    const {ownerId,sessionId}=input;
    const root=ROOT+"/"+ownerId;
    const {projectTopicMemory}=await import("../../src/features/Memory/topicMemoryProjection.js");
    return db.runTransaction(async tx=>{
      requireDemo();
      const checkLease=requireLease===null?()=>{}:await requireLease(tx,ownerId,sessionId);
      const [wholeOwner,marker,source]=await Promise.all([
        tx.get(db.doc(root+"/memoryControl/erasure")),
        tx.get(db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+ownerId+"/sessions/"+sessionId)),
        tx.get(db.doc(root+"/sessions/"+sessionId))
      ]);
      if (wholeOwner.exists !== false) throw Error("owner-memory-erasure-fenced");
      if (marker.exists !== true || marker.data()?.provenanceRevoked !== true ||
          source.exists !== false) throw Error("deleted-source-fence-required");
      const prefix=root+"/memoryProjections";
      const page=await readBoundedPages(tx,db.collection(prefix),MAX_TOPIC_EVENTS,"memory-cache-erasure-limit");
      const targets=[];
      // Known v1 source pointers, including the normalized JSON fingerprint.
      // Unknown/malformed schemas block the entire transaction, not just a row.
      const matches=e=>{
        if (!plain(e) || typeof e.sessionId!=="string" || !ID.test(e.sessionId) ||
            !plain(e.source) || e.source.collection!=="sessions" ||
            e.source.documentId!==e.sessionId || typeof e.eventId!=="string" ||
            !ID.test(e.eventId)) throw Error("invalid-memory-cache-source");
        return e.sessionId===sessionId;
      };
      for(const snap of page.docs){
        const c=snap.data(), topicId=snap.id;
        if (snap.exists!==true || !ID.test(topicId) || snap.ref.path!==prefix+"/"+topicId ||
            !plain(c) || c.checkpointVersion!==1 || c.ownerId!==ownerId || c.topicId!==topicId ||
            c.clientComputed!==true || c.providerUseAllowed!==false ||
            !Number.isSafeInteger(c.asOfSequence) || c.asOfSequence<1 ||
            c.projection?.lastProcessedSequence!==c.asOfSequence ||
            c.projection?.lastEventId!==c.asOfEventId) throw Error("invalid-memory-cache-erasure-document");
        // Reuse the existing structural projector validation. Do not trust
        // client-computed caches as evidence or copy any payload to results.
        const p=projectTopicMemory({ownerId,topicId,previous:c.projection,events:[]});
        const entries=[...Object.values(p.hypothesisReviews),...Object.values(p.recommendations),...p.recentReturns];
        const hits=entries.map(matches);
        let fingerprint;
        try {fingerprint=JSON.parse(p.lastEventFingerprint);}
        catch {throw Error("invalid-memory-cache-fingerprint");}
        if (!plain(fingerprint) || !plain(fingerprint.evidence) ||
            fingerprint.evidence.ownerId!==ownerId || fingerprint.evidence.topicId!==topicId ||
            fingerprint.evidence.eventId!==p.lastEventId ||
            fingerprint.evidence.sequence!==p.lastProcessedSequence ||
            fingerprint.topicScope!==p.topicScope) throw Error("invalid-memory-cache-fingerprint");
        const fingerprintHit=matches(fingerprint.evidence);
        if (hits.some(Boolean) || fingerprintHit) targets.push(snap.ref);
      }
      requireDemo();
      checkLease();
      for(const ref of targets) tx.delete(ref);
      return Object.freeze({status:targets.length?"source-linked-caches-invalidated":"no-known-direct-cache-references",
        scanned:page.size,invalidated:targets.length});
    });
  }

  // Observe unknown descendants in the three known derived-memory roots,
  // including subcollections below missing documents. This is deliberately
  // NOT a source-wide absence proof or recursive deletion authorization.
  async function inspectDeletedSessionMemoryDescendants(input) {
    requireDemo();
    if(!exact(input,["ownerId","sessionId","scope","confirmed"])||
       ![input.ownerId,input.sessionId].every(v=>typeof v==="string"&&ID.test(v))||
       input.scope!=="deleted-session-derived-memory"||input.confirmed!==true)
      throw Error("invalid-memory-descendant-inspection-scope");
    const {ownerId,sessionId}=input,root=ROOT+"/"+ownerId;
    const checkFence=()=>db.runTransaction(async tx=>{
      requireDemo();
      const checkLease=requireLease===null?()=>{}:await requireLease(tx,ownerId,sessionId);
      const [wholeOwner,marker,source]=await Promise.all([
        tx.get(db.doc(root+"/memoryControl/erasure")),
        tx.get(db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+ownerId+"/sessions/"+sessionId)),
        tx.get(db.doc(root+"/sessions/"+sessionId))
      ]);
      if(wholeOwner.exists!==false)throw Error("owner-memory-erasure-fenced");
      if(marker.exists!==true||marker.data()?.provenanceRevoked!==true||source.exists!==false)
        throw Error("deleted-source-fence-required");
      checkLease();
    });
    await checkFence();
    const adapter=require("./ownerTreePageAdapter.cjs").createOwnerTreePageAdapter({locallyEnabled:true,env});
    let requests=0;
    let observation="no-descendants-observed";
    scan:for(const collection of COLLECTIONS){
      let pageToken=null;
      const seenIds=new Set(),seenTokens=new Set();
      do{
        if(requests>=MAX_DESCENDANT_INSPECTION_REQUESTS){observation="inspection-limit";break scan;}
        requests++;
        const page=await adapter.readDocuments({uid:ownerId,root:"owner",relativePath:[collection],pageToken});
        for(const id of page.documentIds){
          if(seenIds.has(id))throw Error("invalid-memory-descendant-inspection-page");
          seenIds.add(id);
          if(requests>=MAX_DESCENDANT_INSPECTION_REQUESTS){observation="inspection-limit";break scan;}
          requests++;
          const children=await adapter.readCollections({uid:ownerId,root:"owner",relativePath:[collection,id]});
          // The existing disposition policy has no approved nested memory
          // schema. Even a collection continuation is sufficient to block.
          if(children.collectionIds.length||children.nextPageToken!==null){
            observation="unknown-descendants-observed";break scan;
          }
        }
        pageToken=page.nextPageToken;
        if(pageToken!==null){
          if(seenTokens.has(pageToken))throw Error("invalid-memory-descendant-inspection-page");
          seenTokens.add(pageToken);
        }
      }while(pageToken!==null);
    }
    // Separate metadata reads are not a transactional tree snapshot.
    // Recheck the trusted scope and lease before returning the observation.
    await checkFence();
    return Object.freeze({status:observation,requests});
  }

  // Keep the accepted strict 50-row API intact. The explicit expanded
  // operation is still bounded by the full-audit ceiling, not a global receipt.
  const discoverDeletedSessionTopics = input => discoverDeletedSessionTopicsBounded(input,MAX_PAGE);
  const discoverDeletedSessionTopicsPaged = input => discoverDeletedSessionTopicsBounded(input,MAX_TOPIC_EVENTS);
  return Object.freeze({runPage,eraseDeletedSessionTopic,discoverDeletedSessionTopics,discoverDeletedSessionTopicsPaged,invalidateDeletedSessionCaches,inspectDeletedSessionMemoryDescendants});
}
module.exports = { createMemoryErasureWorker, MAX_PAGE, MAX_TOPIC_EVENTS };
