import React, { useId, useMemo } from 'react';
import { ArrowUpRight, CircleAlert } from 'lucide-react';
import ReflectContentIcon from '../../components/common/ReflectContentIcon';
import SourceReplyIdentity from '../../components/common/SourceReplyIdentity';
import ReflectDetailRow from '../../components/common/ReflectDetailRow';
import SmoothDisclosure from '../../components/common/SmoothDisclosure';
import { buildRecommendationInbox } from '../Recommendations/recommendationInbox';
import { RecommendationDecisionControls } from '../Recommendations/Recommendations';
import { readGeneratedGoalDraft } from '../Sessions/generatedGoalDraft';
import { buildDeepGoalDrafts } from './automaticGoalDrafts';
import { recommendationGoalGate } from '../Sessions/recommendationGoalGate';
import { isArchivedRecord, isArchivedRecommendation } from '../Archive/archiveSelectors';

/**
 * Ideas are not user goals. Restore exact source context on request, then
 * use the Goals workspace for complete model proposals and explicit linked save.
 * Legacy recommendations retain their original source navigation.
 */
export function buildGoalSuggestionItems(sessions = []) {
  const inbox = buildRecommendationInbox(sessions);
  const candidates = inbox.recommendations.filter(item =>
    ['pending','saved','postponed'].includes(item.status) && !isArchivedRecommendation(item));
  const currentSessions = sessions.filter(s => !isArchivedRecord(s));
  const currentRecommendations = inbox.recommendations.filter(item => !isArchivedRecommendation(item));
  const automaticDrafts = buildDeepGoalDrafts(currentSessions, currentRecommendations);
  const preparedIds = new Set(automaticDrafts.map(item => item.id));
  return candidates.map(item => {
    const session = currentSessions.find(candidate => candidate.id === item.sessionId);
    const assistant = session?.chatHistory?.find(turn =>
      turn?.role === 'assistant' && turn.id === item.assistantMessageId);
    return {
      ...item, session,
      generatedGoal: readGeneratedGoalDraft(assistant?.interaction,item.index),
      gate: recommendationGoalGate({
        interaction: assistant?.interaction,
        assistantMessageId: item.assistantMessageId,
        reviews: session?.hypothesisReviews
      })
    };
  }).filter(item => item.status === 'pending' || Boolean(item.generatedGoal)).map(item => ({...item, prepared: preparedIds.has(item.id)}));
}

export default function GoalSuggestions({ sessions = [], items, userId, onNewGoalId, onOpenGoals, onOpenSession, replyIdentityEnabled=false }) {
  const candidateItems = useMemo(() => items ?? buildGoalSuggestionItems(sessions), [items, sessions]);
  const headingId = useId();
  if (!candidateItems.length) return null;
  return (
    <section className="reflect-goal-suggestions"
      aria-labelledby={headingId}>
      <header>
        <ReflectContentIcon kind="recommendation" size={19}/>
        <h4 id={headingId}>Предложения Reflect</h4>
        <span className="reflect-goal-suggestions-count">{candidateItems.length}</span>
      </header>
      <ol>
        {candidateItems.map(item => (
          <li key={item.id} className="reflect-goal-proposal-card reflect-diary-event">
            <span className="reflect-diary-event-marker" data-kind="goal" aria-hidden="true"/>
            <div className="reflect-goal-suggestion-main">
              <div>
                <strong>{item.title}</strong>
                {!item.generatedGoal && item.gate.allowed && <small>Рекомендация</small>}
                {!item.gate.allowed && (
                  <div className="reflect-goal-blocked" role="status">
                    <CircleAlert size={20} aria-hidden="true"/>
                    <span>Цель пока недоступна: {item.gate.code === 'unknown' ? 'Уточните неизвестные обстоятельства в сеансе.' : item.gate.reason}</span>
                  </div>
                )}
              </div>
            </div>
            <SmoothDisclosure label="Вспомнить контекст предложения"
              iconKind="information" className="reflect-goal-suggestion-context">
              <ReflectDetailRow kind="session"><strong>{item.sessionTitle}</strong></ReflectDetailRow>
              {item.sourceExcerpt && (
                <ReflectDetailRow kind="context"><blockquote>«{item.sourceExcerpt}
                  {item.sourceExcerpt.length >= 260 ? '…' : ''}»</blockquote></ReflectDetailRow>
              )}
              <ReflectDetailRow kind="recommendation"><p>{item.rationale}</p></ReflectDetailRow>
            </SmoothDisclosure>
            <SourceReplyIdentity sessions={sessions} userId={userId} enabled={replyIdentityEnabled}
              sessionId={item.sessionId} answerId={item.assistantMessageId} expectedSourceTurnId={item.sourceMessageId}/>
            <button type="button"
              onClick={() => onOpenSession?.(item.sessionId, item.assistantMessageId)}>
              <ReflectContentIcon kind="session" size={15}/>
              {item.generatedGoal ? 'Открыть исходный диалог' : item.gate.allowed
                ? 'Просмотреть и подтвердить'
                : 'Открыть исходный диалог'}
              <ArrowUpRight size={15} aria-hidden="true"/>
            </button>
            {item.generatedGoal && item.gate.allowed && (
              <div className="reflect-goal-suggestion-editor">
                <RecommendationDecisionControls key={item.id} item={item} session={item.session}
                  userId={userId} onNewGoalId={onNewGoalId} onOpenGoals={onOpenGoals} goalWorkspace/>
              </div>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
