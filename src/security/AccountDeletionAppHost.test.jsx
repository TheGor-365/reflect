import React, {useState} from 'react';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import AccountDeletionAppHost from './AccountDeletionAppHost';
import {useOwnerDeletionScope} from './OwnerDeletionContext';
import {createDemoOwnerLifecycle} from './accountDeletionOwnerLifecycle';
import {createAccountDeletionRecovery} from './accountDeletionRecovery.mjs';
import {createDemoAccountDeletionTransport} from '../api/accountDeletionTransport.mjs';
import {useAuth} from '../hooks/useAuth';
import {onAuthStateChanged} from 'firebase/auth';
vi.mock('../hooks/useAuth',()=>({useAuth:vi.fn()}));
vi.mock('firebase/auth',()=>({onAuthStateChanged:vi.fn(),EmailAuthProvider:{credential:vi.fn()},reauthenticateWithCredential:vi.fn()}));
const token='synthetic-token-00000000000000000000000';
const created=[];
function Workspace({authState,deletionDemo,onOpenDeletion}){
  const scope=useOwnerDeletionScope();
  const [count,setCount]=useState(0);
  return <div data-testid="workspace">
    <p>{authState.user?.uid||'signed-out'}|{scope?'bound':'unbound'}|{count}</p>
    <button onClick={()=>setCount(n=>n+1)}>Change local state</button>
    {deletionDemo && <button onClick={onOpenDeletion}>Open deletion</button>}
  </div>;
}
function fixture(pending=false){
  const rows=new Map();
  const storage={getItem:k=>rows.get(k)??null,setItem:(k,v)=>rows.set(k,v),removeItem:k=>rows.delete(k)};
  const user={uid:'synthetic-owner',isAnonymous:true,providerData:[],getIdToken:async()=>token};
  const auth={currentUser:user};
  const recovery=createAccountDeletionRecovery({storage});
  if(pending)recovery.begin({ownerUid:user.uid,currentUid:user.uid,confirmed:true});
  const fetchImpl=vi.fn(async url=>({status:url.endsWith('/status')?200:202,json:async()=>({status:'accepted'})}));
  const locks={request:async(name,{mode},fn)=>fn({name,mode})};
  const transport=createDemoAccountDeletionTransport({enabled:true,origin:'http://127.0.0.1:3456',
    auth,recovery,fetchImpl,getLimitedUseToken:async()=>({token})});
  const lifecycle=createDemoOwnerLifecycle({enabled:true,origin:'http://127.0.0.1:3456',
    auth,storage,locks,transport,windowTarget:window,documentTarget:document,enableDeletionLane:true,
    reauthenticate:async()=>true});
  created.push(lifecycle);
  let callback,error;
  const detach=vi.fn();
  onAuthStateChanged.mockImplementation((a,cb,err)=>{callback=cb;error=err;return detach;});
  const authState={user:pending?null:user,isAuthReady:true,signedOut:false,deletionRecoveryBlocked:pending};
  useAuth.mockImplementation(()=>authState);
  const element=()=> <AccountDeletionAppHost lifecycle={lifecycle} auth={auth} Workspace={Workspace}/>;
  return {user,auth,recovery,lifecycle,fetchImpl,detach,authState,element,
    emit:principal=>callback(principal),fail:()=>error(Error('synthetic-observer'))};
}
beforeEach(()=>vi.clearAllMocks());
afterEach(async()=>{cleanup();for(const l of created.splice(0))await l.dispose();});
const observe=async(f,principal=f.user)=>{await act(async()=>{f.emit(principal);});};
test('host requires actual observed principal before admitting workspace and uses stable injected gates',async()=>{
  const f=fixture();
  render(f.element());
  expect(screen.queryByTestId('workspace')).toBeNull();
  await observe(f,{...f.user});
  expect(screen.queryByTestId('workspace')).toBeNull();
  await observe(f);
  expect(await screen.findByText('synthetic-owner|bound|0')).toBeInTheDocument();
  expect(useAuth).toHaveBeenCalledWith({deletionRecovery:f.lifecycle.recovery,authAdmission:f.lifecycle.authAdmission});
  expect(f.fetchImpl).not.toHaveBeenCalled();
});
test('host never reuses a same-UID workspace for a replacement Auth object or stale publication',async()=>{
  const f=fixture(),view=render(f.element());
  await observe(f);
  fireEvent.click(await screen.findByRole('button',{name:'Change local state'}));
  expect(screen.getByText('synthetic-owner|bound|1')).toBeInTheDocument();
  const next={...f.user};
  f.auth.currentUser=next;
  await observe(f,next);
  expect(screen.queryByTestId('workspace')).toBeNull();
  f.authState.user=next;
  view.rerender(f.element());
  expect(await screen.findByText('synthetic-owner|bound|0')).toBeInTheDocument();
  expect(f.fetchImpl).not.toHaveBeenCalled();
});
test('host opens outside workspace, cancellation preserves local state, acceptance retains one gate',async()=>{
  const f=fixture();
  render(f.element());
  await observe(f);
  fireEvent.click(await screen.findByRole('button',{name:'Change local state'}));
  fireEvent.click(screen.getByRole('button',{name:'Open deletion'}));
  expect(screen.queryByRole('button',{name:'Change local state'})).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Отмена'}));
  expect(screen.getByText('synthetic-owner|bound|1')).toBeVisible();
  expect(f.fetchImpl).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Open deletion'}));
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button',{name:'Отправить запрос на удаление'}));
  expect(await screen.findByText('Запрос принят. Завершение удаления не подтверждено.')).toBeInTheDocument();
  expect(screen.queryByTestId('workspace')).toBeNull();
  expect(f.fetchImpl).toHaveBeenCalledOnce();
});
test('fresh recovery consumes actual Auth despite suppressed useAuth publication and never dispatches automatically',async()=>{
  const f=fixture(true);
  render(f.element());
  expect(screen.queryByTestId('workspace')).toBeNull();
  expect(screen.queryByRole('button',{name:'Проверить статус запроса'})).toBeNull();
  await observe(f);
  const status=await screen.findByRole('button',{name:'Проверить статус запроса'});
  expect(f.fetchImpl).not.toHaveBeenCalled();
  fireEvent.click(status);
  expect(await screen.findByText('Запрос принят. Завершение удаления не подтверждено.')).toBeInTheDocument();
  expect(f.fetchImpl).toHaveBeenCalledOnce();
  expect(screen.queryByTestId('workspace')).toBeNull();
});
test('actual observer failure revokes workspace and global admission; unsubscribe does not auto-sign-in',async()=>{
  const f=fixture(),view=render(f.element());
  await observe(f);
  await screen.findByTestId('workspace');
  act(()=>f.fail());
  expect(screen.queryByTestId('workspace')).toBeNull();
  expect(f.lifecycle.authAdmission.recheck()).toBe(false);
  expect(f.lifecycle.getDeletionLane(f.user)).toBeUndefined();
  expect(f.fetchImpl).not.toHaveBeenCalled();
  view.unmount();
  expect(f.detach).toHaveBeenCalledOnce();
});

