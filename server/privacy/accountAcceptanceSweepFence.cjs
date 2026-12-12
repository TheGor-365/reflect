"use strict";
// Separate account acceptance sweep, never shares legacy retention scheduler state.
const {validCursor}=require("./provenanceRetentionCursor.cjs");
const SWEEP_PATH="_reflectAiPrivate/reflect-8fdc8/accountAcceptanceScheduler/sweep";
const FLAG="_reflectAiPrivate/reflect-8fdc8/runtimeFlags/accountAcceptanceScheduler";
const timeOk=n=>Number.isSafeInteger(n)&&n>=0;
const ownerOk=x=>typeof x==="string"&&/^[0-9a-f-]{36}$/.test(x);
function validateClaim(c){
 if(!c||Object.keys(c).length!==2||!ownerOk(c.owner)||!Number.isSafeInteger(c.fence)||c.fence<1)throw Error("invalid-acceptance-sweep-claim");
 return Object.freeze({owner:c.owner,fence:c.fence});
}
const blank=()=>({schemaVersion:1,cursor:null,fence:0,leaseOwner:null,leaseUntilMs:0,notBeforeMs:0});
function checkState(s){
 if(!s||Object.getPrototypeOf(s)!==Object.prototype||Object.keys(s).length!==6||s.schemaVersion!==1||!validCursor(s.cursor)||!timeOk(s.fence)||
  !(s.leaseOwner===null||ownerOk(s.leaseOwner))||!timeOk(s.leaseUntilMs)||!timeOk(s.notBeforeMs)||
  (s.leaseOwner===null?s.leaseUntilMs!==0:s.fence===0||s.leaseUntilMs===0))throw Error("invalid-acceptance-sweep-state");
 return s;
}
async function requireSweep(tx,db,claim,clock){
 if(claim===null)return;
 const flag=await tx.get(db.doc(FLAG)),snap=await tx.get(db.doc(SWEEP_PATH));
 const s=checkState(snap.exists===true?snap.data():null),now=clock();
 if(flag.exists!==true||flag.data()?.enabled!==true||!timeOk(now)||s.leaseOwner!==claim.owner||s.fence!==claim.fence||s.leaseUntilMs<=now)throw Error("stale-acceptance-sweep");
}
module.exports={SWEEP_PATH,FLAG,blank,checkState,validateClaim,requireSweep};
