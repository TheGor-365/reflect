import React from 'react';
import { useOwnerDeletionScope } from '../../security/OwnerDeletionContext';
import useSessionReplyIdentities from '../../features/Sessions/useSessionReplyIdentities';
import AIReplyIdentity from './AIReplyIdentity';
import ReflectContentIcon from './ReflectContentIcon';
import { acceptedReviewGoal } from '../../features/Sessions/goalReview';

// Resolve only owner-loaded canonical sources, never a copied identity
// or today's preferences. A linked goal must still have its accepted decision.
export function resolveReplySource(sessions,userId,sessionId,answerId,expectedText,goal,expectedSourceTurnId){
  if(!userId||typeof sessionId!=='string'||!sessionId||typeof answerId!=='string'||!answerId)return null;
  const matches=(Array.isArray(sessions)?sessions:[]).filter(s=>s?.id===sessionId);
  if(matches.length!==1)return null;
  const session=matches[0];
  if(session.ownerUid!==undefined&&session.ownerUid!==userId)return null;
  if(goal&&(!acceptedReviewGoal(session,[goal],goal.id,true)||goal.sourceAssistantMessageId!==answerId))return null;
  const history=Array.isArray(session.chatHistory)?session.chatHistory:[];
  if(history.length>1000)return null;
  const answers=history.filter(t=>t?.id===answerId);
  if(answers.length!==1||answers[0].role!=='assistant'||typeof answers[0].content!=='string'||
     !answers[0].content.trim()||(expectedText!==undefined&&answers[0].content!==expectedText))return null;
  const answer=answers[0];
  if(expectedSourceTurnId!==undefined&&answer.sourceTurnId!==expectedSourceTurnId)return null;
  const sources=history.filter(t=>t?.id===answer.sourceTurnId&&typeof answer.sourceTurnId==='string');
  if(sources.length!==1||sources[0].role!=='user'||history.indexOf(sources[0])>=history.indexOf(answer))return null;
  return {session,answer};
}

export default function SourceReplyIdentity({sessions,userId,sessionId,answerId,expectedText,goal,expectedSourceTurnId,enabled=false}){
  const ownerScope=useOwnerDeletionScope();
  const source=resolveReplySource(sessions,userId,sessionId,answerId,expectedText,goal,expectedSourceTurnId);
  const check=useSessionReplyIdentities({userId,sessionId:source?.session.id,history:source?.session.chatHistory,
    ownerScope,enabled:Boolean(enabled&&source),autoVerify:false});
  if(!source)return <p className="reflect-session-last-identity">
    <ReflectContentIcon kind="information" size={16}/><span>Исходный ответ: сведения не подтверждены</span>
  </p>;
  return <AIReplyIdentity message={source.answer} sourceOnly
    instructor={source.answer.goalInstructorVersion==='reflect.goal-instructor.v1'}
    verification={check.forReply(source.answer.id)} onVerify={()=>check.request(source.answer.id)}/>;
}

/** Current goal text remains the owner's record, not the model reply. */
export function LinkedGoalReplyIdentity({goals,goalId,...context}){
  const matches=(Array.isArray(goals)?goals:[]).filter(goal=>goal?.id===goalId);
  const goal=matches.length===1?matches[0]:null;
  if(goal?.sourceType!=='user-accepted-ai-recommendation')return null;
  return <SourceReplyIdentity {...context} sessionId={goal.sessionId}
    answerId={goal.sourceAssistantMessageId} goal={goal}/>;
}

/** The session may contain mixed authors and modes. Never label its
 * entire history with the latest answer's settings. */
export function LastSavedSourceIdentity({sessions,sessionId,userId,enabled}){
  const matches=(Array.isArray(sessions)?sessions:[]).filter(s=>s?.id===sessionId);
  const history=matches.length===1&&Array.isArray(matches[0].chatHistory)?matches[0].chatHistory:[];
  const last=history.length<=1000?history.findLast(t=>t?.role==='assistant'&&typeof t.content==='string'&&t.content.trim()):null;
  if(!last)return null;
  return <div className="reflect-session-source-identity">
    <p className="reflect-session-last-identity"><ReflectContentIcon kind="session" size={16}/>
      <span>Последний сохранённый ответ (не режим всего сеанса)</span></p>
    <SourceReplyIdentity sessions={sessions} sessionId={sessionId} userId={userId} enabled={enabled}
      answerId={last.id} expectedText={last.content}/>
  </div>;
}