test('StrictMode resubscription does not dispose or recreate the entry-owned lifecycle',async()=>{
  const f=fixture(),view=render(<React.StrictMode>{f.element()}</React.StrictMode>);
  expect(onAuthStateChanged).toHaveBeenCalledTimes(2);
  expect(f.detach).toHaveBeenCalledOnce();
  expect(f.lifecycle.authAdmission.recheck()).toBe(true);
  await observe(f);
  expect(await screen.findByText('synthetic-owner|bound|0')).toBeInTheDocument();
  expect(f.fetchImpl).not.toHaveBeenCalled();
  view.unmount();
  expect(f.detach).toHaveBeenCalledTimes(2);
  expect(f.lifecycle.authAdmission.recheck()).toBe(true);
});
test('signed-out entry requires actual null observation and does not expose an owner scope',async()=>{
  const f=fixture();
  f.auth.currentUser=null;
  f.authState.user=null;
  f.authState.signedOut=true;
  render(f.element());
  expect(screen.queryByTestId('workspace')).toBeNull();
  await observe(f,null);
  expect(await screen.findByText('signed-out|unbound|0')).toBeInTheDocument();
  expect(screen.queryByRole('button',{name:'Open deletion'})).toBeNull();
  expect(f.fetchImpl).not.toHaveBeenCalled();
});
