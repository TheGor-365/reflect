import React from 'react';
import {act,fireEvent,render,screen,waitFor} from '@testing-library/react';
import SourceReplyIdentity,{resolveReplySource} from './SourceReplyIdentity';
const mocks=vi.hoisted(()=>({read:vi.fn()}));
vi.mock('../../api/reflectRailwayService',()=>({readRailwayReplyIdentity:mocks.read}));
const user={id:'user-source-1234567890',role:'user',content:'Question'};
const answer={id:'assistant-source-1234567890',sourceTurnId:user.id,role:'assistant',
  content:'Answer',interaction:{version:'reflect.interaction.v1'},interactionMode:'coach'};
const session={id:'s1',ownerUid:'owner',chatHistory:[user,answer]};
const identity={taskRole:'conversation',method:'support',selection:'inherited',model:'grok-4.3',
 promptVersion:'reflect.interaction.v1',effectiveSettings:{assistantRole:'mentor',responseTone:'supportive',
 responseDepth:'deep',empathyLevel:'high',addressForm:'ty',askClarifyingQuestions:true,recommendationsEnabled:false}};
const props={sessions:[session],userId:'owner',sessionId:'s1',answerId:answer.id,enabled:true};
beforeEach(()=>{vi.clearAllMocks();mocks.read.mockResolvedValue(identity);});
test('source resolution denies duplicates, foreign owner, modified text and missing source',()=>{
 expect(resolveReplySource([session],'owner','s1',answer.id,'Answer').answer).toEqual(answer);
 for(const sessions of [[session,session],[{...session,ownerUid:'other'}],[{...session,chatHistory:[answer]}],
  [{...session,chatHistory:[user,answer,answer]}]])expect(resolveReplySource(sessions,'owner','s1',answer.id)).toBeNull();
 expect(resolveReplySource([session],'owner','s1',answer.id,'Edited')).toBeNull();
 expect(resolveReplySource([session],'owner','s1',answer.id,undefined,undefined,'wrong-source')).toBeNull();
 const goal={id:'g1',sessionId:'s1',sourceAssistantMessageId:answer.id,
   sourceType:'user-accepted-ai-recommendation',sourceRecommendationKey:'rec1'};
 expect(resolveReplySource([session],'owner','s1',answer.id,undefined,goal)).toBeNull();
 const linked={...session,recommendationDecisions:{rec1:{status:'accepted',goalId:'g1',assistantMessageId:answer.id}}};
 expect(resolveReplySource([linked],'owner','s1',answer.id,undefined,goal).answer).toEqual(answer);
});
test('derived source never auto-reads; verified label refers only to source',async()=>{
 render(<SourceReplyIdentity {...props} />);
 expect(mocks.read).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'Исходный ответ · Reflect · Коучинг'}));
 expect(screen.getByText(/Сведения относятся к исходному ответу/)).toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:'Проверить сведения об ответе'}));
 await waitFor(()=>expect(screen.getByRole('button',{name:'Исходный ответ · Reflect · Поддержка'})).toBeInTheDocument());
 expect(mocks.read).toHaveBeenCalledOnce();
 expect(screen.getByText('Серверная запись подтверждена.')).toBeInTheDocument();
});
test('changed source or owner invalidates in-flight read; unavailable source never requests',async()=>{
 let release;
 mocks.read.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
 const view=render(<SourceReplyIdentity {...props}/>);
 fireEvent.click(screen.getByRole('button',{name:'Исходный ответ · Reflect · Коучинг'}));
 fireEvent.click(screen.getByRole('button',{name:'Проверить сведения об ответе'}));
 await waitFor(()=>expect(mocks.read).toHaveBeenCalledOnce());
 view.rerender(<SourceReplyIdentity {...props} userId="other"/>);
 await act(async()=>release(identity));
 expect(screen.getByText('Исходный ответ: сведения не подтверждены')).toBeInTheDocument();
 expect(screen.queryByText('Серверная запись подтверждена.')).not.toBeInTheDocument();
 expect(mocks.read).toHaveBeenCalledOnce();
});
