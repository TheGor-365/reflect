import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { useAuth } from '../hooks/useAuth';
import { OwnerDeletionBoundary } from './OwnerDeletionContext';
import AccountDeletionRecoveryGate from '../components/modals/AccountDeletionRecoveryGate';
import Loader from '../components/common/Loader';
import AppFailureView from '../components/common/AppFailureView';

// The lifecycle belongs to the explicit entry owner, not to a StrictMode
// effect. Subscribe to actual Auth independently of the publication-filtered
// useAuth.user, which intentionally becomes null during recovery.
export default function AccountDeletionAppHost({lifecycle,auth,Workspace}) {
  const failed = useRef(false);
  const [observed,setObserved] = useState({principal:undefined,epoch:0});
  const [request,setRequest] = useState(null);
  const subscribe = useCallback(notify=>{
    if (failed.current) return ()=>{};
    return lifecycle.subscribe(notify);
  },[lifecycle]);
  const snapshot = useSyncExternalStore(subscribe,lifecycle.getSnapshot,lifecycle.getSnapshot);
  const authState = useAuth({deletionRecovery:lifecycle.recovery,authAdmission:lifecycle.authAdmission});

  useEffect(()=>{
    if (failed.current) return undefined;
    let alive = true;
    const fail = ()=>{
      if (!alive || failed.current) return;
      failed.current = true;
      setRequest(null);
      setObserved(previous=>({principal:undefined,epoch:previous.epoch+1,failed:true}));
      // Revokes both ordinary and retained capabilities on observer failure.
      // Disposal only establishes local retirement, never remote completion.
      void lifecycle.dispose();
    };
    let detach;
    try {
      detach = onAuthStateChanged(auth,principal=>{
        if (!alive || failed.current || auth.currentUser !== principal) return;
        try { void lifecycle.observe(principal).catch(fail); }
        catch { fail(); return; }
        setObserved(previous=>previous.principal===principal ? previous :
          {principal,epoch:previous.epoch+1});
        setRequest(previous=>previous?.principal===principal ? previous : null);
      },fail);
      if (typeof detach !== 'function') fail();
    } catch { fail(); }
    return ()=>{alive=false;if(typeof detach==='function')detach();};
  },[auth,lifecycle]);

  const principal = observed.principal;
  const actual = principal !== undefined && auth.currentUser === principal ? principal : undefined;
  const ready = !observed.failed && !authState.deletionRecoveryBlocked &&
    snapshot.status==='ready' && !!actual && authState.isAuthReady && authState.user===actual;
  const signedOut = !observed.failed && !authState.deletionRecoveryBlocked &&
    snapshot.status==='signed-out' && actual===null && authState.isAuthReady &&
    authState.user===null && authState.signedOut;
  const lane = actual ? lifecycle.getDeletionLane(actual) : undefined;
  const demo = useMemo(()=>ready && lane ? Object.freeze({
    enabled:true,auth,recovery:lifecycle.recovery,lane
  }) : undefined,[ready,lane,auth,lifecycle]);
  const requested = !!lane && request?.principal===actual && request?.lane===lane;
  const quarantined = snapshot.status==='attention' || authState.deletionRecoveryBlocked;
  const openDeletion = ()=>{
    if (!ready || !lane || auth.currentUser!==actual || !lifecycle.recheck() ||
        lifecycle.getSnapshot().status!=='ready' || lifecycle.getDeletionLane(actual)!==lane) return;
    setRequest({principal:actual,lane});
  };
  const theme = document.documentElement.dataset.reflectTheme==='light' ? 'light' : 'dark';

  if (observed.failed) return <AppFailureView code={503} message="Ошибка проверки авторизации. Повторите попытку позже."/>;
  return <>
    {ready ? <div hidden={requested} inert={requested ? '' : undefined} aria-hidden={requested ? true : undefined}>
      <OwnerDeletionBoundary scope={snapshot.scope} ownerUid={actual.uid}>
        <Workspace key={observed.epoch} authState={authState} deletionDemo={demo}
          onOpenDeletion={openDeletion} deletionRequested={requested}/>
      </OwnerDeletionBoundary>
    </div> : signedOut ? <Workspace key={observed.epoch} authState={authState}/> :
      quarantined ? (snapshot.status==='attention' ? null :
        <div role="status">Доступ приостановлен. Завершение удаления не подтверждено.</div>) :
      authState.isAuthReady && authState.authError && !authState.user ?
        <AppFailureView code={503} message={authState.authError}/> : <Loader/>}
    {(requested || snapshot.status==='attention') &&
      <div className="reflect-app" data-theme={theme}>
        <div className="reflect-auth-overlay">
          <AccountDeletionRecoveryGate lifecycle={lifecycle} auth={auth}
            principal={actual} requested={requested} onBack={()=>setRequest(null)}/>
        </div>
      </div>}
  </>;
}
