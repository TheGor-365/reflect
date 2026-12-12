import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import '../../src/index.css';
import SessionLibrary from '../../src/features/Sessions/SessionLibrary.jsx';
const user=suffix=>({id:'user-source-'+suffix,role:'user',content:'Синтетический вопрос'});
const answer=(suffix,mode)=>({id:'assistant-source-'+suffix,role:'assistant',sourceTurnId:user(suffix).id,
 content:'Синтетический ответ '+suffix,interactionMode:mode,interaction:{version:'reflect.interaction.v1'}});
const old=answer('1234567890','analytic'),last=answer('9876543210','coach');
const session={id:'synthetic-session',ownerUid:'synthetic-owner',title:'Смешанные ответы',
 chatHistory:[user('1234567890'),old,{id:'legacy',role:'assistant',content:'Исторический ответ',interactionMode:'coach'},user('9876543210'),last]};
function Fixture(){
 const [owner,setOwner]=useState('synthetic-owner'),[theme,setTheme]=useState('dark'),[revision,setRevision]=useState(false);
 const current=revision?{...session,chatHistory:[{...session.chatHistory[0],content:'Изменённый вопрос'},...session.chatHistory.slice(1)]}:session;
 return <main className="reflect-app" data-theme={theme} style={{width:'100%',minHeight:'100vh'}}>
  <button onClick={()=>setTheme(t=>t==='dark'?'light':'dark')}>Тема</button>
  <button onClick={()=>setRevision(true)}>Изменить источник</button>
  <button onClick={()=>setOwner('other-owner')}>Сменить владельца</button>
  <SessionLibrary sessions={[current]} userId={owner} replyIdentityEnabled onNewSession={()=>{}} onSelectSession={()=>{}}/>
 </main>;
}
createRoot(document.getElementById('root')).render(<Fixture/>);
