import React, { useEffect, useMemo, useRef, useState } from 'react';
import ArchiveAction from '../Archive/ArchiveAction';
import { isArchivedRecommendation } from '../Archive/archiveSelectors';
import { ArrowUpRight, Lightbulb, MessageCircleQuestion, BookmarkPlus, Clock, X, Pencil, Sparkles, Check, Target, ListChecks, Flag, CircleAlert, Compass } from 'lucide-react';
import ReflectDatePicker from '../../components/common/ReflectDatePicker';
import SmoothDisclosure from '../../components/common/SmoothDisclosure';
import AnimatedRegion from '../../components/common/AnimatedRegion';
import ReflectContentIcon from '../../components/common/ReflectContentIcon';
import SourceReplyIdentity from '../../components/common/SourceReplyIdentity';
import { buildRecommendationInbox, groupRecommendationInbox } from './recommendationInbox';
import { applyRecommendationDecision } from '../Sessions/recommendationDecisions';
import { recommendationGoalGate } from '../Sessions/recommendationGoalGate';
import { readGeneratedGoalDraft } from '../Sessions/generatedGoalDraft';
import GeneratedGoalPreview from '../Sessions/GeneratedGoalPreview';
import { useOwnerDeletionScope } from '../../security/OwnerDeletionContext';
import { ownerMutationOpen, runOwnerMutation } from '../../security/ownerMutationAdmission';

const statusText = {
  pending: 'Ожидает вашего решения',
  saved: 'Идея сохранена',
  postponed: 'Отложено вами',
  dismissed: 'Отклонено вами',
  accepted: 'Стало подтверждённой целью'
};
function SourceButton({ item, onOpenSession, children }) {
  return <button type="button" className="reflect-inbox-source"
    onClick={() => onOpenSession?.(item.sessionId, item.assistantMessageId)}>
    {children || 'К исходному диалогу'} <ArrowUpRight size={15} aria-hidden="true" />
  </button>;
}
function SourceContext({ item, identityContext }) {
  return (
    <SmoothDisclosure className="reflect-inbox-context"
      label="Источник и контекст" iconKind="session">
      <p><ReflectContentIcon kind="session" size={15}/>
        <strong>{item.sessionTitle}</strong></p>
      {item.sourceExcerpt ? (
        <blockquote>«{item.sourceExcerpt}
          {item.sourceExcerpt.length >= 260 ? '…' : ''}»</blockquote>
      ) : <p>Исходное сообщение доступно в сохранённом сеансе.</p>}
    </SmoothDisclosure>
  );
}
function RecommendationIdentity({item,identityContext}){
  return <SourceReplyIdentity {...identityContext} sessionId={item.sessionId}
    answerId={item.assistantMessageId} expectedSourceTurnId={item.sourceMessageId}/>;
}
/**
 * One owner-scoped decision path for inbox actions, including confirmed goals.
 * The authoritative goal gate and transaction remain shared with Sessions.
 * No optimistic persistence and no implicit retry after ambiguous writes.
 */
