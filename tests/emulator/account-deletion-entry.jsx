// Test-only Vite entry, served by the existing Playwright loopback harness.
// Not imported by main, not included in any production entry or build.
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/index.css';
import AppErrorBoundary from '../../src/components/common/AppErrorBoundary';
import { createReflectEntry } from '../../src/reflectEntry';

if (!import.meta.env.DEV || import.meta.env.VITE_USE_FIREBASE_EMULATORS !== 'true' ||
    window.location.origin !== 'http://127.0.0.1:3100' ||
    window.location.pathname !== '/' || !navigator.locks)
  throw Error('isolated deletion browser fixture only');
const {entry,dispose} = createReflectEntry({
  location:window.location,history:window.history,
  demo:{enabled:true,origin:window.location.origin,storage:window.localStorage,
    locks:navigator.locks,fetchImpl:window.fetch.bind(window),
    // Synthetic attestation, intercepted by Playwright; never live App Check.
    getLimitedUseToken:async()=>({token:'synthetic-local-browser-fixture-only'}),
    windowTarget:window,documentTarget:document}
});
const root = createRoot(document.getElementById('root'));
root.render(<React.StrictMode><AppErrorBoundary>{entry}</AppErrorBoundary></React.StrictMode>);
window.addEventListener('pagehide',event=>{
  if (!event.persisted) {root.unmount();void dispose();}
},{once:true});
