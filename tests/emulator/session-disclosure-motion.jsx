import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import '../../src/index.css';
import AIReplyIdentity from '../../src/components/common/AIReplyIdentity.jsx';
import SessionPrivacyDisclosure from '../../src/features/Sessions/SessionPrivacyDisclosure.jsx';
function Fixture(){
 const [theme,setTheme]=useState('dark');
 return <main className="reflect-app" data-theme={theme} style={{width:'100%',minHeight:'100vh'}}>
  <button onClick={()=>setTheme(x=>x==='dark'?'light':'dark')}>Тема</button>
  <article className="reflect-chat-message reflect-chat-message--assistant"><div className="reflect-chat-message-body"><AIReplyIdentity message={{id:'legacy-unknown',role:'assistant'}}/></div></article>
  <div className="reflect-session-compose-dock"><div className="reflect-ai-send-consent"><SessionPrivacyDisclosure contextEnabled/></div><textarea aria-label="Синтетический ввод" aria-describedby="reflect-session-send-privacy"/></div>
 </main>;
}
createRoot(document.getElementById('root')).render(<Fixture/>);
