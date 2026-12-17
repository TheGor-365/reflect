import { beforeEach, describe, expect, it, vi } from 'vitest';
import { doc, runTransaction } from 'firebase/firestore';
import { saveHypothesisReview } from './hypothesisReviews';
import { hypothesisReviewKey, validateHypothesisReview,
  HYPOTHESIS_GRADES } from './hypothesisReviewModel';

vi.mock('../../firebase/config',()=>({db:{},appId:'reflect-8fdc8'}));
vi.mock('firebase/firestore',()=>({
  doc:vi.fn((_db,root,collection,id)=>({path:`${root}/${collection}/${id}`})),
  runTransaction:vi.fn(),
  serverTimestamp:vi.fn(()=>({serverTime:true}))
}));
const user={role:'user',id:'user-123456',content:'Боюсь, что меня неправильно поймут'};
const assistant={role:'assistant',id:'assistant-654321',interaction:{
  version:'reflect.interaction.v1',insights:[
    'Возможно, вы ждёте идеального результата.',
    'Возможно, здесь важнее потребность в отдыхе.'
  ]
}};
const opts={userId:'owner-A',sessionId:'session-1',
  assistantMessageId:'assistant-654321',hypothesisIndex:0,grade:0,
  comment:'Нет, причина в другом'};
let session,writes;
beforeEach(()=>{
  vi.clearAllMocks();
  session={chatHistory:[user,assistant]};
  writes=[];
  runTransaction.mockImplementation(async (_db,fn)=>{
    const tx={
      get:vi.fn(async()=>({exists:()=>session!==null,data:()=>session})),
      update:vi.fn((ref,patch)=>{
        session={...session,...patch};
        writes.push({path:ref.path,patch});
      })
    };
    return fn(tx);
  });
});
describe('owner-scoped user feedback on unverified AI hypothesis',()=>{
  it('writes once on explicit action to correct owner session and source',async()=>{
    const result=await saveHypothesisReview(opts);
    expect(result).toEqual(expect.objectContaining({
      grade:0,comment:'Нет, причина в другом',
      assistantMessageId:'assistant-654321',hypothesisIndex:0
    }));
    expect(writes).toHaveLength(1);
    expect(writes[0].path)
      .toBe('artifacts/reflect-8fdc8/users/owner-A/sessions/session-1');
    expect(session.hypothesisReviews['h-assistant-654321-0'].grade).toBe(0);
    expect(doc).toHaveBeenCalledTimes(1);
    await saveHypothesisReview(opts);
    expect(writes).toHaveLength(1);
  });
  it('separately persists edited second hypothesis without replacing first',async()=>{
    await saveHypothesisReview(opts);
    await saveHypothesisReview({...opts,hypothesisIndex:1,grade:4,
      comment:'Да, это очень похоже'});
    expect(writes).toHaveLength(2);
    expect(Object.keys(session.hypothesisReviews)).toEqual([
      'h-assistant-654321-0','h-assistant-654321-1'
    ]);
    expect(session.hypothesisReviews['h-assistant-654321-1'].grade).toBe(4);
    expect(HYPOTHESIS_GRADES[4]).toBe('Очень точно');
  });
  it('never writes when feedback refers to wrong owner, unsaved or nonexistent turn',async()=>{
    for(const param of [
      {...opts,userId:'../another'},
      {...opts,sessionId:'session/other'},
      {...opts,assistantMessageId:'assistant-not-present'},
      {...opts,hypothesisIndex:2},
      {...opts,grade:8},
      {...opts,comment:'x'.repeat(501)}
    ])await expect(saveHypothesisReview(param)).rejects.toThrow();
    session=null;
    await expect(saveHypothesisReview(opts)).rejects.toThrow(/не сохранён/);
    expect(writes).toHaveLength(0);
  });
  it('accepts negative feedback, avoids interpretation as an AI accuracy probability',()=>{
    expect(validateHypothesisReview({grade:0,comment:''}))
      .toEqual({grade:0,comment:''});
    expect(hypothesisReviewKey('assistant-654321',1))
      .toBe('h-assistant-654321-1');
    expect(HYPOTHESIS_GRADES).toHaveLength(5);
  });
});


it('M5c v2 explicit owner review retains same trusted assistant source',async()=>{
  session.chatHistory[1].interaction.version='reflect.interaction.v2';
  const result=await saveHypothesisReview(opts);
  expect(result.assistantMessageId).toBe('assistant-654321');
  expect(writes).toHaveLength(1);
  expect(session.hypothesisReviews['h-assistant-654321-0'].grade).toBe(0);
});

describe('C1 hypothesis review admission', () => {
  it('rejects closed admission before starting a transaction', async () => {
    await expect(saveHypothesisReview({...opts, assertCurrent:()=>{
      throw Error('account-admission-blocked');
    }})).rejects.toThrow('account-admission-blocked');
    expect(runTransaction).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });
  it('rejects after the session read before staging a review', async () => {
    let open=true;
    const assertCurrent=()=>{if(!open)throw Error('account-admission-blocked');};
    const tx={get:vi.fn(async()=>{
      open=false;return {exists:()=>true,data:()=>session};
    }),update:vi.fn()};
    runTransaction.mockImplementationOnce(async (_db,fn)=>fn(tx));
    await expect(saveHypothesisReview({...opts,assertCurrent}))
      .rejects.toThrow('account-admission-blocked');
    expect(tx.update).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });
  it('rechecks admission at every SDK transaction retry', async () => {
    let open=true;
    const assertCurrent=()=>{if(!open)throw Error('account-admission-blocked');};
    const first={get:vi.fn(async()=>({exists:()=>true,data:()=>session})),update:vi.fn()};
    const second={get:vi.fn(),update:vi.fn()};
    runTransaction.mockImplementationOnce(async (_db,fn)=>{
      await fn(first);open=false;return fn(second);
    });
    await expect(saveHypothesisReview({...opts,assertCurrent}))
      .rejects.toThrow('account-admission-blocked');
    expect(first.update).toHaveBeenCalledOnce();
    expect(second.get).not.toHaveBeenCalled();
    expect(second.update).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });
});
