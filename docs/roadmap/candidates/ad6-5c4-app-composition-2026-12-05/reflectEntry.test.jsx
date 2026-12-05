import React from 'react';
import { createReflectEntry } from './reflectEntry';
import App from './App';
import AuthActionPage from './components/auth/AuthActionPage';
import AppFailureView from './components/common/AppFailureView';
import { createAccountDeletionRecovery } from './security/accountDeletionRecovery.mjs';

const sdk=vi.hoisted(()=>({auth:{app:{options:{projectId:'demo-reflect-auth-qa',apiKey:'demo-key'}},
  emulatorConfig:{host:'127.0.0.1',port:9099},currentUser:null}}));
vi.mock('./firebase/config',()=>({auth:sdk.auth}));
vi.mock('./App',()=>({default:()=>null}));
vi.mock('./components/auth/AuthActionPage',()=>({default:()=>null}));
vi.mock('./components/common/AppFailureView',()=>({default:()=>null}));
const token='synthetic-token-00000000000000000000000';
function fixture(pathname='/'){
  const rows=new Map();
  const storage={get length(){return rows.size;},key:i=>[...rows.keys()][i]??null,
    getItem:k=>rows.get(k)??null,setItem:(k,v)=>rows.set(k,v),removeItem:k=>rows.delete(k)};
  const auth=sdk.auth;
  auth.app.options.projectId='demo-reflect-auth-qa';
  auth.emulatorConfig={host:'127.0.0.1',port:9099};
  auth.currentUser={uid:'synthetic-owner',isAnonymous:true,providerData:[],getIdToken:async()=>token};
  const location={pathname,hostname:'127.0.0.1',search:'?mode=verifyEmail&oobCode=synthetic-code&apiKey=demo-key'};
  const history={state:null,replaceState:vi.fn()};
  const demo={enabled:true,origin:'http://127.0.0.1:3456',storage,
    locks:{request:async(name,{mode},fn)=>fn({name,mode})},
    fetchImpl:vi.fn(async()=>({status:202,json:async()=>({status:'accepted'})})),
    getLimitedUseToken:vi.fn(async()=>({token})),windowTarget:window,documentTarget:document};
  return {auth,location,history,demo,recovery:createAccountDeletionRecovery({storage})};
}
test('entry default and explicit disabled retain original App without capability',()=>{
  const f=fixture();
  expect(createReflectEntry(f).entry.type).toBe(App);
  const normal=createReflectEntry({location:f.location,history:f.history});
  expect(normal.entry.props).toEqual({});
  const disabled=createReflectEntry({...f,demo:{enabled:false}});
  expect(disabled.entry.props).toEqual({});
  expect(f.demo.fetchImpl).not.toHaveBeenCalled();
  return createReflectEntry({location:f.location,history:f.history}).dispose();
});
test('entry refuses non-loopback or non-emulator demo',()=>{
  const f=fixture();
  expect(()=>createReflectEntry({...f,location:{...f.location,hostname:'example.test'}})).toThrow();
  f.auth.app.options.projectId='not-demo';
  expect(()=>createReflectEntry(f)).toThrow();
  f.auth.app.options.projectId='demo-reflect-auth-qa';
  f.auth.emulatorConfig=null;
  expect(()=>createReflectEntry(f)).toThrow();
  expect(f.demo.fetchImpl).not.toHaveBeenCalled();
});
test('unknown path does not create an account lifecycle',()=>{
  const f=fixture('/invalid-route');
  f.auth.emulatorConfig=null;
  const root=createReflectEntry(f);
  expect(root.entry.type).toBe(AppFailureView);
  expect(root.entry.props.code).toBe(404);
  expect(f.demo.fetchImpl).not.toHaveBeenCalled();
});
test('explicit entry composes retained lane with configured Auth and real guest reauth helper',async()=>{
  const f=fixture();
  const root=createReflectEntry(f);
  const {demoLifecycle:l,demoAuth}=root.entry.props;
  expect(demoAuth).toBe(f.auth);
  try {
    expect(l.getSnapshot().status).toBe('pending');
    await l.observe(f.auth.currentUser);
    expect(l.getSnapshot().status).toBe('ready');
    expect(f.demo.fetchImpl).not.toHaveBeenCalled();
    const lane=l.getDeletionLane(f.auth.currentUser);
    const denied=await lane.run('start',{ownerUid:f.auth.currentUser.uid,confirmed:true,password:'not-for-guest'});
    expect(denied.outcome).toBe('attention');
    expect(f.demo.fetchImpl).not.toHaveBeenCalled();
    expect(await lane.run('start',{ownerUid:f.auth.currentUser.uid,confirmed:true,password:''}))
      .toMatchObject({outcome:'accepted',status:'accepted'});
    expect(f.demo.fetchImpl).toHaveBeenCalledOnce();
    expect(f.recovery.inspect(f.auth.currentUser.uid).status).toBe('accepted');
  } finally {await root.dispose();}
});
test('external action scrub happens before bound route and pending recovery denies global Auth',async()=>{
  const f=fixture('/auth/action');
  f.recovery.begin({ownerUid:f.auth.currentUser.uid,currentUid:f.auth.currentUser.uid,confirmed:true});
  const root=createReflectEntry(f);
  try{
    expect(f.history.replaceState).toHaveBeenCalledExactlyOnceWith(null,'','/auth/action');
    expect(root.entry.type).toBe(AuthActionPage);
    expect(root.entry.props.intent.valid).toBe(true);
    expect(root.entry.props.authAdmission.recheck()).toBe(false);
    expect(f.demo.fetchImpl).not.toHaveBeenCalled();
    const legacy=createReflectEntry({location:f.location,history:f.history});
    expect(legacy.entry.props.authAdmission).toBeUndefined();
  }finally{await root.dispose();}
});
