import React from 'react';
import { Bot, Volume2, PauseCircle, UserRound } from 'lucide-react';
import InteractionResult from './InteractionResult';
import SmoothDisclosure from '../../components/common/SmoothDisclosure';
import ReflectContentIcon from '../../components/common/ReflectContentIcon';
import ReflectDetailRow from '../../components/common/ReflectDetailRow';
import AIReplyIdentity from '../../components/common/AIReplyIdentity';
import { isSupportedInteraction } from './interactionVersions';
import { normalizeContextCoverage } from '../../api/contextLevels';

const ChatMessage = React.memo(({ message, onPlayAudio, isSpeaking, currentlySpeakingId, onCompose, onDecision, onOpenGoals, onOpenRecommendations, isSaved, decisions,
  reviews = {}, onHypothesisReview, onFocusTurn, focused = false, contextExpected = false, goalReviewSource = null, identityVerification = null, onVerifyIdentity }) => {
  const isUser = message.role === 'user';
  const reviewCommand = isUser && message.goalReview?.version === 'reflect.goal-review.v1';
  const reviewReply = !isUser && goalReviewSource?.version === 'reflect.goal-review.v1';
  const instructorReply = reviewReply && message.goalInstructorVersion === 'reflect.goal-instructor.v1';
  const rawCoverage = message.contextCoverage;
  const coverage = !isUser && normalizeContextCoverage(rawCoverage,
    rawCoverage?.availableTurns - rawCoverage?.omittedTurns);
  const coverageLabel = coverage
    ? 'Контекст: ' + (coverage.availableTurns - coverage.omittedTurns) + ' из ' +
      coverage.availableTurns + ' предыдущих реплик · сокращено: ' + coverage.clippedTurns +
      ' · пропущено: ' + coverage.omittedTurns
    : !isUser && (contextExpected || rawCoverage !== undefined)
      ? 'Охват предыдущих реплик не зафиксирован' : null;
  const isThisMessageSpeaking = isSpeaking && currentlySpeakingId === message.id;
  // Old replies may contain a full copied question. Render it as a quiet,
  // reversible citation without mutating any owner-authored stored text.
  const legacy = isUser && typeof message.content === 'string'
    ? message.content.match(/^Мой ответ на вопрос «([\s\S]+)»:\s*([\s\S]+)$/u)
    : null;

  return (
    <article className={`reflect-chat-message ${isUser ? 'reflect-chat-message--user' : 'reflect-chat-message--assistant'}${focused ? ' reflect-chat-message--source-focus' : ''}`}
      data-reflect-turn-id={message.id || undefined}
      aria-label={reviewCommand ? 'Запрос анализа цели' : isUser ? 'Моё сообщение' : 'Ответ Reflect'}>
      {!isUser && (
        <span className="reflect-chat-avatar" aria-hidden="true"><Bot size={18} /></span>
      )}
      <div className="reflect-chat-message-body">
        {isUser ? <p className="reflect-chat-message-author">
          <UserRound size={14} aria-hidden="true"/><span className={reviewCommand ? undefined : 'sr-only'}>{reviewCommand ? 'Запрос анализа цели' : 'Моё сообщение'}</span>
        </p> : <AIReplyIdentity message={message} instructor={instructorReply} review={reviewReply}
          verification={identityVerification} onVerify={onVerifyIdentity}/>} 
        <div className="reflect-chat-bubble">
          {coverageLabel && <small className="reflect-ai-provisional-label">{coverageLabel}</small>}
          {!isUser && isSupportedInteraction(message.interaction) &&
            <small className="reflect-ai-provisional-label">
              Предварительный взгляд Reflect · возможна ошибка в объяснении
            </small>}
          {reviewCommand ? (
            <>
              <p>Запущен анализ сохранённой цели.</p>
              <SmoothDisclosure label="Данные запроса" iconKind="information" className="reflect-chat-review-disclosure">
                <ReflectDetailRow kind="context"><blockquote>{message.content}</blockquote></ReflectDetailRow>
              </SmoothDisclosure>
            </>
          ) : reviewReply ? (
            <>
              <p>{instructorReply ? 'Инструктор подготовил оценку цели.' : 'Reflect подготовил анализ цели.'}</p>
              <SmoothDisclosure label="Результат анализа" iconKind="analytic" className="reflect-chat-review-disclosure">
                <ReflectDetailRow kind={instructorReply ? 'coach' : 'analytic'}><p>{message.content}</p></ReflectDetailRow>
              </SmoothDisclosure>
              {onOpenGoals && <button type="button" className="reflect-goal-source-link reflect-detail-source-link" onClick={()=>onOpenGoals(goalReviewSource.goalId)}><ReflectContentIcon kind="goal" size={16}/><span>Открыть цель</span></button>}
              {instructorReply && message.interaction?.clarifyingQuestion && onCompose && <button type="button" className="reflect-goal-source-link" onClick={()=>onCompose('Ответ на уточнение инструктора: '+message.interaction.clarifyingQuestion+'\n')}>Ответить на уточнение</button>}
            </>
          ) : legacy ? (
            <>
              <p>{legacy[2]}</p>
              <SmoothDisclosure label="На какой вопрос отвечал"
                className="reflect-quoted-question" iconKind="information">
                <blockquote>{legacy[1]}</blockquote>
              </SmoothDisclosure>
            </>
          ) : <p>{message.content}</p>}
        </div>
        {!isUser && !instructorReply && message.interaction && <InteractionResult
          interaction={message.interaction} messageId={message.id}
          isSaved={isSaved} decisions={decisions} onDecision={onDecision}
          reviews={reviews} onHypothesisReview={onHypothesisReview}
          onOpenGoals={onOpenGoals} onOpenRecommendations={onOpenRecommendations}
          onCompose={onCompose} onFocusTurn={onFocusTurn} />}
      </div>
      {!isUser && onPlayAudio && (
        <button type="button" className="reflect-chat-audio"
          onClick={() => onPlayAudio(message.id, message.content)}
          aria-label={isThisMessageSpeaking ? 'Остановить озвучивание' : 'Озвучить ответ'}>
          {isThisMessageSpeaking
            ? <PauseCircle size={19} aria-hidden="true" />
            : <Volume2 size={19} aria-hidden="true" />}
        </button>
      )}
    </article>
  );
});

export default ChatMessage;