export function RecommendationDecisionControls({ item, session, userId, onNewGoalId, onOpenGoals, goalWorkspace = false }) {
  const ownerScope = useOwnerDeletionScope();
  const binding = useMemo(() => ({userId, ownerScope, sessionId: item.sessionId,
    assistantMessageId: item.assistantMessageId, index: item.index}),
    [userId, ownerScope, item.sessionId, item.assistantMessageId, item.index]);
  const active = useRef(binding);
  active.current = binding;
  const lock = useRef(null);
  const pendingGoalId = useRef(null);
  const [busy, setBusy] = useState(false);
  const [savedAction, setSavedAction] = useState(null);
  const [confirmedGoalId, setConfirmedGoalId] = useState(null);
  const [editingGoal, setEditingGoal] = useState(false);
  const manualGoalTrigger = useRef(null);
  const [goalDraft, setGoalDraft] = useState(() => ({
    title: item.title, purpose: '', step: '', dueDay: '', criteria: ''
  }));
  const [error, setError] = useState('');
  useEffect(() => {
    active.current = binding;
    lock.current = null;
    pendingGoalId.current = null;
    setBusy(false); setSavedAction(null); setConfirmedGoalId(null);
    setEditingGoal(false); setError('');
    setGoalDraft({title: item.title, purpose: '', step: '', dueDay: '', criteria: ''});
    return () => { if (active.current === binding) active.current = null; };
  }, [binding]);
  const current = () => active.current === binding && ownerMutationOpen(ownerScope, userId);
  const assertCurrent = () => {
    if (!current()) throw Error('account-admission-blocked');
  };
  const message = session?.chatHistory?.find(turn =>
    turn?.id === item.assistantMessageId && turn.role === 'assistant');
  const gate = recommendationGoalGate({
    interaction: message?.interaction,
    assistantMessageId: item.assistantMessageId,
    reviews: session?.hypothesisReviews
  });
  const canCreateGoal = Boolean(userId && typeof onNewGoalId === 'function' && gate.allowed);
  const generatedGoal = readGeneratedGoalDraft(message?.interaction,item.index);
  const confirmation = {
    saved: 'Идея сохранена', postponed: 'Идея отложена',
    dismissed: 'Идея отклонена', goal: 'Цель подтверждена и связана с сеансом'
  };
  const decide = async (action, draft = null) => {
    if (!current() || lock.current === binding || savedAction ||
        (action === 'goal' && !canCreateGoal)) return;
    lock.current = binding;
    setBusy(true);
    setError('');
    try {
      let goalId;
      if (action === 'goal') {
        if (!draft?.title?.trim() || !draft?.step?.trim() || !draft?.criteria?.trim()) return;
        // A retry reuses the original document ID after an ambiguous outcome.
        pendingGoalId.current ||= onNewGoalId();
        goalId = pendingGoalId.current;
      }
      const args = {
        userId, sessionId: item.sessionId,
        assistantMessageId: item.assistantMessageId,
        candidateIndex: item.index, action,
        ...(action === 'goal' ? {
          goalId, goalTitle: draft.title.trim(),
          goalPurpose: draft.purpose.trim(), goalStep: draft.step.trim(),
          goalDueDay: draft.dueDay, goalCriteria: draft.criteria.trim()
        } : {})
      };
      const result = await runOwnerMutation(ownerScope, userId, () => {
        assertCurrent();
        return applyRecommendationDecision(ownerScope === undefined ? args : {...args, assertCurrent});
      });
      if (!current()) return;
      if (action === 'goal') {
        if (result?.status !== 'accepted' ||
            typeof result.goalId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(result.goalId)) {
          throw new Error('goal-not-confirmed');
        }
        setConfirmedGoalId(result.goalId);
        setEditingGoal(false);
      }
      setSavedAction(action);
    } catch {
      if (!current()) return;
      setError(action === 'goal'
        ? 'Создание цели не подтверждено. Черновик сохранён здесь. Проверьте связь и повторите вручную.'
        : 'Решение не сохранено. Проверьте соединение и повторите.');
    } finally {
      if (lock.current === binding) lock.current = null;
      if (current()) setBusy(false);
    }
  };
  const isPending = item.status === 'pending';
  const isSaved = item.status === 'saved';
  const isPostponed = item.status === 'postponed';
  return (
    <div className="reflect-inbox-decision-controls"
      role="group" aria-label={`Решение по рекомендации: ${item.title}`}
      aria-busy={busy}>
      {savedAction ? (
        <>
          <p className="reflect-inbox-decision-notice" role="status">
            {confirmation[savedAction]}. Обновляем список…
          </p>
          {savedAction === 'goal' && confirmedGoalId && onOpenGoals && (
            <button type="button" onClick={() => onOpenGoals(confirmedGoalId)}>
              <Target size={16} aria-hidden="true"/>Открыть цели
            </button>
          )}
        </>
      ) : (
        <>
          {generatedGoal && gate.allowed && goalWorkspace && <GeneratedGoalPreview draft={generatedGoal}/>}
          <div className="reflect-goal-action-row">
          {(isPending || isPostponed) && (
            <button type="button" disabled={busy || !userId}
              onClick={() => void decide('saved')}><BookmarkPlus size={16} aria-hidden="true"/>Сохранить идею</button>
          )}
          {(isPending || isSaved) && (
            <button type="button" disabled={busy || !userId}
              onClick={() => void decide('postponed')}><Clock size={16} aria-hidden="true"/>Отложить</button>
          )}
          {(isPending || isSaved || isPostponed) && (
            <button type="button" disabled={busy || !userId}
              onClick={() => void decide('dismissed')}><X size={16} aria-hidden="true"/>Не подходит</button>
          )}
          {(!generatedGoal || goalWorkspace || !gate.allowed) && <button type="button" ref={manualGoalTrigger}
            disabled={busy || !canCreateGoal || !['pending', 'saved', 'postponed'].includes(item.status)}
            aria-expanded={editingGoal} className="reflect-goal-edit-trigger"
            onClick={() => {
              if (!editingGoal && generatedGoal) setGoalDraft(generatedGoal);
              setEditingGoal(value => !value); setError('');
            }}>
            <Pencil size={16} aria-hidden="true"/>{generatedGoal ? 'Изменить цель вручную' : 'Превратить в цель'}
          </button>}
          {generatedGoal && gate.allowed && goalWorkspace && (
            <button type="button" className="reflect-goal-primary reflect-goal-ai-action" disabled={busy || !canCreateGoal || editingGoal}
              onClick={() => void decide('goal',generatedGoal)}><Sparkles size={16} aria-hidden="true"/>Создать цель AI</button>
          )}
          </div>
          {generatedGoal && gate.allowed && !goalWorkspace && (
            <>
              <p className="reflect-inbox-goal-gate">Reflect AI подготовил цель. Просмотр и принятие — в разделе «Цели».</p>
              {onOpenGoals && <button type="button" onClick={() => onOpenGoals(null)}><Target size={16} aria-hidden="true"/>Перейти в цели</button>}
            </>
          )}
          {gate.allowed && !generatedGoal && <p className="reflect-inbox-goal-gate">
            В исходном ответе нет готовой AI-цели. Можно уточнить её в диалоге или создать вручную.
          </p>}
          {!gate.allowed && (
            <p className="reflect-inbox-goal-gate" role="status">
              <CircleAlert size={18} aria-hidden="true"/> Создание цели пока недоступно: {gate.reason}
            </p>
          )}
          {!gate.allowed && Array.isArray(item.unknowns) && item.unknowns.length > 0 && (
            <ul className="reflect-interaction-unknowns" aria-label="Неизвестные обстоятельства Reflect">
              {item.unknowns.map((value, index) => <li key={index}>{value}</li>)}
            </ul>
          )}
          {canCreateGoal && (!generatedGoal || goalWorkspace) && (
            <AnimatedRegion open={editingGoal} className="reflect-inbox-goal-region">
            <form className="reflect-interaction-goal-form reflect-inbox-goal-form"
              onSubmit={event => { event.preventDefault(); void decide('goal', goalDraft); }}>
              <h5 className="reflect-goal-form-heading"><Pencil size={17} aria-hidden="true"/>{generatedGoal ? 'Изменить цель вручную' : 'Превратить в цель'}</h5>
              <label><span className="reflect-goal-field-label"><Target size={16} aria-hidden="true"/>Название цели</span>
                <input required maxLength={240} disabled={busy}
                  value={goalDraft.title}
                  onChange={event => setGoalDraft(previous => ({ ...previous, title: event.target.value }))}/>
              </label>
              <label><span className="reflect-goal-field-label"><Compass size={16} aria-hidden="true"/>Зачем это нужно? (необязательно)</span>
                <textarea maxLength={1000} rows={2} disabled={busy}
                  value={goalDraft.purpose}
                  onChange={event => setGoalDraft(previous => ({ ...previous, purpose: event.target.value }))}/>
              </label>
              <label><span className="reflect-goal-field-label"><ListChecks size={16} aria-hidden="true"/>Первый проверяемый шаг</span>
                <input required maxLength={240} disabled={busy}
                  value={goalDraft.step}
                  onChange={event => setGoalDraft(previous => ({ ...previous, step: event.target.value }))}/>
              </label>
              <ReflectDatePicker label="Срок (необязательно)" disabled={busy} value={goalDraft.dueDay}
                onChange={dueDay => setGoalDraft(previous => ({ ...previous, dueDay }))}/>
              <label><span className="reflect-goal-field-label"><Flag size={16} aria-hidden="true"/>Как я пойму, что цель достигнута?</span>
                <textarea required maxLength={500} rows={2} disabled={busy}
                  value={goalDraft.criteria}
                  onChange={event => setGoalDraft(previous => ({ ...previous, criteria: event.target.value }))}/>
              </label>
              <div className="reflect-goal-action-row reflect-goal-form-actions"><button type="submit" className="reflect-goal-primary" disabled={busy || !goalDraft.title.trim() ||
                  !goalDraft.step.trim() || !goalDraft.criteria.trim()}>
                <Check size={16} aria-hidden="true"/>{busy ? 'Создаём…' : 'Подтвердить создание цели'}
              </button>
              <button type="button" disabled={busy}
                onClick={() => { manualGoalTrigger.current?.focus(); setEditingGoal(false); setError(''); }}><X size={16} aria-hidden="true"/>Отмена</button></div>
            </form>
            </AnimatedRegion>
          )}
        </>
      )}
      {busy && <span role="status">Сохраняем решение…</span>}
      {error && <p role="alert" className="reflect-inbox-decision-error">{error}</p>}
    </div>
  );
}

