// Test-only Vite entry, served by the existing Playwright loopback harness.
// Not imported by main, not included in any production entry or build.
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/index.css';
import AppErrorBoundary from '../../src/components/common/AppErrorBoundary';
import { createReflectEntry } from '../../src/reflectEntry';

// Fixed-category bootstrap diagnostics: no UID, credentials, raw storage or text.
document.documentElement.dataset.qaDeletionBoot='module';
if (!import.meta.env.DEV || import.meta.env.VITE_USE_FIREBASE_EMULATORS !== 'true' ||
    window.location.origin !== 'http://127.0.0.1:3100' ||
    window.location.pathname !== '/' || !navigator.locks)
  throw Error('isolated deletion browser fixture only');
document.documentElement.dataset.qaDeletionBoot='guard-pass';
// Delegate to the real native API; record only bounded diagnostic categories.
const lockEvents=[];
const recordLock=event=>{
  if(lockEvents.length>=24)return;
  lockEvents.push(event);
  document.documentElement.dataset.qaDeletionLocks=JSON.stringify(lockEvents);
};
const errorCategory=error=>{
  if(error?.message==='account-admission-blocked')return 'admission-blocked';
  if(error?.message==='account-deletion-recovery-blocked')return 'recovery-blocked';
  if(/^auth\/[a-z0-9-]{1,64}$/.test(error?.code||''))return error.code;
  if(['AbortError','SecurityError','NotSupportedError','InvalidStateError','TypeError'].includes(error?.name))return error.name;
  return 'other';
};
const tracedLocks={
  request(name,options,callback){
    recordLock('request:'+options.mode);
    try{
      return navigator.locks.request(name,options,async lock=>{
        recordLock('acquired:'+lock?.mode);
        try{
          const result=await callback(lock);
          recordLock('callback:fulfilled');
          return result;
        }catch(error){recordLock('callback:'+errorCategory(error));throw error;}
      }).then(value=>{recordLock('request:fulfilled');return value;},
        error=>{recordLock('request:'+errorCategory(error));throw error;});
    }catch(error){recordLock('request:'+errorCategory(error));throw error;}
  }
};
const {entry,dispose} = createReflectEntry({
  location:window.location,history:window.history,
  demo:{enabled:true,origin:window.location.origin,storage:window.localStorage,
    locks:tracedLocks,fetchImpl:window.fetch.bind(window),
    // Synthetic attestation, intercepted by Playwright; never live App Check.
    getLimitedUseToken:async()=>({token:'synthetic-local-browser-fixture-only'}),
    windowTarget:window,documentTarget:document}
});
document.documentElement.dataset.qaDeletionBoot='entry-created';
const lifecycle=entry.props?.demoLifecycle;
if (!lifecycle) throw Error('missing isolated deletion lifecycle');
const report=()=>{document.documentElement.dataset.qaDeletionLifecycle=lifecycle.getSnapshot().status;};
report();
const unsubscribe=lifecycle.subscribe(report);
const root = createRoot(document.getElementById('root'));
root.render(<React.StrictMode><AppErrorBoundary>{entry}</AppErrorBoundary></React.StrictMode>);
window.addEventListener('pagehide',event=>{
  if (!event.persisted) {unsubscribe();root.unmount();void dispose();}
},{once:true});

// Test-only canonical Vite SDK exports for offline QA; same module instance as App.
export { disableNetwork, enableNetwork, waitForPendingWrites, collection, onSnapshot } from 'firebase/firestore';
