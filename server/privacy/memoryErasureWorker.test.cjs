"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createMemoryErasureWorker}=require("./memoryErasureWorker.cjs");
const owner="alice",root="artifacts/reflect-8fdc8/users/"+owner;
const privateRoot="_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+owner+"/sessions/";
const privateErasure="_reflectAiPrivate/reflect-8fdc8/memoryErasureFences/"+owner;
const topicId="topic",sessionId="deleted",survivorId="survivor";
const scope={ownerId:owner,sessionId,scope:"deleted-session-derived-memory",confirmed:true};
const topicScope={...scope,topicId};
const env={GCLOUD_PROJECT:"demo-reflect-r139",REFLECT_R139_EMULATOR:"1",FIRESTORE_EMULATOR_HOST:"127.0.0.1:19381"};
async function fixture(){
  const {projectTopicMemory}=await import("../../src/features/Memory/topicMemoryProjection.js");
  const docs=new Map();
  const event=(id,sid,sequence)=>({
    schemaVersion:1,eventId:id,ownerId:owner,topicId,sessionId:sid,sequence,
    origin:"owner",verification:"owner-observed",kind:"owner.topic.return",
    text:id,source:{collection:"sessions",documentId:sid,recordId:"visit-"+id},
    topicScope:"explicit",payload:{note:id}
  });
  const events=[event("e1",sessionId,1),event("e2",survivorId,2)];
  for(const e of events)docs.set(root+"/memoryEvents/"+e.eventId,e);
  docs.set(root+"/memoryTopics/"+topicId,{ownerId:owner,topicId,scopeMode:"explicit",lastSequence:2,lastEventId:"e2"});
  docs.set(root+"/memoryProjections/"+topicId,{checkpointVersion:1,ownerId:owner,topicId,
    asOfSequence:2,asOfEventId:"e2",clientComputed:true,providerUseAllowed:false,
    projection:projectTopicMemory({ownerId:owner,topicId,events})});
  docs.set(privateRoot+sessionId,{provenanceRevoked:true});
  const survivor={topicId,chatHistory:[],returnCheckIns:[{id:"visit-e2",author:"user",
    type:"return-check-in",memoryEventId:"e2",text:"e2"}]};
  docs.set(root+"/sessions/"+survivorId,survivor);
  const ref=path=>({path});
  const snapshot=(path)=>({exists:docs.has(path),id:path.split("/").at(-1),ref:ref(path),data:()=>docs.get(path)});
  const db={projectId:"demo-reflect-r139",doc:ref,
    collection(path){
      const q={path,filters:[],cursor:null,size:50,
        where(key,op,value){assert.equal(op,"==");this.filters.push([key,value]);return this;},
        orderBy(key){assert.equal(key,"__name__");return this;},
        startAfter(cursor){this.cursor=cursor;return this;},
        limit(size){this.size=size;return this;}};
      return q;
    },
    async runTransaction(fn){
      const writes=[];
      const result=await fn({
        async get(r){
          if(!("size" in r))return snapshot(r.path);
          const rows=[...docs.keys()].filter(p=>p.startsWith(r.path+"/")&&p.slice(r.path.length+1).indexOf("/")<0)
            .sort().filter(p=>r.cursor===null||p.split("/").at(-1)>r.cursor)
            .filter(p=>r.filters.every(([key,value])=>key.split(".").reduce((v,k)=>v?.[k],docs.get(p))===value))
            .slice(0,r.size).map(snapshot);
          return {docs:rows,size:rows.length};
        },
        delete(r){writes.push(()=>docs.delete(r.path));},
        update(r,p){writes.push(()=>docs.set(r.path,{...docs.get(r.path),...p}));}
      });
      writes.forEach(w=>w());
      return result;
    }
  };
  const worker=createMemoryErasureWorker({db,locallyEnabled:true,env});
  const capture=()=>structuredClone([...docs.entries()]);
  return {docs,worker,capture,survivor};
}
test("shared topic erasure rejects all present non-explicitly-active survivor guards without writes",async()=>{
  for(const value of [{},{provenanceRevoked:null},{provenanceRevoked:"false"},{provenanceRevoked:true}]){
    const {docs,worker,capture}=await fixture();
    docs.set(privateRoot+survivorId,value);
    const before=capture();
    await assert.rejects(worker.eraseDeletedSessionTopic(topicScope),/memory-source-erasure-survivor-unavailable/);
    assert.deepEqual(capture(),before);
  }
});
test("shared topic erasure rejects mismatched embedded owner identity without writes",async()=>{
  for(const field of ["uid","ownerUid"]){
    const {docs,worker,capture,survivor}=await fixture();
    docs.set(root+"/sessions/"+survivorId,{...survivor,[field]:"bob"});
    const before=capture();
    await assert.rejects(worker.eraseDeletedSessionTopic(topicScope),/memory-source-erasure-survivor-unavailable/);
    assert.deepEqual(capture(),before);
  }
});
test("shared topic compaction preserves an explicitly active or legacy unmarked owned survivor",async()=>{
  for(const active of [true,false]){
    const {docs,worker,survivor}=await fixture();
    if(active)docs.set(privateRoot+survivorId,{provenanceRevoked:false});
    docs.set(root+"/sessions/"+survivorId,{...survivor,uid:owner,ownerUid:owner});
    assert.deepEqual(await worker.eraseDeletedSessionTopic(topicScope),{status:"topic-source-erased",deleted:1,retained:1});
    assert.equal(docs.get(root+"/memoryEvents/e2").sequence,1);
    assert.equal(docs.has(root+"/memoryEvents/e1"),false);
    assert.equal(docs.has(root+"/memoryProjections/"+topicId),false);
    assert.deepEqual(docs.get(root+"/sessions/"+survivorId),{...survivor,uid:owner,ownerUid:owner});
  }
});
test("legacy private owner erasure fence blocks all source-bound derived memory operations",async()=>{
  for(const marker of [{schemaVersion:1,ownerId:owner},{malformed:true}]){
    const {docs,worker,capture}=await fixture();
    docs.set(privateErasure,marker);
    const before=capture();
    for(const run of [
      ()=>worker.discoverDeletedSessionTopics(scope),
      ()=>worker.discoverDeletedSessionTopicsPaged(scope),
      ()=>worker.eraseDeletedSessionTopic(topicScope),
      ()=>worker.invalidateDeletedSessionCaches(scope),
      ()=>worker.inspectDeletedSessionMemoryDescendants(scope)
    ]){
      await assert.rejects(run(),/owner-memory-erasure-fenced/);
      assert.deepEqual(capture(),before);
    }
  }
});
