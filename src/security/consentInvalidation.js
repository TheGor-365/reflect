// Invalidation hints only. Never grant access from storage or lifecycle events.
// No owner, session, grant ID, excerpt or token is persisted.
import { useEffect, useState } from 'react';
const KEY='reflect:consent-invalidation:v1';
export function notifyConsentInvalidation() {
  try { window.localStorage.setItem(KEY, globalThis.crypto.randomUUID()); }
  catch { /* Lifecycle invalidation remains available. */ }
}
export function useConsentInvalidation() {
  const [epoch,setEpoch]=useState(0);
  const [online,setOnline]=useState(()=>typeof navigator==='undefined'||navigator.onLine!==false);
  useEffect(()=>{
    const invalidate=()=>setEpoch(v=>v+1);
    const network=()=>{setOnline(navigator.onLine!==false);invalidate();};
    const storage=e=>{if(e.key===KEY||e.key===null)invalidate();};
    const visibility=()=>{if(document.visibilityState==='hidden')invalidate();};
    const restore=e=>{if(e.persisted)invalidate();};
    window.addEventListener('storage',storage);
    window.addEventListener('offline',network);
    window.addEventListener('online',network);
    window.addEventListener('pagehide',invalidate);
    window.addEventListener('pageshow',restore);
    document.addEventListener('visibilitychange',visibility);
    return ()=>{
      window.removeEventListener('storage',storage);
      window.removeEventListener('offline',network);
      window.removeEventListener('online',network);
      window.removeEventListener('pagehide',invalidate);
      window.removeEventListener('pageshow',restore);
      document.removeEventListener('visibilitychange',visibility);
    };
  },[]);
  return {epoch,online};
}
