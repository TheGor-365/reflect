import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import '../../src/index.css';
import SessionMemoryReview from '../../src/features/Sessions/SessionMemoryReview.jsx';
import {manualModeSuggestion} from '../../src/features/Sessions/manualModeSuggestion.js';
const message='Просто хочу выговориться, без советов';
function Fixture(){
 const [theme,setTheme]=useState('dark'),[mode,setMode]=useState('coach'),[draft,setDraft]=useState(message);
 const [sent,setSent]=useState([]),[epoch,setEpoch]=useState(0);
 return <main className="reflect-app" data-theme={theme} style={{width:'100%',minHeight:'100vh'}}>
  <button onClick={()=>setTheme(x=>x==='dark'?'light':'dark')}>Тема</button>
  <button onClick={()=>setMode(x=>x==='coach'?'auto':'coach')}>Режим QA</button>
  <button onClick={()=>{setSent([]);setDraft(message);setMode('coach');setEpoch(x=>x+1);}}>Новый тест</button>
  <label>Черновик QA<textarea value={draft} onChange={e=>setDraft(e.target.value)}/></label>
  <output data-qa="mode">{mode}</output>
  <SessionMemoryReview key={epoch} userId="synthetic-owner" sessionId="synthetic-session"
    expanded draftMessage={draft} modeSuggestion={manualModeSuggestion(draft,mode)}
    onConfirmHistory={async approval=>{setSent(rows=>[...rows,approval]);return true;}}/>
  <output data-qa="sent">{JSON.stringify(sent)}</output>
 </main>;
}
createRoot(document.getElementById('root')).render(<Fixture/>);
