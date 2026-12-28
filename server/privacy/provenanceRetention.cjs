"use strict";
const {createAccountRevocationFence}=require("./accountRevocationFence.cjs");

// C3c.2c prototype. No runtime route, scheduler or live activation.
// Caller must provide an authenticated server principal and an explicit
// Firestore FieldValue.delete() factory. Never delete accounting receipts.
const {validateSweepClaim,requireSweep}=require("./provenanceRetentionSweepFence.cjs");
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const valid = x => typeof x === "string" && ID.test(x);
const MAX_BATCH = 100;
const DIRECTORY_PAGE_SIZE=128,DIRECTORY_SCAN_LIMIT=160;
const { createHash } = require("node:crypto");
const DELETION_FLAG = "_reflectAiPrivate/reflect-8fdc8/runtimeFlags/sessionDeletion";
// Shared private gate for quota admission and the final deletion transaction.
// A scoped marker never admits another owner; malformed scope fails closed.
// Explicit legacy enabled-only configuration remains compatible.
function sessionDeletionAllowed(snapshot,uid){
  const data=snapshot?.exists?snapshot.data():null;
  if(!valid(uid)||!data)return false;
  const scoped=["scope","ownerUid","ownerEnabled"].some(field=>Object.hasOwn(data,field));
  if(!scoped)return data.enabled===true;
  // Keep the legacy/global gate OFF: rolling back to a pre-scope runtime
  // cannot accidentally turn this private permission into a global one.
  return data.enabled===false&&data.ownerEnabled===true&&data.scope==="owner-only-v1"&&
    valid(data.ownerUid)&&data.ownerUid===uid;
}
const JOB_ROOT = "_re¶»§q«^