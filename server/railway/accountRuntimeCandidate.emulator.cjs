"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {randomUUID,createHash}=require("node:crypto");
const {Readable}=require("node:stream");
if(process.env.GCLOUD_PROJECT!=="demo-reflect-r139"||
 process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:19381"||
 process.env.REFLECT_R139_EMULATOR!=="1"||process.env.GOOGLE_APPLICATION_CREDENTIALS)
 throw Error("unsafe emulator environment");
const {initializeApp,deleteApp}=require("firebase-admin/app");
const {getFirestore,FieldValue}=require("firebase-admin/firestore");
const {createAccountRuntimeCandidate}=require("./accountRuntimeCandidate.cjs");
const {createRuntime,PROTOTYPE_RUNTIME_PROFILE}=require("./index.cjs");
const {SCOPE,CONSENT_VERSION}=require("../privacy/contextConsent.cjs");
test("A5.4 real SDK candidate consent list, preview, replay and revocation",{timeout:60000},async()=>{
 const actual=initializeApp({projectId:"demo-reflect-r139"},"a54-"+randomUUID());
 const db=getFirestore(actual);
 assert.equal(db.projectId,"demo-reflect-r139");
 const projectId="reflect-ai-staging",appId="1:599679789981:web:d4d8743dbff0fe40af1d74",origin="https://reflect-ai-staging.web.app";
 const uid="fixture-"+randomUUID(),foreign="fixture-"+randomUUID(),now=Date.now();
 const app={options:{projectId}};
 // Real Firestore transactions; synthetic Auth/App Check only, never live verification.
 const facade={projectId,doc:p=>db.doc(p),collection:p=>db.collection(p),batch:()=>db.batch(),runTransaction:(...arg¶»§q«^