"use strict";
const {createAccountRevocationFence}=require("../privacy/accountRevocationFence.cjs");

/**
 * M3 server-only, unconnected and OFF by default.
 * Only one explicitly selected authenticated owner's session, not a profile,
 * diary, another session or a collection query.
 *
 * Two separate gates:
 *   preview -> inspect EXACT clipped prior turns + stable digest (NO provider)
 *   authorize -> only after owner confirms digest, the user turn is durably
 *                written, and private grant is revalidated just before egress
 *
 * This adapter NEVER calls a model or returns session text to a public route.
 * Wiring the signed preview/approval UI and provider transport requires its
 * own reviewed, default-OFF release gate.
 */
const { createHash, timingSafeEqual } = require("node:crypto");
const { readGoalInstructor, VERSION: INSTRUCTOR_VERSION } = require("./goalInstructor.cjs");
const { PolicyError, ordinaryCapacityPolicy } = require("./policy.cjs");
const { PROJECT_ID, NAMESPACE, SCOPE } = require("../privacy/contextConsent.cjs");
const { clipUtf8 } = require("../privacy/sessionContextPreview.cjs");
const { contextWindow, ordinaryContextWindow, ORDINARY_SELECTION_POLICY, normalizeOrdinaryCoverage } = require("./contextLevels.cjs");

const MAX_PRIOR_TURNS = 4;
const MAX_TURN_BYTES = 300;
const MAX_TOTAL_BYTES = 1200;
const MAX_SOURCE_TURNS = 1000;
const VALID_ID = /^[A-Za-z0-9_-]{1,128}$/;
const REQUEST_ID = /^[A-Za-z0-9_-]{12,80}$/;
const GRANT_ID = /^[A-Za-z0-9_-]{16,80}$/;
const SHA256_HEX = /^[a-f0-9]{64}$/;
const BAD_CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const fail = code => { throw new PolicyError(code); };
const plain = x => x !== null && typeof x === "object" &&
  !Array.isArray(x) && Object.getPrototypeOf(x) === Object.prototype;

function safeSourcePrincipal(principal, grantId, sourceId, requestId, message, currentSessionContext = false) {
  if (!plain(principal) || principal.projectId !== PROJECT_ID ||
      principal.appCheckVerified !== true ||
      typeof principal.uid !== "string" || !VALID_ID.test(principal.uid) ||
      (currentSessionContext ? grantId !== undefined :
        typeof grantId !== "string" || !GRANT_ID.test(grantId)) ||
      typeof sourceId !== "string" || !VALID_ID.test(sourceId) ||
      typeof requestId !== "string" || !REQUEST_ID.test(requestId) ||
      typeof message !== "string" || !message.trim() ||
      Buffer.byteLength(message, "utf8") > 2000) {
    fail("permission-denied");
  }
  return Object.freeze({ uid: principal.uid, grantId, sourceId, scope: SCOPE });
}

/**
 * Only actual persisted user/assistant turns with immutable source ids.
 * If the new user turn already exists it MUST be the final source turn and
 * match the explicit message. For pre-send preview it may be absent.
 */
function boundedPreviousTurns(history, { requestId, message, requireCommitted = false, contextLevel }) {
  const window = contextWindow(contextLevel);
  if (!Array.isArray(history) || history.length > MAX_SOURCE_TURNS) {
    fail("invalid-session-history");
  }
  const currentId = "user-" + requestId;
  const matches = history.map((t, i) => t?.id === currentId ? i : -1)
    .filter(i => i >= 0);
  if (matches.length > 1) fail("invalid-session-history");
  const committed = matches.length === 1;
  if (requireCommitted && !committed) fail("permission-denied");
  if (committed) {
    const current = history[matches[0]];
    if (matches[0] !== history.length - 1 ||
        current?.role !== "user" ||
        current?.content !== message) fail("permission-denied");
  }
  const previous = committed ? history.slice(0, -1) : history;
  const selected = previous.slice(-window.maxTurns);
  const output = [];
  const ids = new Set();
  let remaining = window.maxBytes;
  for (let i = selected.length - 1; i >= 0; i--) {
    const turn = selected[i];
    if (!plain(turn) || !VALID_ID.test(turn.id || "") ||
        ids.has(turn.id) || !["user", "assistant"].includes(turn.role) ||
        typeof turn.content !== "string" ||
        !turn.content.trim() || BAD_CONTROLS.test(turn.content)) {
      fail("invalid-session-history");
    }
    ids.add(turn.id);
    const clipped = clipUtf8(turn.content.trim(), Math.min(remaining, MAX_TURN_BYTES));
    if (!clipped.text.trim()) fail("invalid-session-history");
    remaining -= clipped.bytes;
    // Content is untrusted *data*, never system or developer instructions.
    output.push(Object.freeze({
      sourceTurnId: turn.id, role: turn.role, content: clipped.text,
      untrustedSource: true, truncated: clipped.truncated
    }));
    if (remaining === 0) break;
  }
  output.reverse();
  return Object.freeze({
    turns: Object.freeze(output),
    totalBytes: window.maxBytes - remaining,
    truncated: previous.length > selected.length ||
      output.some(x => x.truncated) || output.length < selected.length
  });
}

