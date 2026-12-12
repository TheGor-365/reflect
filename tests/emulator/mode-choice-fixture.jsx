import React,{useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import '../../src/index.css';
import SessionComposer from '../../src/features/Sessions/SessionComposer.jsx';
import SessionModePicker from '../../src/features/Sessions/SessionModePicker.jsx';
import {manualModeSuggestion} from '../../src/features/Sessions/manualModeSuggestion.js';
function Fixture(){
 const [theme,setTheme]=useState('dark'),[mode,setMode]=useState('coach'),[draft,setDraft]=useState('');
 const [sent,setSent]=useState([]),lock=useRef(false);
 const suggestion=manualModeSuggestion(draft,mode);
 const send=method=>{
  if(lock.current||!draft.trim())return;
  lock.current=true;setSent(rows=>[...rows,{method,content:draft}]);setDraft('');
 };
 return <main className="reflect-app" data-theme={theme} style={{width:'100%',minHeight:'100vh'}}>
  <button onClick={()=>setTheme(x=>x==='dark'?'light':'dark')}>Тема</button>
  <button onClick={()=>{lock.current=false;setSent([]);setDraft('');}}>Новый тест</button>
  <div className="reflect-session-conversation-bar">
   <h2>Синтетический сеанс</h2>
   <SessionModePicker userId="synthetic-owner" value={mode} autoAvailable onNewSessionMode={setMode}/>
  </div>
  <div className="reflect-session-compose-dock">
   <SessionComposer value={draft} onChange={setDraft} aiAvailable
    onSubmit={e=>{e.preventDefault();send(mode);}} modeSuggestion={suggestion}
    onSuggestedSend={method=>{if(suggestion?.method===method)send(method);}}/>
  </div>
  <output data-qa="sent">{JSON.stringify(sent)}</output>
 </main>;
}
createRoot(document.getElementById('root')).render(<Fixture/>);
