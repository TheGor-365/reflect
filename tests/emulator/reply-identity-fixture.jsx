import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import '../../src/index.css';
import AIReplyIdentity,{SessionLastReplyIdentity} from '../../src/components/common/AIReplyIdentity.jsx';
import SessionPrivacyDisclosure from '../../src/features/Sessions/SessionPrivacyDisclosure.jsx';
import useSessionReplyIdentities from '../../src/features/Sessions/useSessionReplyIdentities.js';
const source=suffix=>({id:'user-source-'+suffix,role:'user',content:'Synthetic question'});
const answer=suffix=>({id:'assistant-source-'+suffix,role:'assistant',sourceTurnId:source(suffix).id,
 content:'Synthetic reply',interactionMode:'coach',interaction:{version:'reflect.interaction.v1'}});
const old=answer('1234567890'),last=answer('9876543210');
const history=[source('1234567890'),old,source('9876543210'),last];
function Fixture(){
 const [owner,setOwner]=useState('synthetic-owner');
 const [theme,setTheme]=useState('dark');
 const identities=useSessionReplyIdentities({userId:owner,sessionId:'synthetic-session',history,enabled:owner==='synthetic-owner'});
 return <main className="reflect-app" data-theme={theme} style={{width:'100%',minHeight:'100vh'}}>
   <button onClick={()=>setTheme(x=>x==='dark'?'light':'dark')}>Тема</button>
   <button onClick={()=>setOwner('other-owner')}>Сменить владельца</button>
   <div className="reflect-session-conversation-bar">
     <div className="reflect-session-heading"><h2>Синтетический сеанс</h2>
       <SessionLastReplyIdentity latest={identities.latest} verification={identities.forReply(last.id)}/></div>
     <span>Следующий режим: Коучинг</span>
   </div>
   {[old,last].map(message=><article key={message.id} data-reflect-turn-id={message.id} className="reflect-chat-message reflect-chat-message--assistant">
     <div className="reflect-chat-message-body">
       <AIReplyIdentity message={message} verification={identities.forReply(message.id)} onVerify={()=>identities.request(message.id)}/>
     </div>
   </article>)}
   <article data-reflect-turn-id="legacy-unknown" className="reflect-chat-message reflect-chat-message--assistant"><div className="reflect-chat-message-body"><AIReplyIdentity message={{id:'legacy-unknown',role:'assistant'}}/></div></article>
   <div className="reflect-session-compose-dock"><div className="reflect-ai-send-consent"><SessionPrivacyDisclosure contextEnabled/></div><textarea aria-label="Синтетический ввод" aria-describedby="reflect-session-send-privacy"/></div>
 </main>;
}
createRoot(document.getElementById('root')).render(<Fixture/>);
