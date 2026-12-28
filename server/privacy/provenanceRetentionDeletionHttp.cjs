"use strict";
// Isolated listener; not registered in any runtime.
const PATH="/v1/privacy/session-deletion";
const DIRECTORY_PATH="/v1/privacy/session-directory";
const ORIGIN="https://reflect-ai-staging.web.app";
const APP_ID="1:599679789981:web:d4d8743dbff0fe40af1d74";
const ID=/^[A-Za-z0-9_-]{1,128}$/;
const MAX_BYTES=1024;
const {createProvenanceRetention,DIRECTORY_PAGE_SIZE}=require("./provenanceRetention.cjs");
const {createSessionDeletionRuntime}=require("./provenanceRetentionDeletionRuntime.cjs");
function respond(res,status,data,cors=false){
  res.writeHead(status,{"content-type":"application/json; charset=utf-8",
    "cache-control":"no-store, private","x-content-type-options":"nosniff",vary:"Origin",
    ...(cors?{"access-control-allow-origin":ORIGIN,"access-control-allow-methods":"POST, OPTIONS",
      "access-control-allow-headers":"Authorization, X-Firebase-AppCheck, Content-Type"}:{})});
  res.end(status===204?"":JSON.stringify(data));
}
async function readBody(req,directory=false){
  if(req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase()!=="application/json"||
    Number(req.headers["content-length"])>MAX_BYTES) throw Error("invalid-body");
  const chunks=[];let size=0;
  for await(const part of req){
    const chunk=Buffer.from(part);size+=chunk.length;
    if(size>MAX_BYTES) throw Error("invalid-body");
    chunks.push(chunk);
  }
  const body=JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if(directory){
    if(!body||Object.getPrototype¶»§q«^