// Ordinary selection has a separate version from legacy exact previews.
function ordinaryPreviousTurns(history, {requestId,message,contextLevel,byteLimit,sourceTurnId}) {
  const window=ordinaryContextWindow(contextLevel);
  const limitBytes=byteLimit===undefined?window.maxBytes:byteLimit;
  if(!Number.isSafeInteger(limitBytes)||limitBytes<1||limitBytes>window.maxBytes)
    fail("invalid-argument");
  if(!Array.isArray(history)||history.length>MAX_SOURCE_TURNS||
     typeof requestId!=="string"||!REQUEST_ID.test(requestId)||
     typeof message!=="string"||!message.trim()) fail("invalid-session-history");
  const currentId=sourceTurnId??"user-"+requestId, current=history.at(-1);
  if(typeof currentId!=="string"||!/^user-[A-Za-z0-9_-]{12,80}$/.test(currentId))fail("permission-denied");
  if(current?.id!==currentId||current.role!=="user"||current.content!==message||
     history.filter(t=>t?.id===currentId).length!==1)fail("permission-denied");
  const previous=history.slice(0,-1);
  const candidates=previous.slice(-window.maxTurns);
  const seen=new Set();
  for(const turn of candidates){
    if(!plain(turn)||!VALID_ID.test(turn.id||"")||seen.has(turn.id)||
       !["user","assistant"].includes(turn.role)||typeof turn.content!=="string"||
       !turn.content.trim()||BAD_CONTROLS.test(turn.content))fail("invalid-session-history");
    seen.add(turn.id);
  }
  let remaining=limitBytes;
  const selected=new Map();
  const add=(index,allowClip)=>{
    if(index<0||remaining===0||selected.has(index))return;
    const turn=candidates[index],content=turn.content.trim();
    const limit=remaining;
    if(!allowClip&&Buffer.byteLength(content,"utf8")>limit)return;
    const clipped=clipUtf8(content,limit);
    // A byte remainder smaller than a Unicode code point is unused, not an error.
    if(!clipped.text.trim())return;
    remaining-=clipped.bytes;
    selected.set(index,Object.freeze({sourceTurnId:turn.id,role:turn.role,
      content:clipped.text,untrustedSource:true,truncated:clipped.truncated}));
  };
  // Reserve the newest actual user statement before long AI-generated prose.
  // This is deterministic recency priority, not a claim of semantic fact extraction.
  let latestUser=-1;
  for(let i=candidates.length-1;i>=0;i--)if(candidates[i].role==="user"){latestUser=i;break;}
  add(latestUser,true);
  // Prefer complete recent turns; only then spend leftover space on clipped turns.
  for(let i=candidates.length-1;i>=0;i--)add(i,false);
  for(let i=candidates.length-1;i>=0;i--)add(i,true);
  const turns=Object.freeze([...selected.entries()].sort((a,b)=>a[0]-b[0]).map(x=>x[1]));
  const coverage=Object.freeze({availableTurns:previous.length,
    omittedTurns:previous.length-turns.length,clippedTurns:turns.filter(t=>t.truncated).length});
  return Object.freeze({turns,totalBytes:limitBytes-remaining,
    selectionPolicy:ORDINARY_SELECTION_POLICY,coverage,
    truncated:coverage.omittedTurns>0||coverage.clippedTurns>0});
}
// Bounded deterministic search: every returned candidate actually fits the
// assembled request. Escaping and changes in excerpt count make fit imperfectly
// monotonic, so this is a useful feasible selection, not a maximality claim.
// No provider calls, re-reading, or empty-history fallback inside the search.
function fitOrdinarySelection(history,input,fits,full=ordinaryPreviousTurns(history,input)){
  if(typeof fits!=="function")fail("unsafe-environment");
  if(full.turns.length&&fits(full)===true)return full;
  let high=full.totalBytes-1,low=1,best=null;
  while(low<=high){
    const mid=Math.floor((low+high)/2);
    const candidate=ordinaryPreviousTurns(history,{...input,byteLimit:mid});
    if(candidate.turns.length&&fits(candidate)===true){
      best=candidate;low=mid+1;
    }else if(!candidate.turns.length){
      // A tiny remainder may not hold even one Unicode character.
      low=mid+1;
    }else high=mid-1;
  }
  if(!best)fail("context-capacity-exceeded");
  return best;
}
function ordinaryDigestFor({uid,sourceId,requestId,message,contextLevel,selected,sourceTurnId,sourceInteractionMode,goalInstructor}){
  const window=ordinaryContextWindow(contextLevel);
  if(selected?.selectionPolicy!==ORDINARY_SELECTION_POLICY)fail("invalid-argument");
  const retry=sourceTurnId!==undefined;
  if(retry&&(!/^user-[A-Za-z0-9_-]{12,80}$/.test(sourceTurnId)||sourceTurnId==="user-"+requestId))fail("permission-denied");
  return createHash("sha256").update(JSON.stringify({v:retry?7:6,
    ...(retry?{sourceTurnId,sourceInteractionMode:sourceInteractionMode??null}:{}),
    ...(goalInstructor?{goalInstructor}:{}),
    selectionPolicy:ORDINARY_SELECTION_POLICY,capacity:ordinaryCapacityPolicy(),uid,sourceId,requestId,message,
    window,coverage:selected.coverage,totalBytes:selected.totalBytes,
    turns:selected.turns.map(t=>[t.sourceTurnId,t.role,t.content,t.truncated])
  }),"utf8").digest("hex");
}

