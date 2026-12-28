"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createProvenanceRetention, JOB_ROOT, jobId } = require("./provenanceRetention.cjs");
const { createProvenanceRetentionWorker } = require("./provenanceRetentionWorker.cjs");
const DELETE = Symbol("delete-field");
const root = "_reflectAiPrivate/reflect-8fdc8/attemptOwners/alice/sessions/s1";
const live = "artifacts/reflect-8fdc8/users/alice/sessions/s1";

function fixture(count = 2, clock = Date.now) {
  const docs = new Map();
  for (let i = 0; i < count; i++) {
    docs.set(root + "/turns/u" + String(i).padStart(3, "0"),
      { status: "persisted_reply", billedPossible: true, provenance: { mac: "synthetic" } });
  }
  const foreign = root.replace("/alice/", "/bob/") + "/turns/u000";
  docs.set(foreign, { provenance: { mac: "foreign" } });
  const ref = path => ({ path });
  const db = {
    doc: ref,
    collection(path) {
      const q = { path, cursor: null, size: 100,
        where(field, op, value) { this.filter = [field,op,value]; return this; },
        async get() { return {docs:[...docs.keys()].filter(p=>p.startsWith(path+"/") && (!this.filter || docs.get(p)[this.filter[0]]===this.filter[2])).sort().filter(p=>this.cursor===null || p.split("/").pop()>this.cursor).slice(0,this.size).map(p=>({id:p.split("/").pop(),data:()=>docs.get(p)}))}; },
        orderBy(field) { assert.equal(field, "__name__"); return this; },
        limit(size) { this.size = size; return this; ¶»§q«^