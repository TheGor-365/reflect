import React from 'react';
import { createRoot } from 'react-dom/client';
import ContextConsentPanel from '../../src/features/AISettings/ContextConsentPanel.jsx';
import SessionMemoryReview from '../../src/features/Sessions/SessionMemoryReview.jsx';
const props={userId:'synthetic-consent-owner',sessionId:'synthetic-source',draftMessage:'Synthetic new question',expanded:true};
const sessions=[{id:props.sessionId,title:'Synthetic consent source'}];
createRoot(document.getElementById('root')).render(<>
  <ContextConsentPanel userId={props.userId} sessions={sessions}/>
  <SessionMemoryReview {...props} onConfirmHistory={()=>{window.__syntheticPaidCalls=(window.__syntheticPaidCalls||0)+1;}}/>
</>);