export default function Recommendations({
  sessions = [], userId, onOpenSession, onOpenGoals, onNewGoalId, onSetArchived, replyIdentityEnabled=false
}) {
  const inbox = useMemo(() => buildRecommendationInbox(sessions), [sessions]);
  const identityContext={sessions,userId,enabled:replyIdentityEnabled};
  const [archiveView, setArchiveView] = useState(false);
  const shown = inbox.recommendations.filter(item => isArchivedRecommendation(item) === archiveView);
  const pending = shown.filter(item => item.status === 'pending');
  const decided = shown.filter(item => item.status !== 'pending');
  const archivedCount = inbox.recommendations.filter(isArchivedRecommendation).length;
  const activeClarifications = inbox.clarifications.filter(item => !item.sourceSessionArchived);
  const freshClarifications = activeClarifications.filter(item => !item.hasLaterUserTurn);
  const groups = groupRecommendationInbox(shown, archiveView ? [] : activeClarifications);
  return (
    <section className="reflect-recommendation-inbox" aria-label="Рекомендации Reflect">
      <header className="reflect-inbox-header">
        <div>
          <h2><ReflectContentIcon kind="recommendation" size={24}/> Рекомендации</h2>
        </div>
        <div className="reflect-inbox-counters" aria-label="Статистика рекомендаций">
          <span><strong>{pending.length}</strong> ожидают решения</span>
          <span><strong>{freshClarifications.length}</strong> новых уточнений</span>
        </div>
      </header>
      <div className="reflect-archive-view-switch" role="group" aria-label="Просмотр архива рекомендаций">
        <button type="button" aria-pressed={!archiveView}
          onClick={() => setArchiveView(false)}>Текущие рекомендации</button>
        <button type="button" aria-pressed={archiveView}
          aria-label="Архив рекомендаций"
          onClick={() => setArchiveView(true)}>Архив ({archivedCount})</button>
      </div>
      <SmoothDisclosure label="О рекомендациях и порядке отображения"
        iconKind="information" className="reflect-inbox-guidance">
        <p>Здесь отображаются предложения и уточнения из сохранённых сеансов.
          Предложения не становятся фактами или целями без вашего решения.</p>
        <p>Новые уточнения учитываются в счётчике. После продолжения диалога вопрос остаётся видимым, но ответ не считается подтверждённым.
          Карточки собраны по исходному сеансу. Внутри сеанса сначала предложения без решения,
          затем уточнения и история решений. Сеансы упорядочены по свежести показанных записей,
          а не по важности темы.</p>
      </SmoothDisclosure>
      {!pending.length && !decided.length &&
        !(activeClarifications.length && !archiveView) ? (
        <div className="reflect-inbox-empty">
          <Lightbulb size={25} aria-hidden="true" />
          <h3>{archiveView ? 'Архив рекомендаций пуст' : 'Пока нет рекомендаций'}</h3>
          <p>Появятся после сохранённого структурированного ответа Reflect.
            Старые сообщения не преобразуются в предложения автоматически.</p>
        </div>
      ) : (
        <>
          {groups.map(group => (
            <section key={group.id} className="reflect-inbox-session reflect-diary-group"
              aria-labelledby={`reflect-inbox-session-${group.id}`}>
              <header className="reflect-inbox-session-header">
                <span className="reflect-diary-day-marker" aria-hidden="true"/>
                <div className="reflect-inbox-session-identity">
                  <span className="reflect-inbox-session-label"><ReflectContentIcon kind="session" size={16}/> Сеанс</span>
                  <h3 id={`reflect-inbox-session-${group.id}`}>{group.title}</h3>
                  <div className="reflect-inbox-session-counts" aria-label="Статистика сеанса">
                    <span><strong>{group.pending.length}</strong> к рассмотрению</span>
                    {!archiveView && <span><strong>{group.clarifications.filter(item => !item.hasLaterUserTurn).length}</strong> новых уточнений</span>}
                    {!archiveView && group.clarifications.some(item => item.hasLaterUserTurn) &&
                      <span>{group.clarifications.filter(item => item.hasLaterUserTurn).length} прежних уточнений</span>}
                    <span><strong>{group.decided.length}</strong> в истории</span>
                  </div>
                </div>
                <SourceButton item={group.latest} onOpenSession={onOpenSession}>Открыть сеанс</SourceButton>
              </header>
          {group.pending.length > 0 && (
            <section className="reflect-inbox-group" aria-labelledby={`reflect-inbox-pending-${group.id}`}>
              <h4 id={`reflect-inbox-pending-${group.id}`}><Lightbulb size={20} aria-hidden="true" />
                К рассмотрению</h4>
              <ol className="reflect-inbox-list">
                {group.pending.map(item => (
                  <li key={item.id} className="reflect-inbox-card reflect-diary-event">
                    <span className="reflect-diary-event-marker" aria-hidden="true"/>
                    <span className="reflect-inbox-state">
                      {statusText[item.status]}
                    </span>
                    <h5>{item.title}</h5>
                    <p>{item.rationale}</p>
                    <SourceContext item={item}/>
                    <RecommendationIdentity item={item} identityContext={identityContext}/>
                    {onSetArchived && !item.sourceSessionArchived && <ArchiveAction archived={archiveView}
                      subject={`рекомендация «${item.title}»`}
                      onCommit={next => onSetArchived(item, next)}/>}
                    {item.sourceSessionArchived && <p role="status">Исходный сеанс в архиве. Для решения или изменения архива рекомендации сначала восстановите сеанс.</p>}
                    {!archiveView && <RecommendationDecisionControls item={item} userId={userId}
                      session={sessions.find(source => source.id === item.sessionId)}
                      onNewGoalId={onNewGoalId} onOpenGoals={onOpenGoals}/>}
                    <div className="reflect-inbox-footer">
                      <SourceButton item={item} onOpenSession={onOpenSession}>
                        Обсудить или принять
                      </SourceButton>
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          )}
          {!archiveView && group.clarifications.length > 0 && (
            <section className="reflect-inbox-group" aria-labelledby={`reflect-inbox-clarify-${group.id}`}>
              <h4 id={`reflect-inbox-clarify-${group.id}`}><MessageCircleQuestion size={20} aria-hidden="true" />
                Уточнения</h4>
              <ol className="reflect-inbox-list">
                {group.clarifications.map(item => (
                  <li key={item.id} className="reflect-inbox-card reflect-inbox-card--clarify reflect-diary-event">
                    <span className="reflect-diary-event-marker" aria-hidden="true"/>
                    <span className="reflect-inbox-state">
                      <MessageCircleQuestion size={16} aria-hidden="true"/>
                      {item.hasLaterUserTurn ? 'Диалог продолжен · ответ не подтверждён' : 'Нужно уточнение'}
                    </span>
                    <p className="reflect-inbox-question">{item.question}</p>
                    <SourceContext item={item}/>
                    <RecommendationIdentity item={item} identityContext={identityContext}/>
                    <div className="reflect-inbox-footer">
                      <SourceButton item={item} onOpenSession={onOpenSession}>
                        Ответить в сеансе
                      </SourceButton>
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          )}
          {group.decided.length > 0 && (
            <section className="reflect-inbox-group" aria-labelledby={`reflect-inbox-decided-${group.id}`}>
              <h4 id={`reflect-inbox-decided-${group.id}`}>
                <ReflectContentIcon kind="recommendation" size={20}/>
                История решений
              </h4>
              <ol className="reflect-inbox-list">
                {group.decided.map(item => (
                  <li key={item.id} className="reflect-inbox-card reflect-inbox-card--decided reflect-diary-event">
                    <span className="reflect-diary-event-marker" aria-hidden="true"/>
                    <span className="reflect-inbox-state">
                      <ReflectContentIcon kind="recommendation" size={16}/>
                      {statusText[item.status]}
                    </span>
                    <h5>{item.title}</h5>
                    <SourceContext item={item}/>
                    <RecommendationIdentity item={item} identityContext={identityContext}/>
                    {onSetArchived && !item.sourceSessionArchived && <ArchiveAction archived={archiveView}
                      subject={`рекомендация «${item.title}»`}
                      onCommit={next => onSetArchived(item, next)}/>}
                    {item.sourceSessionArchived && <p role="status">Исходный сеанс в архиве. Для решения или изменения архива рекомендации сначала восстановите сеанс.</p>}
                    {!archiveView && ['saved', 'postponed'].includes(item.status) && (
                      <RecommendationDecisionControls item={item} userId={userId}
                        session={sessions.find(source => source.id === item.sessionId)}
                        onNewGoalId={onNewGoalId} onOpenGoals={onOpenGoals}/>
                    )}
                    <div className="reflect-inbox-footer">
                      <SourceButton item={item} onOpenSession={onOpenSession}/>
                      {item.status === 'accepted' && onOpenGoals && (
                        <button type="button" className="reflect-inbox-source"
                          onClick={onOpenGoals}>
                          <ReflectContentIcon kind="goal" size={15}/>
                          Открыть цели <ArrowUpRight size={15} aria-hidden="true"/>
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          )}
            </section>
          ))}
        </>
      )}
    </section>
  );
}
