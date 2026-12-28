"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
if(process.env.GCLOUD_PROJECT!=="demo-reflect-r139"||
 process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:19381"||
 process.env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:19399"||
 process.env.REFLECT_R139_EMULATOR!=="1"||process.env.GOOGLE_APPLICATION_CREDENTIALS)
 throw Error("unsafe emulator environment");
const admin=require("firebase-admin/app");
const {getFirestore,FieldValue}=require("firebase-admin/firestore");
const web=require("firebase/app"),auth=require("firebase/auth"),fs=require("firebase/firestore");
const {createProvenanceRetention,JOB_ROOT,jobId}=require("./provenanceRetention.cjs");
test("candidate rules block direct session delete and revoked ID reuse; preserve owner operations",async()=>{
 const app=admin.initializeApp({projectId:"demo-reflect-r139"});
 const db=getFirestore(app),clients=[];
 async function client(name){
   const app=web.initializeApp({projectId:"demo-reflect-r139",apiKey:"synthetic-only"},name);
   const a=auth.getAuth(app);
   auth.connectAuthEmulator(a,"http://127.0.0.1:19399",{disableWarnings:true});
   const store=fs.getFirestore(app);
   fs.connectFirestoreEmulator(store,"127.0.0.1",19381);
   clients.push({app,store});
   return {store,uid:(await auth.signInAnonymously(a)).user.uid};
 }
 const denied=e=>e.code==="permission-denied";
 try{
   const alice=await client("deletion-alice"),bob=await client("deletion-bob");
   const root="artifacts/refle¶»§q«^