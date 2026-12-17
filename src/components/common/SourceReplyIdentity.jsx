import React,{useState} from 'react';
import { useOwnerDeletionScope } from '../../security/OwnerDeletionContext';
import useSessionReplyIdentities from '../../features/Sessions/useSessionReplyIdentities';
import AIReplyIdentity from './AIReplyIdentity';
import ReflectContentIcon,{MODE_CAPTIONS} from './ReflectContentIcon';
import SmoothDisclosure from './SmoothDisclosure';
import ReflectSelect from '../ReflectSelect';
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

// Count only server-verified identities, never stored preferences or guessed
// roles. Instructor is a task role, not the coach conversational method.
const GROUPS=Object.freeze(['reflection','support','coach','companion','analytic','goal-instructor']);
const groupCaption=group=>group==='goal-instructor'?'Инструктор цели':MODE_CAPTIONS[group];
function verifiedGroup(result){
  if(result?.state!=='verified')return null;
  const identity=result.identity;
  if(identity?.taskRole==='goal-instructor')return 'goal-instructor';
  return identity?.taskRole==='conversation'&&GROUPS.slice(0,-1).includes(identity.method)?identity.method:null;
}
const PAGE=8;
function SavedReplyHistory({session,userId,enabled}){
  const ownerScope=useOwnerDeletionScope();
  const history=session.chatHistory;
  const checks=useSessionReplyIdentities({userId,sessionId:session.id,history,ownerScope,enabled,autoVerify:false});
  const [filter,setFilter]=useState('all'),[limit,setLimit]=useState(PAGE);
  const answers=history.filter(t=>t?.role==='assistant'&&typeof t.content==='string'&&t.content.trim());
  const last=answers.at(-1);
  if(!last)return null;
  const rows=answers.map((answer,index)=>{
    const result=checks.forReply(answer.id);
    return {answer,index,result,group:verifiedGroup(result)};
  });
  const verified=rows.filter(row=>row.group).length;
  const previous=rows.slice(0,-1).reverse();
  const options=[['all','Все предыдущие ответы'],['unknown','Не подтверждены'],
    ...GROUPS.filter(group=>previous.some(row=>row.group===group)).map(group=>[group,groupCaption(group)])];
  const selected=options.some(([value])=>value===filter)?filter:'all';
  const visible=previous.filter(row=>selected==='all'||(selected==='unknown'?!row.group:row.group===selected));
  const renderAnswer=row=><AIReplyIdentity message={row.answer} sourceOnly
    instructor={row.answer.goalInstructorVersion==='reflect.goal-instructor.v1'}
    verification={row.result} onVerify={()=>checks.request(row.answer.id)}/>;
  return <div className="reflect-session-source-identity">
    <p className="reflect-session-last-identity"><ReflectContentIcon kind="session" size={16}/>
      <span>Последний сохранённый ответ (не режим всего сеанса)</span></p>
    {renderAnswer(rows.at(-1))}
    {answers.length>1&&<SmoothDisclosure label={`Режимы ответов: подтверждено ${verified} из ${answers.length}`}
      iconKind="history" className="reflect-reply-history">
      <p>Проверяются только выбранные ответы. Не подтверждено: {answers.length-verified}.</p>
      {GROUPS.filter(group=>rows.some(row=>row.group===group)).map(group=>
        <p className="reflect-session-last-identity" key={group}>
          <ReflectContentIcon kind={group==='goal-instructor'?'coach':group} size={16}/>
          <span>{groupCaption(group)}: {rows.filter(row=>row.group===group).length}</span>
        </p>)}
      <ReflectSelect label="Предыдущие ответы" ariaLabel="Фильтр предыдущих ответов"
        options={options} value={selected} onChange={value=>{setFilter(value);setLimit(PAGE);}}/>
      {visible.slice(0,limit).map(row=><div key={row.index} className="reflect-reply-history-entry">
        <p>Ответ {row.index+1} из {answers.length}</p>
        {renderAnswer(row)}
      </div>)}
      {!visible.length&&<p>Нет предыдущих ответов в этой категории.</p>}
      {visible.length>limit&&<button type="button" className="reflect-detail-source-link"
        onClick={()=>setLimit(n=>n+PAGE)}>Показать ещё ответы</button>}
    </SmoothDisclosure>}
  </div>;
}

/** Never relabel the whole session with the last answer. The local history
 * projection is bounded and scoped to a unique owner-loaded session. */
export function LastSavedSourceIdentity({sessions,sessionId,userId,enabled}){
  const matches=(Array.isArray(sessions)?sessions:[]).filter(s=>s?.id===sessionId);
  const session=matches.length===1?matches[0]:null;
  const history=Array.isArray(session?.chatHistory)?session.chatHistory:[];
  if(!history.some(t=>t?.role==='assistant'&&typeof t.content==='string'&&t.content.trim()))return null;
  if(!userId||(session.ownerUid!==undefined&&session.ownerUid!==userId)||history.length>1000)
    return <p className="reflect-session-last-identity"><ReflectContentIcon kind="information" size={16}/>
      <span>Режимы ответов не подтверждены</span></p>;
  return <SavedReplyHistory key={JSON.stringify([userId,sessionId])} session={session} userId={userId} enabled={enabled}/>;
}
