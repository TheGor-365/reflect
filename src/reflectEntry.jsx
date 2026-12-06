import React from 'react';
import App from './App';
import AppFailureView from './components/common/AppFailureView';
import AuthActionPage from './components/auth/AuthActionPage';
import { isReflectEntryPath } from './utils/entryRoute';
import { AUTH_ACTION_PATH, readAndScrubAuthAction } from './auth/actionIntent';
import { auth } from './firebase/config';
import { createAccountDeletionRecovery } from './security/accountDeletionRecovery.mjs';
import { createDemoAccountDeletionTransport } from './api/accountDeletionTransport.mjs';
import { createDemoOwnerLifecycle } from './security/accountDeletionOwnerLifecycle';
import { reauthenticateDeletionOwner } from './hooks/accountDeletionReauth';

// Only a programmatic, explicit QA composition on the configured local
// Firebase emulator. No query parameter, public flag, global window object,
// live attestation fallback or production activation is accepted here.
function createDemoLifecycle(location,demo) {
  if (demo === undefined || demo?.enabled === false) return null;
  if (demo?.enabled !== true || !['localhost','127.0.0.1'].includes(location?.hostname) ||
      auth.app?.options?.projectId !== 'demo-reflect-auth-qa' ||
      auth.emulatorConfig?.host !== '127.0.0.1' || auth.emulatorConfig?.port !== 9099)
    throw Error('unsafe-account-deletion-composition');
  const {origin,storage,locks,fetchImpl,getLimitedUseToken,windowTarget,documentTarget} = demo;
  // The transport and lifecycle use the exact same durable storage capability.
  const recovery = createAccountDeletionRecovery({storage});
  const transport = createDemoAccountDeletionTransport({enabled:true,origin,auth,recovery,
    fetchImpl,getLimitedUseToken});
  return createDemoOwnerLifecycle({enabled:true,origin,auth,storage,locks,transport,
    windowTarget,documentTarget,enableDeletionLane:true,
    reauthenticate:reauthenticateDeletionOwner,cleanupAcceptedDrafts:true});
}

// One route selection used by main.jsx and isolated browser QA. Construct
// outside React StrictMode; the explicit root owner unmounts before dispose.
// External Auth actions are a separate route, never a workspace owner.
export function createReflectEntry({location,history,demo} = {}) {
  const isEmailAction = location?.pathname === AUTH_ACTION_PATH;
  // Scrub the volatile URL capability before constructing UI or demo state.
  const emailAction = isEmailAction
    ? readAndScrubAuthAction(location,history,auth.app?.options?.apiKey) : null;
  if (!isEmailAction && !isReflectEntryPath(location?.pathname)) {
    return {entry:<AppFailureView code={404}/>,dispose:()=>Promise.resolve(true)};
  }
  const lifecycle = createDemoLifecycle(location,demo);
  const entry = isEmailAction
    ? <AuthActionPage intent={emailAction} {...(lifecycle ? {authAdmission:lifecycle.authAdmission} : {})}/>
    : lifecycle ? <App demoLifecycle={lifecycle} demoAuth={auth}/> : <App/>;
  return {entry,dispose:lifecycle ? lifecycle.dispose : ()=>Promise.resolve(true)};
}
