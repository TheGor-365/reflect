import { useEffect, useMemo, useRef, useState } from 'react';
import { ownerMutationOpen, runOwnerMutation } from '../../security/ownerMutationAdmission';

// Only the current owner/session and a unique persisted source + answer can
// be checked. This fingerprint is local, ephemeral and never sent or logged.
// A changed transcript cannot reuse an older verified display state.
function candidates(history) {
  const result=new Map();
  if(!Array.isArray(history)||history.length>1000)return result;
  const byId=new Map();
  for(const turn of history){
    if(!turn?.id)continue;
    byId.set(turn.id,byId.has(turn.id)?null:turn);
  }
  for(const answer of history){
    if(answer?.role!=='assistant'||byId.get(answer.id)!==answer||
       !/^assistant-[A-Za-z0-9_-]{12,80}$/.test(answer.id)||
       !/^user-[A-Za-z0-9_-]{12,80}$/.test(answer.sourceTurnId||'')||
       !['reflect.interaction.v1','reflect.interaction.v2'].includes(answer.interaction?.version)||
       typeof answer.content!=='string'||!answer.content.trim()||answer.content.length>2400)continue;
    const source=byId.get(answer.sourceTurnId);
    if(source?.role!=='user'||history.indexOf(source)>=history.indexOf(answer))continue;
    try{
      const key=JSON.stringify([source.id,source.content,source.contextMode,source.interactionMode,source.goalReview,
        answer.id,answer.content,answer.interactionMode,answer.goalInstructorVersion,answer.interaction]);
      result.set(answer.id,{key,answer});
    }catch{/* Unsupported legacy value remains unverified. */}
  }
  return result;
}

export default function useSessionReplyIdentities({userId,sessionId,history,ownerScope,enabled,autoVerify=true}){
  const binding=useMemo(()=>({userId,sessionId,ownerScope,enabled}),[userId,sessionId,ownerScope,enabled]);
  const turns=useMemo(()=>candidates(history),[history]);
  const latest=Array.isArray(history)?history.findLast(turn=>turn?.role==='assistant'):null;
  const latestKey=turns.get(latest?.id)?.key;
  const active=useRef({binding,turns});
  active.current={binding,turns};
  const cache=useRef({binding,rows:new Map()});
  const [,refresh]=useState(0);
  if(cache.current.binding!==binding)cache.current={binding,rows:new Map()};
  // Invalidate changed/removed source-answer pairs immediately, before render.
  for(const [id,entry] of cache.current.rows){
    if(turns.get(id)?.key!==entry.key)cache.current.rows.delete(id);
  }
  useEffect(()=>{
    active.current={binding,turns};
    return ()=>{if(active.current?.binding===binding)active.current=null;};
  },[binding]);
  const available=Boolean(enabled&&userId&&sessionId&&ownerMutationOpen(ownerScope,userId));
  if(!available&&cache.current.rows.size)cache.current={binding,rows:new Map()};
  const request=id=>{
    const row=turns.get(id);
    if(!available||!row||active.current?.binding!==binding)return;
    const rows=cache.current.rows, prior=rows.get(id);
    if(prior?.state==='pending'||prior?.state==='verified'||prior?.state==='unknown')return;
    const entry={key:row.key,state:'pending',identity:null};
    rows.set(id,entry);refresh(n=>n+1);
    const assertCurrent=()=>{
      if(active.current?.binding!==binding||active.current.turns.get(id)?.key!==row.key||
         cache.current.rows!==rows||rows.get(id)!==entry||!ownerMutationOpen(ownerScope,userId))
        throw Error('account-admission-blocked');
    };
    const finish=(state,identity=null)=>{
      try{assertCurrent();rows.set(id,{key:row.key,state,identity});refresh(n=>n+1);}
      catch{/* Navigation, mutation or revocation invalidates the result. */}
    };
    // The microtask also prevents a StrictMode discarded effect from
    // dispatching a request before its cleanup. No provider call or write.
    Promise.resolve().then(()=>runOwnerMutation(ownerScope,userId,()=>{
      assertCurrent();
      return import('../../api/reflectRailwayService').then(({readRailwayReplyIdentity})=>{
        assertCurrent();
        return readRailwayReplyIdentity(sessionId,row.answer,{expectedOwner:userId,assertCurrent});
      });
    })).then(value=>finish(value?'verified':'unknown',value||null),()=>finish('error'));
  };
  useEffect(()=>{
    if(!autoVerify||!available||!latestKey)return undefined;
    let live=true;
    Promise.resolve().then(()=>{if(live)request(latest.id);});
    return ()=>{live=false;};
  },[binding,available,latestKey,autoVerify]);
  const forReply=id=>{
    if(!available||!turns.has(id))return {state:'unavailable',identity:null};
    const row=cache.current.rows.get(id);
    return row||{state:'unchecked',identity:null};
  };
  return {latest,forReply,request};
}
