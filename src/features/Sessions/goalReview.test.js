import {buildGoalReviewRequest,savedGoalReviews,projectGoalAssessment} from './goalReview';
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

test('assessment resolves stable owner report identity, not array order or foreign goal',()=>{
  const recordedAt=new Date('2026-12-11T10:00:00Z');
  const visit={...session.returnCheckIns[0],recordedAtClient:recordedAt};
  const answer={goalInstructorVersion:'reflect.goal-instructor.v1',interaction:{unknowns:['Проверка нужна'],goalAssessment:{
    version:'reflect.goal-assessment.v1',criterionStatus:'owner-reported-not-met',outcome:'Владелец сообщил о результате',
    nextAction:'Проверить счёт',evidenceRefs:['observation-1'],sources:[{ref:'observation-1',recordId:'v1',recordedAt:recordedAt.toISOString()}]}}};
  const project=visits=>projectGoalAssessment(answer,{...session,returnCheckIns:visits},'g1');
  expect(project([session.returnCheckIns[1],visit])).toMatchObject({availableSources:1,unavailableSources:0});
  for(const visits of [[],[{...visit,goalId:'other'}],[visit,visit],[{...visit,recordedAtClient:new Date(0)}]]) {
    expect(project(visits)).toMatchObject({availableSources:0,unavailableSources:1});
  }
  expect(projectGoalAssessment({...answer,goalInstructorVersion:undefined},session,'g1')).toBeNull();
});
