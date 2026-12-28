"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {Readable}=require("node:stream");
const {createAccountRuntimeCandidate}=require("./accountRuntimeCandidate.cjs");
const {createRuntime,PROTOTYPE_RUNTIME_PROFILE}=require("./index.cjs");
const projectId="reflect-ai-staging",appId="1:599679789981:web:d4d8743dbff0fe40af1d74",origin="https://reflect-ai-staging.web.app";
function fixture(){
 const app={options:{projectId}},uid="owner-fixture",now=1700000000000;
 const records=new Map(),reads=[],writes=[];
 const snapshot=path=>({exists:records.has(path),data:()=>records.get(path)});
 const db={projectId,doc:path=>({path,async get(){reads.push(path);return snapshot(path);}}),batch(){throw Error("unexpected batch");},
 collection(path){return {doc(id){return {path:path+"/"+id,collection(name){return db.collection(path+"/"+id+"/"+name);}};}};},
 async runTransaction(fn){const pending=new Map(records),changed=[];const result=await fn({async get(ref){reads.push(ref.path);return snapshot(ref.path);},set(ref,data,options){changed.push(ref.path);pending.set(ref.path,options?.merge?{...pending.get(ref.path),...data}:data);},delete(ref){changed.push(ref.path);pending.delete(ref.path);},create(ref,data){assert.equal(pending.has(ref.path),false);changed.push(ref.path);pending.set(ref.path,data);},update(ref,data){assert.equal(pending.has(ref.path),true);changed.push(ref.path);pending.set(ref.path,{...pending.get(ref.path),...data});}});for(const ¶»§q«^