import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({listen:vi.fn(), read:vi.fn()}));
vi.mock('firebase/firestore',()=>({
  doc:(_db,...parts)=>({path:parts.join('/')}),
  onSnapshot:f.listen
}));
vi.mock('../firebase/config',()=>({db:{},appId:'reflect-8fdc8'}));
vi.mock('../api/sessionDirectoryService',()=>({readSessionDirectory:f.read}));
import {subscribeSessionDirectory} from './sessionDirectorySubscription';
const root='artifacts/reflect-8fdc8/users/alice/';
const revision=root+'sessionDirectoryControl/revision';
const server={fromCache:false,hasPendingWrites:false};
const snapshot=(id,fields,metadata=server)=>({id,metadata,exists:()=>fields!==null,data:()=>fields});
const listeners=[];
let abort,states,stop;
const find=path=>listeners.filter(l=>l.path===path).at(-1);
const latest=()=>states.mock.calls.at(-1)?.[0];
const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
const signal=(value,metadata=server)=>find(revision).next(snapshot('revision',value,metadata));
const row=(id,fields,metadata=server)=>find(root+'sessions/'+id).next(snapshot(id,fields,metadata));
beforeEach(()=>{
  vi.resetAllMocks();listeners.length=0;
  f.listen.mockImplementation((ref,options,next,error)=>{
    const listener={path:ref.path,options,next,error,stop:vi.fn()};
    listeners.push(listener);return listener.stop;
  });
  f.read.mockResolvedValue([]);
  abort=new AbortController();states=vi.fn();
  stop=undefined;
});
afterEach(()=>{stop?.();abort.abort();vi.useRealTimers();});
function start(){
  stop=subscribeSessionDirectory('alice',{signal:abort.signal,assertCurrent:()=>{},onState:states});
}
describe('guarded directory live subscription',()=>{
  it('waits for server revision and never reads a collection or exposes cached rows',async()=>{
    f.read.mockResolvedValue(['s1','s2']);start();
    expect(listeners.map(l=>l.path)).toEqual([revision]);
    signal(null,{fromCache:true,hasPendingWrites:false});
    expect(f.read).not.toHaveBeenCalled();
    expect(latest()).toEqual({data:[],loading:true,error:null});
    signal(null);await flush();
    expect(f.read).toHaveBeenCalledOnce();
    expect(listeners.map(l=>l.path)).toEqual([revision,root+'sessions/s1',root+'sessions/s2']);
    row('s1',{title:'cached'},{fromCache:true,hasPendingWrites:false});
    row('s2',{title:'two'});
    expect(latest()).toEqual({data:[],loading:true,error:null});
    row('s1',{title:'one'});
    expect(latest()).toEqual({data:[{id:'s1',title:'one'},{id:'s2',title:'two'}],loading:false,error:null});
    row('s1',{title:'edited'});
    expect(latest().data[0].title).toBe('edited');
    signal(null);await flush();
    expect(f.read).toHaveBeenCalledOnce();
  });
  it('bounds cache-first revision confirmation without a directory request or cached data',async()=>{
    vi.useFakeTimers();start();
    signal({version:1},{fromCache:true,hasPendingWrites:false});
    expect(latest()).toEqual({data:[],loading:true,error:null});
    await vi.advanceTimersByTimeAsync(29999);
    expect(latest().error).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(latest()).toMatchObject({data:[],loading:false,error:expect.any(String)});
    expect(f.read).not.toHaveBeenCalled();
    signal({version:1});await flush();
    expect(latest()).toEqual({data:[],loading:false,error:null});
  });
  it('bounds initial row confirmation without publishing cache, partial rows or retry',async()=>{
    vi.useFakeTimers();
    f.read.mockResolvedValue(['s1','s2']);start();signal({version:1});await flush();
    const first=find(root+'sessions/s1'),second=find(root+'sessions/s2');
    row('s1',{title:'confirmed'});
    second.next({...snapshot('s2',{title:'cached'},{fromCache:true,hasPendingWrites:false}),
      data:()=>{throw Error('never inspect cache');}});
    expect(latest()).toEqual({data:[],loading:true,error:null});
    await vi.advanceTimersByTimeAsync(30000);
    expect(latest()).toMatchObject({data:[],loading:false,error:expect.any(String)});
    expect(first.stop).toHaveBeenCalledOnce();expect(second.stop).toHaveBeenCalledOnce();
    second.next(snapshot('s2',{title:'late'}));signal({version:1});await flush();
    expect(f.read).toHaveBeenCalledOnce();expect(latest().data).toEqual([]);
  });
  it.each([false,true])('preserves a suspended owner workspace on local pending revision (cache=%s)',async fromCache=>{
    f.read.mockResolvedValueOnce(['old']).mockResolvedValueOnce(['new','old']);
    start();signal({version:1});await flush();row('old',{title:'old'});
    const first=find(root+'sessions/old');
    signal({version:2},{fromCache,hasPendingWrites:true});
    expect(first.stop).toHaveBeenCalledOnce();
    expect(latest()).toEqual({data:[],loading:true,error:null,directoryRefreshing:true});
    expect(f.read).toHaveBeenCalledOnce();
    signal({version:2});await flush();
    row('old',{title:'cache'},{fromCache:true,hasPendingWrites:false});
    row('new',{title:'new'});
    expect(latest()).toEqual({data:[],loading:true,error:null,directoryRefreshing:true});
    row('old',{title:'fresh'});
    expect(latest()).toEqual({data:[{id:'new',title:'new'},{id:'old',title:'fresh'}],loading:false,error:null});
  });
  it('confirmed row going offline immediately fails closed',async()=>{
    f.read.mockResolvedValue(['s1']);start();signal({version:1});await flush();
    row('s1',{title:'private'});
    row('s1',{title:'cache'},{fromCache:true,hasPendingWrites:false});
    expect(latest()).toMatchObject({data:[],loading:false,error:expect.any(String)});
    expect(latest().directoryRefreshing).toBeUndefined();
    row('s1',{title:'fresh'});
    expect(latest()).toEqual({data:[{id:'s1',title:'fresh'}],loading:false,error:null});
  });
  it('invalidates old listeners on create/delete and ignores late callbacks',async()=>{
    f.read.mockResolvedValueOnce(['old']).mockResolvedValueOnce(['new','old']).mockResolvedValueOnce(['new']);
    start();signal({version:1});await flush();row('old',{title:'old'});
    const first=find(root+'sessions/old');
    signal({version:2});await flush();
    expect(first.stop).toHaveBeenCalledOnce();expect(latest().data).toEqual([]);
    first.next(snapshot('old',{title:'late'}));
    row('new',{title:'new'});row('old',{title:'old'});
    expect(latest().data.map(x=>x.id)).toEqual(['new','old']);
    signal({version:3});await flush();row('new',{title:'new'});
    expect(latest().data.map(x=>x.id)).toEqual(['new']);
    expect(f.read).toHaveBeenCalledTimes(3);
  });
  it('coalesces revisions while discovery is pending; never delivers stale response',async()=>{
    let settle;
    f.read.mockImplementationOnce(()=>new Promise(resolve=>{settle=resolve;})).mockResolvedValueOnce(['latest']);
    start();signal({version:1});await flush();
    const first=f.read.mock.calls[0][1].signal;
    signal({version:2});signal({version:3});await flush();
    expect(first.aborted).toBe(true);expect(f.read).toHaveBeenCalledOnce();
    settle(['stale']);await flush();
    expect(f.read).toHaveBeenCalledTimes(2);
    expect(find(root+'sessions/stale')).toBeUndefined();
    row('latest',{title:'current'});
    expect(latest().data.map(x=>x.id)).toEqual(['latest']);
  });
  it('fails closed on permission denial and does not silently fall back or retry',async()=>{
    f.read.mockResolvedValue(['s1']);start();signal({version:1});await flush();
    row('s1',{title:'private'});find(root+'sessions/s1').error({code:'permission-denied'});
    expect(latest()).toMatchObject({data:[],loading:false,error:expect.any(String)});
    expect(find(root+'sessions/s1').stop).toHaveBeenCalledOnce();
    signal({version:1});await flush();
    expect(f.read).toHaveBeenCalledOnce();
  });
  it('clears on offline signal, reconnects at same confirmed revision, and detaches on abort',async()=>{
    f.read.mockResolvedValue(['s1']);start();signal({version:1});await flush();row('s1',{title:'one'});
    signal({version:1},{fromCache:true,hasPendingWrites:false});
    expect(latest()).toMatchObject({data:[],error:expect.any(String)});
    signal({version:1});await flush();row('s1',{title:'one'});
    expect(f.read).toHaveBeenCalledTimes(2);expect(latest().data).toHaveLength(1);
    const last=find(root+'sessions/s1');abort.abort();
    expect(last.stop).toHaveBeenCalledOnce();expect(find(revision).stop).toHaveBeenCalledOnce();
    const count=states.mock.calls.length;last.next(snapshot('s1',{title:'late'}));
    expect(states).toHaveBeenCalledTimes(count);
  });
  it('rejects malformed/regressed revisions and foreign or missing documents',async()=>{
    f.read.mockResolvedValue(['s1']);start();signal({version:'1'});await flush();
    expect(f.read).not.toHaveBeenCalled();
    signal({version:3});await flush();row('s1',{ownerUid:'other'});
    expect(latest()).toMatchObject({data:[],error:expect.any(String)});
    signal({version:2});await flush();expect(f.read).toHaveBeenCalledOnce();
    signal({version:4});await flush();row('s1',null);
    expect(latest()).toMatchObject({data:[],error:expect.any(String)});
  });
});
