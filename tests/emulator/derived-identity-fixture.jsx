import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import '../../src/index.css';
import DiaryNarrativeCard from '../../src/features/Diary/DiaryNarrativeCard.jsx';
import Recommendations from '../../src/features/Recommendations/Recommendations.jsx';
import Goals from '../../src/features/Goals/Goals.jsx';
import Dashboard from '../../src/features/Dashboard/Dashboard.jsx';
import Mindspace from '../../src/features/Mindspace/Mindspace.jsx';
import JourneyMap from '../../src/features/SessionSchema/JourneyMap.jsx';
import SessionTable from '../../src/features/SessionSchema/SessionTable.jsx';

const uid='synthetic-owner', sessionId='synthetic-derived-session';
const source={id:'user-source-1234567890',role:'user',content:'Синтетический вопрос'};
const answer={id:'assistant-source-1234567890',sourceTurnId:source.id,role:'assistant',
 content:'Синтетический ответ',interactionMode:'coach',interaction:{
 version:'reflect.interaction.v1',intent:'plan',stage:'synthesize',clarifyingQuestion:'',
 insights:[],unknowns:[],safetyFlags:[],recommendationCandidates:[{
 title:'Проверить вариант',rationale:'Исходная идея',sourceRefs:['current-message']
 }],goalCandidates:[],sourceRefs:['current-message']}};
const recKey='r-'+answer.id+'-0';
const goal={id:'synthetic-goal',text:'Изменённая владельцем цель',type:'checklist',status:'active',
 completed:false,subItems:[{id:'step-1',text:'Наблюдать ситуацию',completed:false}],
 sessionId,sourceType:'user-accepted-ai-recommendation',sourceRecommendationKey:recKey,
 sourceAssistantMessageId:answer.id};
const view=new URLSearchParams(window.location.search).get('view');
function Fixture(){
 const [owner,setOwner]=useState(uid),[theme,setTheme]=useState('dark'),[edited,setEdited]=useState(false);
 const [destination,setDestination]=useState(null);
 const session={id:sessionId,ownerUid:uid,title:'Синтетическая тема',
 chatHistory:[edited?{...source,content:'Изменённый исходный вопрос'}:source,answer],
 ...(view==='goals'?{recommendationDecisions:{[recKey]:{status:'accepted',goalId:goal.id,
 assistantMessageId:answer.id,candidateIndex:0,title:'Проверить вариант'}}}:{})};
 const sessions=[session],goals=view==='goals'?[goal]:[];
 const shared={sessions,goals,userId:owner,replyIdentityEnabled:true};
 const onOpenSession=(...args)=>setDestination(args);
 const content={
 diary:()=> <DiaryNarrativeCard entry={{type:'session',sourceKind:'session',sourceId:sessionId,
 eventKey:'session:'+sessionId,displayAt:new Date('2026-12-12T12:00:00Z'),data:session}}
 identityContext={{sessions,userId:owner,enabled:true}} onOpenSession={onOpenSession}/>,
 recommendations:()=> <Recommendations {...shared} onOpenSession={onOpenSession}/>,
 goals:()=> <Goals {...shared} onOpenSession={onOpenSession}/>,
 dashboard:()=> <Dashboard {...shared} nowMs={Date.UTC(2026,11,12)} onOpenSession={onOpenSession}/>,
 mindspace:()=> <Mindspace {...shared}/>,
 journey:()=> <JourneyMap {...shared}/>,
 chronology:()=> <SessionTable {...shared} session={session}/>
 }[view];
 return <main className="reflect-app" data-theme={theme} style={{width:'100%',minHeight:'100vh'}}>
  <button onClick={()=>setTheme(t=>t==='dark'?'light':'dark')}>Тема</button>
  <button onClick={()=>setEdited(true)}>Изменить источник</button>
  <button onClick={()=>setOwner('other-owner')}>Сменить владельца</button>
  <output data-testid="destination">{JSON.stringify(destination)}</output>
  {content?.()}
 </main>;
}
createRoot(document.getElementById('root')).render(<Fixture/>);
