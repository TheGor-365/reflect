"use strict";

// AD5.11a: isolated demo-only discovery composition.
// One bounded page per call. No deletion, timer or HTTP route.
// Exhaustion applies only to the existing legacy-sessions stream.

const {
 createAccountDiscoveryCheckpoint,
 MAX_PAGES
}=require("./accountDiscoveryCheckpoint.cjs");

const {
 createLegacyFirestorePageAdapter
}=require("./legacyFirestorePageAdapter.cjs");

const PROJECT="demo-reflect-r139";

function createAccountDiscoveryDriver({
 db,
 locallyEnabled=false,
 env=process.env,
 transport=fetch,
 clock=Date.now,
 leaseMs=30000,
 sweepClaim=null
}={}){
 if(typeof locallyEnabled!=="boolean")
  throw Error("unsafe-discovery-driver");

 if(!locallyEnabled)return null;

 if(db?.projectId!==PROJECT||
    typeof db.doc!=="function"||
    typeof db.runTransaction!=="function")
  throw Error("unsafe-discovery-driver");

 // Existing checkpoint contract uses the staging-labelled
 // facade in isolated emulator tests. Underlying DB is demo.
 const adapter=createLegacyFirestorePageAdapter({
  locallyEnabled:true,
  env,
  transport
 });

 const checkpoint=createAccountDiscoveryCheckpoint({
  db:{
   projectId:"reflect-ai-staging",
   doc:db.doc.bind(db),
   runTransaction:db.runTransaction.bind(db)
  },
  projectId:"reflect-ai-staging",
  locallyEnabled:true,
  clock,
  leaseMs,
  sweepClaim
 });

 function result(p){
  return Object.freeze({
   status:p.status==="exhausted"
    ?"stream-exhausted"
    :"page-advanced",
   revision:p.revision,
   scanned:p.scanned
  });
 }

 async function runOnce(ticket){
  // Validate the current lease before performing any read.
  const saved=await checkpoint.load(ticket);

  if(saved.status==="exhausted")
   return result(saved);

  if(saved.revision>=MAX_PAGES)
   throw Error("discovery-page-limit");

  // No implicit retry. Failure leaves the durable cursor intact.
  const page=await adapter.readPage({
   uid:ticket.uid,
   pageToken:saved.pageToken
  });

  // Atomic immutable page + cursor commit.
  // Revalidates lease, sweep fence and expected revision.
  const next=await checkpoint.advance(ticket,{
   expectedRevision:saved.revision,
   pageToken:saved.pageToken,
   targets:page.targets,
   nextPageToken:page.nextPageToken
  });

  return result(next);
 }

 return Object.freeze({runOnce});
}

module.exports={createAccountDiscoveryDriver};