function digestFor({ uid, sourceId, requestId, message, turns, contextLevel }) {
  const window = contextWindow(contextLevel);
  // Preview approval binds the EXACT new question as well as old excerpts.
  // An altered composer must not reuse an already inspected digest.
  if (typeof message !== "string" || !message.trim() ||
      Buffer.byteLength(message, "utf8") > 2000) fail("invalid-argument");
  // Binds the approval to the exact owner, request, source and untrusted text.
  // A document change, newer turn or a different UID invalidates approval.
  const canonical = JSON.stringify({
    v: window.contextLevel === null ? 2 : 3,
    uid, sourceId, requestId, message,
    ...(window.contextLevel === null ? {} : { contextLevel: window.contextLevel }),
    turns: turns.map(x => [x.sourceTurnId, x.role, x.content])
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}
function sameDigest(expected, actual) {
  if (typeof expected !== "string" || !SHA256_HEX.test(expected)) return false;
  return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(actual, "hex"));
}

function createSessionMemoryAdapter({ db, consentStore, projectId, accountFenceEnabled = false,
  allowCurrentSession = false }) {
  if (projectId !== PROJECT_ID || !db || typeof db.doc !== "function" ||
      !consentStore || typeof consentStore.check !== "function") {
    fail("unsafe-environment");
  }
  const accountFence=createAccountRevocationFence({db,projectId,locallyEnabled:accountFenceEnabled});
  if(accountFence && typeof db.runTransaction!=="function") fail("unsafe-environment");
  if(typeof allowCurrentSession!=="boolean" || (allowCurrentSession&&!accountFence)) fail("unsafe-environment");
  // Standing ordinary-send intent is distinct from an external-source grant.
  // Only the explicitly enabled protected runtime may use this path. The
  // browser never supplies excerpts or the internal consistency digest.
  function currentTarget(args) {
    if(!allowCurrentSession || args?.currentSessionContext!==true) fail("permission-denied");
    if(args.sourceTurnId!==undefined&&(!/^user-[A-Za-z0-9_-]{12,80}$/.test(args.sourceTurnId)||
       args.sourceTurnId==="user-"+args.requestId))fail("permission-denied");
    return safeSourcePrincipal(args.principal,args.grantId,args.sourceId,
      args.requestId,args.message,true);
  }
  async function requireCurrentPolicy(tx,target,args) {
    await accountFence.requireActive(tx,target.uid).catch(()=>fail("permission-denied"));
    const ownerBase=`artifacts/${NAMESPACE}/users/${target.uid}`;
    const [guard,prefs]=await Promise.all([
      tx.get(db.doc(`_reflectAiPrivate/${NAMESPACE}/attemptOwners/${target.uid}/sessions/${target.sourceId}`)),
      tx.get(db.doc(ownerBase+"/aiSettings/preferences"))
    ]);
    if(guard?.exists!==false&&guard?.data()?.provenanceRevoked!==false)
      fail("permission-denied");
    if(prefs?.exists!==true&&prefs?.exists!==false)fail("permission-denied");
    const raw=prefs.exists?prefs.data():null;
    if(prefs.exists&&(!plain(raw)||raw.schemaVersion!==1||
      (raw.sessionContextEnabled!==undefined&&raw.sessionContextEnabled!==true)))
      fail("permission-denied");
    // Legacy preference documents have no explicit opt-out field. This
    // does not authorize egress by itself: the exact committed user turn
    // must also carry the new ordinary-send scope.
    const level=raw?.contextLevel===undefined?"optimal":raw.contextLevel;
    contextWindow(level);
    if(args.contextLevel!==level)fail("permission-denied");
  }
  function requireCurrentTurn(session,history,args) {
    if(session.archivedAt!=null||
       (session.sessionContextEnabled!==undefined&&session.sessionContextEnabled!==true)||
       !Array.isArray(history)||history.at(-1)?.contextMode!=="current-session")fail("permission-denied");
    if(args.sourceTurnId!==undefined&&history.some(t=>t?.role==="assistant"&&t.sourceTurnId===args.sourceTurnId))fail("permission-denied");
  }
  // The fit callback is provided only by the internal executor after it has
  // resolved the committed interaction settings. Bind both the initial
  // authorized snapshot and the reduced selection at every later boundary.
  function ordinaryAuthorization(target,args,selected,digest,goalInstructor=null){
    return Object.freeze({sourceId:target.sourceId,requestId:args.requestId,approvalDigest:digest,
      ...(args.sourceTurnId!==undefined?{sourceTurnId:args.sourceTurnId}:{}),
      contextLevel:args.contextLevel,turns:selected.turns,totalBytes:selected.totalBytes,
      selectionPolicy:selected.selectionPolicy,coverage:selected.coverage,
      ...(goalInstructor?{goalInstructor}:{}),
      authorizedAt:"pre-egress",store:false});
  }
  function selectCurrent(history,target,args,goalInstructor=null){
    const input={requestId:args.requestId,message:args.message,contextLevel:args.contextLevel,
      ...(args.sourceTurnId!==undefined?{sourceTurnId:args.sourceTurnId}:{})};
    const binding={uid:target.uid,sourceId:target.sourceId,...input,
      ...(goalInstructor?{goalInstructor}:{}),
      ...(args.sourceTurnId!==undefined?{sourceInteractionMode:history.at(-1)?.interactionMode}:{})};
    const full=ordinaryPreviousTurns(history,input);
    const fullDigest=ordinaryDigestFor({...binding,selected:full});
    if(!full.turns.length)fail("permission-denied");
    let selected=full;
    if(args.fitsOrdinaryContext!==undefined){
      if(typeof args.fitsOrdinaryContext!=="function"||!sameDigest(args.initialDigest,fullDigest))
        fail("permission-denied");
      selected=fitOrdinarySelection(history,input,candidate=>{
        const digest=ordinaryDigestFor({...binding,selected:candidate});
        return args.fitsOrdinaryContext(ordinaryAuthorization(target,args,candidate,digest,goalInstructor));
      },full);
    }else if(args.initialDigest!==undefined)fail("permission-denied");
    const digest=ordinaryDigestFor({...binding,selected});
    return {selected,digest};
  }
  async function loadCurrentSession(args) {
    const target=currentTarget(args);
    return db.runTransaction(async tx=>{
      await requireCurrentPolicy(tx,target,args);
      const stored=await tx.get(db.doc(`artifacts/${NAMESPACE}/users/${target.uid}/sessions/${target.sourceId}`));
      if(stored?.exists!==true)fail("not-found");
      const session=stored.data();
      if(!plain(session)||(session.ownerUid!=null&&session.ownerUid!==target.uid)||
         (session.uid!=null&&session.uid!==target.uid))fail("permission-denied");
      requireCurrentTurn(session,session.chatHistory,args);
      const goalInstructor=await readGoalInstructor(tx,db,NAMESPACE,target,session,session.chatHistory);
      const {selected,digest}=selectCurrent(session.chatHistory,target,args,goalInstructor);
      if(!selected.turns.length||
         (args.approvedDigest!==undefined&&!sameDigest(args.approvedDigest,digest)))fail("permission-denied");
      return {target,selected,digest,goalInstructor};
    });
  }

  async function load(args, { requireCommitted, approvedDigest } = {}) {
    const target = safeSourcePrincipal(
      args?.principal, args?.grantId, args?.sourceId,
      args?.requestId, args?.message
    );
    // No session read without an existing *server-private* scoped grant.
    if (await consentStore.check(target).catch(() => false) !== true) {
      fail("permission-denied");
    }
    const path = `artifacts/${NAMESPACE}/users/${target.uid}/sessions/${target.sourceId}`;
    const ref=db.doc(path);
    const snapshot = accountFence ? await db.runTransaction(async tx=>{
      await accountFence.requireActive(tx,target.uid);
      return tx.get(ref);
    }).catch(()=>fail("permission-denied")) : await ref.get().catch(()=>fail("unavailable"));
    if (!snapshot?.exists) fail("not-found");
    const session = snapshot.data();
    if (!plain(session) ||
        (session.ownerUid != null && session.ownerUid !== target.uid) ||
        (session.uid != null && session.uid !== target.uid)) {
      fail("permission-denied");
    }
    const selected = boundedPreviousTurns(session.chatHistory, {
      requestId: args.requestId, message: args.message, requireCommitted,
      contextLevel: args.contextLevel
    });
    const digest = digestFor({
      uid: target.uid, sourceId: target.sourceId,
      requestId: args.requestId, message: args.message, turns: selected.turns,
      contextLevel: args.contextLevel
    });
    if (approvedDigest !== undefined && !sameDigest(approvedDigest, digest)) {
      fail("permission-denied");
    }
    // Revoke/expiry during the read must not release even a preview.
    if (await consentStore.check(target).catch(() => false) !== true) {
      fail("permission-denied");
    }
    if(accountFence) await db.runTransaction(tx=>accountFence.requireActive(tx,target.uid)).catch(()=>fail("permission-denied"));
    return { target, selected, digest };
  }

  async function preview(args) {
    const { selected, digest } = await load(args, { requireCommitted: false });
    return Object.freeze({
      sourceId: args.sourceId, scope: SCOPE, requestId: args.requestId,
      ...(args.contextLevel === undefined ? {} : { contextLevel: args.contextLevel }),
      ...selected, approvalDigest: digest,
      providerDispatchAllowed: false
    });
  }

  async function authorize(args) {
    if(args?.currentSessionContext===true){
      const {target,selected,digest,goalInstructor}=await loadCurrentSession(args);
      return ordinaryAuthorization(target,args,selected,digest,goalInstructor);
    }
    const { target, selected, digest } = await load(args, {
      requireCommitted: true, approvedDigest: args?.approvedDigest
    });
    if (!selected.turns.length) fail("permission-denied");
    // One final fresh permission check before the caller may enqueue egress.
    // The adapter itself never performs or authorizes background calls.
    if (await consentStore.check(target).catch(() => false) !== true) {
      fail("permission-denied");
    }
    return Object.freeze({
      sourceId: target.sourceId, requestId: args.requestId, approvalDigest: digest,
      ...(args.contextLevel === undefined ? {} : { contextLevel: args.contextLevel }),
      turns: selected.turns, totalBytes: selected.totalBytes,
      authorizedAt: "pre-egress", store: false
    });
  }
  // The stored snapshot is the exact session snapshot already read by
  // recovery.persistReply in the transaction that will append the answer.
  async function authorizeSnapshot(tx,args,stored,replyText=null) {
    const ordinary=args?.currentSessionContext===true;
    const target=ordinary?currentTarget(args):safeSourcePrincipal(args?.principal,args?.grantId,args?.sourceId,args?.requestId,args?.message);
    if((!ordinary&&typeof consentStore.checkInTransaction!=="function")||
       typeof tx?.get!=="function"||stored?.exists!==true||
       typeof args.approvedDigest!=="string"||!SHA256_HEX.test(args.approvedDigest))
      fail("permission-denied");
    const session=stored.data();
    if(!plain(session)||(session.ownerUid!=null&&session.ownerUid!==target.uid)||
       (session.uid!=null&&session.uid!==target.uid))fail("permission-denied");
    let history=session.chatHistory, deliveredCoverage=null;
    if(replyText!==null){
      const answerId="assistant-"+args.requestId;
      if(typeof replyText!=="string"||!replyText.trim()||!Array.isArray(history)||
         history.filter(t=>t?.id===answerId).length!==1)fail("permission-denied");
      const answer=history.at(-1);
      if(answer?.id!==answerId||answer.role!=="assistant"||
         answer.sourceTurnId!==(ordinary&&args.sourceTurnId!==undefined?args.sourceTurnId:"user-"+args.requestId)||answer.content!==replyText.trim())
        fail("permission-denied");
      deliveredCoverage=answer.contextCoverage;
      history=history.slice(0,-1);
    }
    if(ordinary){
      await requireCurrentPolicy(tx,target,args);
      requireCurrentTurn(session,history,args);
    }
    const binding={uid:target.uid,sourceId:target.sourceId,requestId:args.requestId,
      message:args.message,contextLevel:args.contextLevel};
    const goalInstructor=ordinary?await readGoalInstructor(tx,db,NAMESPACE,target,session,history):null;
    if(replyText!==null&&goalInstructor&&session.chatHistory.at(-1)?.goalInstructorVersion!==INSTRUCTOR_VERSION)fail("permission-denied");
    const result=ordinary?selectCurrent(history,target,args,goalInstructor):null;
    const selected=result?result.selected:boundedPreviousTurns(history,{
      requestId:args.requestId,message:args.message,requireCommitted:true,contextLevel:args.contextLevel
    });
    const digest=result?result.digest:digestFor({...binding,turns:selected.turns});
    if(ordinary&&replyText!==null){
      const saved=normalizeOrdinaryCoverage(deliveredCoverage,selected.turns.length);
      const expected=normalizeOrdinaryCoverage(selected.coverage,selected.turns.length);
      if(!saved||!expected||JSON.stringify(saved)!==JSON.stringify(expected))fail("permission-denied");
    }
    if(!selected.turns.length||!sameDigest(args.approvedDigest,digest)||
       (!ordinary&&await consentStore.checkInTransaction(tx,target)!==true))fail("permission-denied");
    return true;
  }
  const authorizeCommit=(tx,args,stored)=>authorizeSnapshot(tx,args,stored);
  // Final hosted egress fence. Reuse the exact digest/scope validation
  // from atomic reply persistence; check the kill switch in that same
  // transaction instead of deferring a runtime flag read to the transport.
  async function authorizeEgress(args){
    if(!accountFence||typeof db.runTransaction!=="function")fail("permission-denied");
    const ordinary=args?.currentSessionContext===true;
    const target=ordinary?currentTarget(args):safeSourcePrincipal(args?.principal,args?.grantId,args?.sourceId,args?.requestId,args?.message);
    const ref=db.doc(`artifacts/${NAMESPACE}/users/${target.uid}/sessions/${target.sourceId}`);
    return db.runTransaction(async tx=>{
      await accountFence.requireActive(tx,target.uid).catch(()=>fail("permission-denied"));
      const flag=await tx.get(db.doc(`_reflectAiPrivate/${NAMESPACE}/runtimeFlags/ai`));
      if(flag?.exists!==true||flag.data()?.enabled!==true)fail("unavailable");
      if(!ordinary&&await consentStore.checkInTransaction(tx,target)!==true)fail("permission-denied");
      return authorizeSnapshot(tx,args,await tx.get(ref));
    });
  }
  async function authorizeDelivery(args,replyText){
    const ordinary=args?.currentSessionContext===true;
    const target=ordinary?currentTarget(args):safeSourcePrincipal(args?.principal,args?.grantId,args?.sourceId,args?.requestId,args?.message);
    if(typeof replyText!=="string"||!replyText.trim()||typeof db.runTransaction!=="function")fail("permission-denied");
    const ref=db.doc(`artifacts/${NAMESPACE}/users/${target.uid}/sessions/${target.sourceId}`);
    return db.runTransaction(async tx=>{
      if(!ordinary&&await consentStore.checkInTransaction(tx,target)!==true)fail("permission-denied");
      return authorizeSnapshot(tx,args,await tx.get(ref),replyText);
    });
  }
  return Object.freeze({ preview, authorize, authorizeCommit, authorizeDelivery, authorizeEgress });
}

module.exports = {
  MAX_PRIOR_TURNS, MAX_TURN_BYTES, MAX_TOTAL_BYTES,
  boundedPreviousTurns, digestFor, ordinaryPreviousTurns, ordinaryDigestFor, fitOrdinarySelection, createSessionMemoryAdapter
};
