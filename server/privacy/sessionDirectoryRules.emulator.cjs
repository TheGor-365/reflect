"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
if(process.env.GCLOUD_PROJECT!=="demo-reflect-r139"||
 process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:19381"||
 process.env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:19399"||
 process.env.REFLECT_R139_EMULATOR!=="1"||process.env.GOOGLE_APPLICATION_CREDENTIALS)
 throw Error("unsafe emulator environment");
const admin=require("firebase-admin/app");
const {getFirestore,FieldValue}=require("firebase-admin/firestore");
const {getAuth}=require("firebase-admin/auth");
const web=require("firebase/app"),auth=require("firebase/auth"),fs=require("firebase/firestore");
const {createProvenanceRetention,DELETION_FLAG,JOB_ROOT,jobId}=require("./provenanceRetention.cjs");
const privateRoot="_reflectAiPrivate/reflect-8fdc8/";
const root=uid=>"artifacts/reflect-8fdc8/users/"+uid;
const denied={code:"permission-denied"};
async function fixture(run){
 const app=admin.initializeApp({projectId:"demo-reflect-r139"},"directory-"+randomUUID());
 const db=getFirestore(app),refs=new Map(),clients=[],uids=new Set(),stops=[];
 const email="fixture-"+randomUUID()+"@example.invalid",password="fixture-only-password";
 async function client(kind){
   const app=web.initializeApp({projectId:"demo-reflect-r139",apiKey:"synthetic-only"},kind+"-"+randomUUID());
   const a=auth.getAuth(app),store=fs.getFirestore(app);
   auth.connectAuthEmulator(a,"http://127.0.0.1:19399",{disableWarnings¶»§q«^