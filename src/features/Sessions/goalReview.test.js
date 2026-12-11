import {buildGoalReviewRequest,savedGoalReviews} from './goalReview';
const goal={id:'g1',sessionId:'s1',text:'Проверить оплату',sourceType:'user-accepted-ai-recommendation',sourceRecommendationKey:'r',sourceAssistantMessageId:'a0',status:'active',successCriteria:'Деньги получены',subItems:[{id:'step',text:'Напомнить',completed:true}]};
const session={id:'s1',recommendationDecisions:{r:{status:'accepted',goalId:'g1',assistantMessageId:'a0'}},returnCheckIns:[{id:'v1',type:'return-check-in',author:'user',goalId:'g1',text:'Перевод не подтверждён'},{id:'foreign',type:'return-check-in',author:'user',goalId:'other',text:'Не передавать'}]};
test('review uses only selected linked goal and observations; refuses invalid or oversized scope',()=>{
  const result=buildGoalReviewRequest(session,[goal],'g1');
  expect(result.message).toContain('[x] Напомнить');
  expect(result.message).toContain('Перевод не подтверждён');
  expect(result.message).not.toContain('Не передавать');
  expect(result.goalReview.goalId).toBe('g1');
  expect(()=>buildGoalReviewRequest(session,[{...goal,sessionId:'foreign'}],'g1')).toThrow();
  expect(()=>buildGoalReviewRequest(session,[goal],'g1','я'.repeat(1200))).toThrow(/ёмкость/);
});
test('only unambiguous saved command/answer pairs project',()=>{
  const review=buildGoalReviewRequest(session,[goal],'g1');
  const user={role:'user',id:'u1',content:review.message,goalReview:review.goalReview};
  const assistant={role:'assistant',id:'a1',sourceTurnId:'u1',content:'Оценка, не факт'};
  expect(savedGoalReviews({...session,chatHistory:[user,assistant]},[goal])).toMatchObject([{id:'a1',goalId:'g1'}]);
  expect(savedGoalReviews({...session,chatHistory:[user,assistant,assistant]},[goal])).toEqual([]);
  expect(savedGoalReviews({...session,chatHistory:[user,assistant]},[])).toEqual([]);
});
