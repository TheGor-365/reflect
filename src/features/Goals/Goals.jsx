import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import ArchiveAction from '../Archive/ArchiveAction';
import ReflectDatePicker from '../../components/common/ReflectDatePicker';
import GoalSuggestions, { buildGoalSuggestionItems } from './GoalSuggestions';
import { groupGoalWorkspace } from './goalWorkspaceGroups';
import ReflectContentIcon from '../../components/common/ReflectContentIcon';
import SourceReplyIdentity from '../../components/common/SourceReplyIdentity';
import ReflectDetailRow from '../../components/common/ReflectDetailRow';
import GoalAssessmentDetails from '../../components/common/GoalAssessmentDetails';
import SmoothDisclosure from '../../components/common/SmoothDisclosure';
import AnimatedRegion from '../../components/common/AnimatedRegion';
import { savedGoalReviews } from '../Sessions/goalReview';
import { isArchivedRecord } from '../Archive/archiveSelectors';
import {
  CalendarDays, Check, CirclePause, ClipboardList, Pencil, Plus, SlidersHorizontal,
  RotateCcw, Sparkles, Target, Trash2, X
} from 'lucide-react';
import { dateLabel, dueDayOf, dueState, progressOf, statusOf } from './goalDomain';
import { createGoal, newGoalId, newSubtaskId, removeGoal, updateGoal } from './goalOperations';
import { useOwnerDeletionScope } from '../../security/OwnerDeletionContext';
import { ownerMutationOpen, runOwnerMutation } from '../../security/ownerMutationAdmission';

// One admission per outer UI operation. The transaction gets only a
// synchronous recheck, never another Web Lock.
function useGoalWriter(userId) {
  const scope = useOwnerDeletionScope();
  const binding = useMemo(() => ({userId, scope}), [userId, scope]);
  const active = useRef(binding);
  active.current = binding;
  useEffect(() => {
    active.current = binding;
    return () => { if (active.current === binding) active.current = null; };
  }, [binding]);
  const current = () => active.current === binding && ownerMutationOpen(scope, userId);
  const assertCurrent = () => {
    if (!current()) throw Error('Контекст пользователя изменился. Запись не подтверждена.');
  };
  const run = operation => runOwnerMutation(scope, userId, () => {
    assertCurrent();
    return operation();
  });
  // Existing default path keeps its signature; injected scope adds a
  // recheck inside SDK retries, not another asynchronous admission.
  const guardArgs = scope === undefined ? [] : [assertCurrent];
  return {binding, current, assertCurrent, run, guardArgs};
}

const STATUS = [
  ['active', 'В работе'],
  ['paused', 'На паузе'],
  ['completed', 'Завершены']
];
const DEFAULT_DRAFT = { type: 'checklist', text: '', purpose: '', dueDay: '', subItems: [] };

const todayLocalDay = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};
const targetFor = (item, index) => item?.id
  ? { id: item.id, text: item.text }
  : { index, text: item?.text };

function GoalCard({
  goal, userId, onAppend, onFeedback, onOpenSession, onSetArchived,
  onOpenGoalReturn, returnEntries = [], goalReviews = [], focused = false, identityContext
}) {
  const writer = useGoalWriter(userId);
  const status = statusOf(goal);
  const progress = progressOf(goal);
  const dueDay = dueDayOf(goal);
  const due = dueState(goal, todayLocalDay());
  const subItems = Array.isArray(goal.subItems) ? goal.subItems : [];
  const reflections = Array.isArray(goal.reflections) ? goal.reflections : [];
  const [busy, setBusy] = useState(false);
  const goalElementRef = useRef(null);
  useEffect(() => {
    if (focused) goalElementRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  }, [focused]);
  const busyRef = useRef(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState(null);
  const [subText, setSubText] = useState('');
  const [editSub, setEditSub] = useState(null);
  const [editSubText, setEditSubText] = useState('');
  const pendingSubId = useRef(null);
  const editPanelId = useId();
  const outcomeNoteId = useId();
  const editOpener = useRef(null);
  const stepOpener = useRef(null);
  const editField = useRef(null);
  const linkedAI = goal.sourceType === 'user-accepted-ai-recommendation';
  useEffect(() => {
    if (editing) editField.current?.focus();
    else if (editOpener.current) { editOpener.current.focus(); editOpener.current = null; }
  }, [editing]);
  useEffect(() => {
    if (editSub !== null) goalElementRef.current?.querySelector('.reflect-goal-subedit-region.is-open input')?.focus();
    else if (stepOpener.current) { stepOpener.current.focus(); stepOpener.current = null; }
  }, [editSub]);

  const execute = async (action, after) => {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      await writer.run(() => updateGoal(userId, goal.id, action, ...writer.guardArgs));
      writer.assertCurrent();
      setNotice('Сохранено');
      after?.();
      return true;
    } catch (failure) {
      setError(failure?.message || 'Не удалось сохранить изменения. Проверьте сеть и повторите.');
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const addSubtask = async event => {
    event.preventDefault();
    if (!subText.trim()) return;
    pendingSubId.current ||= newSubtaskId(userId);
    await execute({
      kind: 'addSubtask', id: pendingSubId.current, text: subText.trim()
    }, () => {
      pendingSubId.current = null;
      setSubText('');
    });
  };

  const saveGoalEdits = async event => {
    event.preventDefault();
    if (!editing || !editDraft) return;
    await execute({
      kind: 'edit', text: editDraft.text, purpose: editDraft.purpose,
      dueDay: editDraft.dueDay, expected: editDraft.expected
    }, () => setEditing(false));
  };

  const deleteGoal = async () => {
    const warning = goal.sourceType === 'user-accepted-ai-recommendation'
      ? 'Удалить эту цель и все её подзадачи? Действие необратимо. Исходное решение по рекомендации останется в истории сеанса.'
      : 'Удалить эту цель и все её подзадачи? Действие необратимо.';
    if (busyRef.current || !window.confirm(warning)) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      await writer.run(() => removeGoal(userId, goal.id, ...writer.guardArgs));
      writer.assertCurrent();
      setNotice('Цель удалена');
    } catch (failure) {
      setError(failure?.message || 'Удаление не выполнено. Повторите попытку.');
    } finally {
      setBusy(false);
      busyRef.current = false;
    }
  };

  return (
    <article ref={goalElementRef}
      className={`reflect-goal-card${focused ? ' reflect-goal-card--source-focus' : ''}`}
      aria-label={goal.text || 'Цель без названия'}>
      <div className="reflect-goal-card-top">
        <div className="reflect-goal-card-title">
          <div className="reflect-goal-type">
            {goal.type === 'reflection' ? <Sparkles size={16} /> : <ClipboardList size={16} />}
            {goal.type === 'reflection' ? 'Рефлексия' : 'Задачи'}
            <span>· {goal.sessionId ? 'Цель сеанса' : 'Самостоятельная цель'}</span>
          </div>
          <h4>{goal.text || 'Цель без названия'}</h4>
          {!linkedAI && goal.purpose && <p className="reflect-goal-purpose">{goal.purpose}</p>}
        </div>
        <div className="reflect-goal-card-actions">
          <button type="button" disabled={busy} aria-label="Редактировать цель"
            className="reflect-goal-edit-trigger" aria-expanded={editing} aria-controls={editPanelId}
            onClick={event => {
              if (editing) { setEditing(false); return; }
              editOpener.current = event.currentTarget;
              setEditDraft({
                text: goal.text || '', purpose: goal.purpose || '', dueDay: dueDay || '',
                expected: { text: goal.text || '', purpose: goal.purpose || '', dueDay: dueDay || '' }
              });
              setEditing(true);
            }}>
            <Pencil size={17} aria-hidden="true" />
          </button>
          <button type="button" disabled={busy} aria-label="Удалить цель"
            onClick={deleteGoal}><Trash2 size={17} aria-hidden="true" /></button>
        </div>
      </div>

      {linkedAI&&identityContext&&<SourceReplyIdentity {...identityContext} sessionId={goal.sessionId}
        answerId={goal.sourceAssistantMessageId} goal={goal}/>}
      {goal.successCriteria && (
        <SmoothDisclosure label="Критерий выполнения" iconKind="evidence"
          className="reflect-goal-criterion">
          <ReflectDetailRow kind="evidence"><blockquote>{goal.successCriteria}</blockquote></ReflectDetailRow>
        </SmoothDisclosure>
      )}
      {(goal.sessionId && onOpenSession || onOpenGoalReturn || onSetArchived) && (
        <div className="reflect-goal-action-row reflect-goal-saved-actions">
          {goal.sessionId && onOpenSession && (
            <button type="button" className="reflect-goal-source-link"
              onClick={() => onOpenSession(goal.sessionId, goal.sourceAssistantMessageId || null)}>
              <ReflectContentIcon kind="session" size={16}/>
              {goal.sourceAssistantMessageId
                ? 'Источник: открыть ответ Reflect' : 'Источник: открыть сеанс'}
            </button>
          )}
          {onOpenGoalReturn && (
            <button type="button" className="reflect-goal-source-link"
              onClick={() => onOpenGoalReturn(goal.id)}>
              <ReflectContentIcon kind="return" size={16}/>
              Записать результат по цели
            </button>
          )}
          {onSetArchived && (
            <ArchiveAction compact archived={false} subject={`цель «${goal.text}»`}
              disabled={busy} onCommit={next => onSetArchived(goal.id, next)}/>
          )}
        </div>
      )}
      <AnimatedRegion id={editPanelId} open={editing} className="reflect-goal-edit-region">
        {editDraft && (
        <form className="reflect-goal-edit" onSubmit={saveGoalEdits}
          onKeyDown={event => {
            if (event.key === 'Escape' && !event.defaultPrevented && !busy) {
              event.preventDefault(); setEditing(false);
            }
          }}>
          <label>Название цели
            <input ref={editField} type="text" required maxLength={240} value={editDraft.text}
              onChange={e => setEditDraft(v => ({ ...v, text: e.target.value }))} />
          </label>
          <label>Зачем это нужно? <span>(необязательно)</span>
            <textarea rows={2} maxLength={1000} value={editDraft.purpose}
              onChange={e => setEditDraft(v => ({ ...v, purpose: e.target.value }))} />
          </label>
          <ReflectDatePicker label="Срок выполнения (необязательно)" value={editDraft.dueDay}
            disabled={busy} onChange={dueDay => setEditDraft(v => ({ ...v, dueDay }))}/>
          <div className="reflect-goal-controls">
            <button type="submit" disabled={busy} className="reflect-goal-primary"><Check size={15}/> Сохранить</button>
            <button type="button" onClick={() => setEditing(false)} disabled={busy}>Отмена</button>
          </div>
        </form>
        )}
      </AnimatedRegion>
      <div className="reflect-goal-meta">
        <span className={`reflect-goal-deadline ${due === 'overdue' ? 'reflect-goal-overdue' : ''}`}>
          <CalendarDays size={15} aria-hidden="true"/>
          {dueDay ? `До ${dateLabel(dueDay)}` : 'Без срока'}
          {due === 'overdue' ? ' · Срок прошёл' : due === 'today' ? ' · Сегодня' : ''}
        </span>
        {goal.type !== 'reflection' && (
          <span>{progress.total ? `${progress.done} из ${progress.total} подзадач` : 'Подзадач пока нет'}</span>
        )}
      </div>

      {goal.type !== 'reflection' && progress.percent !== null && (
        <div className="reflect-goal-progress" role="progressbar" aria-label="Выполнено подзадач"
          aria-describedby={goal.successCriteria ? outcomeNoteId : undefined}
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress.percent}>
          <div style={{ width: `${progress.percent}%` }} />
        </div>
      )}

      {goal.type !== 'reflection' && goal.successCriteria && (
        <p id={outcomeNoteId} className={status === 'completed' ? 'reflect-goal-outcome-note' : 'sr-only'}>
          {status === 'completed' ? 'Цель отмечена завершённой владельцем. Проверьте итог по критерию.' :
            'Прогресс шагов не подтверждает достижение результата.'}
        </p>
      )}
      <div className="reflect-goal-status-actions" role="group" aria-label="Статус цели">
        {STATUS.map(([value, label]) => (
          <button key={value} type="button" disabled={busy}
            aria-pressed={status === value}
            onClick={() => execute({ kind: 'status', status: value }, () => {
              if (value === 'completed' && status !== 'completed') onFeedback?.(goal);
            })}>
            {label}
          </button>
        ))}
      </div>

      {status === 'completed' && (
        <section className="reflect-goal-completion-summary" aria-label="Итог по цели">
          <ReflectDetailRow kind="evidence">
          {goal.checklistFeedback && typeof goal.checklistFeedback === 'object' ? (
            <>
              <strong>Итог выполнения</strong>
              {Number.isInteger(goal.checklistFeedback.rating) &&
                goal.checklistFeedback.rating >= 1 && goal.checklistFeedback.rating <= 5 && (
                <p>Оценка: {goal.checklistFeedback.rating} из 5</p>
              )}
              {typeof goal.checklistFeedback.comment === 'string' &&
                goal.checklistFeedback.comment.trim() && (
                <p className="reflect-goal-completion-comment">
                  {goal.checklistFeedback.comment}
                </p>
              )}
              {!goal.checklistFeedback.comment?.trim?.() &&
                !(goal.checklistFeedback.rating >= 1 && goal.checklistFeedback.rating <= 5) && (
                <p>Итог сохранён без оценки и комментария.</p>
              )}
            </>
          ) : <p>Итог выполнения ещё не записан.</p>}
          </ReflectDetailRow>
          {onFeedback && <button type="button" disabled={busy}
            onClick={() => onFeedback(goal)}>
            <ReflectContentIcon kind="return" size={15}/><span>{goal.checklistFeedback ? 'Изменить итог' : 'Добавить итог'}</span>
          </button>}
        </section>
      )}

      {goal.type === 'reflection' ? (
        <div className="reflect-goal-reflections">
          <button type="button" onClick={() => onAppend?.({ id: goal.id, type: 'goal', data: goal })}
            className="reflect-goal-secondary" disabled={busy}>
            <Plus size={16}/> Добавить размышление
          </button>
          {reflections.length > 0 && (
            <details>
              <summary>Размышления ({reflections.length})</summary>
              {reflections.map((reflection, index) => (
                <p key={index} className="reflect-goal-reflection">{typeof reflection?.text === 'string' ? reflection.text : 'Запись без текста'}</p>
              ))}
            </details>
          )}
        </div>
      ) : (
        <div className="reflect-goal-subtasks">
          {subItems.map((item, index) => (!item || typeof item !== 'object' || typeof item.text !== 'string') ? (
            <p key={`malformed-${index}`} className="reflect-goal-error">
              Не удалось прочитать подзадачу. Исходные данные не изменены.
            </p>
          ) : (
            <div key={item.id || `legacy-${index}`} className="reflect-goal-subtask reflect-goal-subtask-motion">
              <AnimatedRegion open={editSub === (item.id || `legacy-${index}`)} className="reflect-goal-subedit-region">
                <form className="reflect-goal-subedit" onSubmit={event => {
                  event.preventDefault();
                  if (editSub !== (item.id || `legacy-${index}`)) return;
                  execute({
                    kind: 'editSubtask', target: targetFor(item, index), text: editSubText
                  }, () => setEditSub(null));
                }} onKeyDown={event => {
                  if (event.key === 'Escape' && !busy) {
                    event.preventDefault(); setEditSub(null);
                  }
                }}>
                  <input type="text" aria-label="Изменить подзадачу" required maxLength={240}
                    value={editSubText} onChange={e => setEditSubText(e.target.value)} />
                  <button type="submit" disabled={busy} aria-label="Сохранить подзадачу"><Check size={16}/></button>
                  <button type="button" disabled={busy} aria-label="Отменить редактирование"
                    onClick={() => setEditSub(null)}><X size={16}/></button>
                </form>
              </AnimatedRegion>
              <AnimatedRegion open={editSub !== (item.id || `legacy-${index}`)} className="reflect-goal-subview-region">
                <div className="reflect-goal-subtask-view">
                  <label className="reflect-goal-check">
                    <input type="checkbox" checked={item.completed === true} disabled={busy}
                      onChange={e => execute({
                        kind: 'toggleSubtask', target: targetFor(item, index),
                        completed: e.target.checked
                      })} />
                    <span className={item.completed === true ? 'reflect-goal-checked' : ''}>{item.text}</span>
                  </label>
                  <button type="button" disabled={busy} aria-label={`Изменить: ${item.text}`}
                    onClick={event => {
                      stepOpener.current = event.currentTarget;
                      setEditSub(item.id || `legacy-${index}`); setEditSubText(item.text);
                    }}>
                    <Pencil size={15}/>
                  </button>
                  <button type="button" disabled={busy} aria-label={`Удалить: ${item.text}`}
                    onClick={() => {
                      if (window.confirm('Удалить подзадачу?')) execute({
                        kind: 'deleteSubtask', target: targetFor(item, index)
                      });
                    }}><X size={16}/></button>
                </div>
              </AnimatedRegion>
            </div>
          ))}
          <form className="reflect-goal-subcreate" onSubmit={addSubtask}>
            <input aria-label="Новая подзадача" type="text" maxLength={240} value={subText}
              onChange={e => { setSubText(e.target.value); pendingSubId.current = null; }}
              placeholder="Добавить шаг…" />
            <button type="submit" disabled={!subText.trim() || busy}
              aria-label="Добавить подзадачу"><Plus size={17} /></button>
          </form>
        </div>
      )}

      {goalReviews.length > 0 && (
        <SmoothDisclosure label={`Анализ Reflect (${goalReviews.length})`} iconKind="analytic" className="reflect-goal-review-log">
          {[...goalReviews].reverse().map(review => <article key={review.id} className="reflect-goal-return-entry reflect-goal-review-entry">
            <ReflectDetailRow kind={review.instructor ? 'coach' : 'analytic'}>
              <strong>{review.instructor ? 'Инструктор цели' : 'Анализ Reflect'}</strong>
              <p>{review.text}</p>
            </ReflectDetailRow>
            <GoalAssessmentDetails assessment={review.assessment}/>
            {identityContext&&<SourceReplyIdentity {...identityContext} sessionId={goal.sessionId}
              answerId={review.id} expectedText={review.text} expectedSourceTurnId={review.sourceTurnId}/>}
            {review.question && <ReflectDetailRow kind="information"><p><strong>Нужно уточнить:</strong> {review.question}</p></ReflectDetailRow>}
            {onOpenSession && <button type="button" className="reflect-goal-source-link reflect-detail-source-link"
              onClick={() => onOpenSession(goal.sessionId, review.id)}>
              <ReflectContentIcon kind="session" size={16}/><span>Открыть ответ Reflect</span>
            </button>}
          </article>)}
        </SmoothDisclosure>
      )}
      {returnEntries.length > 0 && (
        <SmoothDisclosure label={`Ваши возвращения к цели (${returnEntries.length})`} iconKind="return" className="reflect-goal-return-log reflect-goal-review-log">
          <p className="reflect-goal-purpose">
            Это ваши записи из сохранённого сеанса. Они не меняют статус цели
            и не считаются независимой проверкой результата.
          </p>
          {[...returnEntries].reverse().map((entry, index) => (
            <article key={entry.id || `return-${index}`} className="reflect-goal-return-entry">
              <ReflectDetailRow kind="return"><strong>Что изменилось (по вашим словам)</strong><p>{entry.text}</p></ReflectDetailRow>
              {typeof entry.nextStep === 'string' && entry.nextStep.trim() && (
                <ReflectDetailRow kind="goal"><p><strong>Ваш следующий шаг:</strong> {entry.nextStep}</p></ReflectDetailRow>
              )}
            </article>
          ))}
        </SmoothDisclosure>
      )}

      {error && <p role="alert" className="reflect-goal-error">{error}</p>}
      {busy && <p role="status" className="reflect-goal-feedback">Сохранение…</p>}
      {!busy && notice && <p role="status" className="reflect-goal-feedback">{notice}</p>}
    </article>
  );
}

export default function Goals({
  goals = [], sessions = [], userId, onAppend, onFeedback,
  onOpenSession, onOpenGoalReturn, onSetArchived, onOpenGoals, focusGoalId = null, replyIdentityEnabled=false
}) {
  const writer = useGoalWriter(userId);
  const [draft, setDraft] = useState(DEFAULT_DRAFT);
  const [newStep, setNewStep] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const [selectedStatus, setSelectedStatus] = useState('active');
  const [confirmedGoals, setConfirmedGoals] = useState([]);
  const [createError, setCreateError] = useState('');
  const [createNotice, setCreateNotice] = useState('');
  const [creating, setCreating] = useState(false);
  const busyRef = useRef(false);
  const pendingId = useRef(null);
  const currentUserRef = useRef(userId);
  currentUserRef.current = userId;
  useEffect(() => {
    pendingId.current = null;
    setCreateError('');
    setCreateNotice('');
  }, [userId]);

  // A transaction-confirmed goal may precede the subscription event. Show it
  // once by its allocated ID, then retire the echo at authoritative readback.
  // Never carry a former account's echo into another UID.
  useEffect(() => {
    setConfirmedGoals(current => {
      const remaining = current.filter(entry =>
        entry.ownerUid === userId && !goals.some(goal => goal.id === entry.id)
      );
      return remaining.length === current.length ? current : remaining;
    });
  }, [goals, userId]);

  const visibleGoals = useMemo(() => {
    const known = new Set(goals.map(goal => goal.id));
    return [
      ...confirmedGoals.filter(entry => entry.ownerUid === userId && !known.has(entry.id)),
      ...goals
    ];
  }, [goals, confirmedGoals, userId]);
  const groups = useMemo(() => [
    ...STATUS.map(([status, title]) => ({
      status, title, items: visibleGoals.filter(goal =>
        !isArchivedRecord(goal) && statusOf(goal) === status)
    })),
    { status: 'archive', title: 'Архив', items: visibleGoals.filter(isArchivedRecord) }
  ], [visibleGoals]);
  const currentGroup = groups.find(group => group.status === selectedStatus) || groups[0];
  const proposals = useMemo(() => buildGoalSuggestionItems(sessions), [sessions]);
  const workspaceGroups = groupGoalWorkspace(currentGroup.items, selectedStatus === 'active' ? proposals : [], sessions);
  useEffect(() => {
    if (!focusGoalId) return;
    const goal = visibleGoals.find(item => item.id === focusGoalId);
    if (goal) setSelectedStatus(isArchivedRecord(goal) ? 'archive' : statusOf(goal));
  }, [focusGoalId, visibleGoals]);

  const addDraftStep = () => {
    const text = newStep.trim();
    if (!text || !userId) return;
    setDraft(current => ({
      ...current, subItems: [
        ...current.subItems, { id: newSubtaskId(userId), text, completed: false }
      ]
    }));
    setNewStep('');
  };

  const submit = async event => {
    event.preventDefault();
    if (busyRef.current || !userId || !draft.text.trim()) return;
    busyRef.current = true;
    setCreating(true);
    setCreateNotice('');
    setCreateError('');
    const owner = userId;
    const savedDraft = {
      ...draft,
      subItems: draft.subItems.map(item => ({ ...item }))
    };
    try {
      let id;
      await writer.run(() => {
        pendingId.current ||= newGoalId(owner);
        id = pendingId.current;
        return createGoal(owner, id, savedDraft, ...writer.guardArgs);
      });
      if (currentUserRef.current !== owner || !writer.current()) return;
      setConfirmedGoals(current => [
        ...current.filter(entry => entry.id !== id),
        {
          ...savedDraft, id, ownerUid: owner,
          text: savedDraft.text.trim(), type: savedDraft.type,
          status: 'active', completed: false, reflections: []
        }
      ]);
      setDraft(DEFAULT_DRAFT);
      setNewStep('');
      setAdvanced(false);
      setSelectedStatus('active');
      pendingId.current = null;
      setCreateNotice('Цель сохранена');
    } catch (failure) {
      if (currentUserRef.current === owner && writer.current()) {
        setCreateError(failure?.message || 'Цель не сохранилась. Проверьте соединение и повторите.');
      }
    } finally {
      busyRef.current = false;
      if (currentUserRef.current === owner && writer.current()) setCreating(false);
    }
  };

  const identityContext={sessions,userId,enabled:replyIdentityEnabled};
  const renderGoal = goal => {
            const source = sessions.find(session => session.id === goal.sessionId);
            const decision = source?.recommendationDecisions?.[goal.sourceRecommendationKey];
            const canOpenReturn = !isArchivedRecord(goal) &&
              source && !isArchivedRecord(source) &&
              goal.sourceType === 'user-accepted-ai-recommendation' &&
              decision?.status === 'accepted' && !decision.goalRemovedAt &&
              decision.goalId === goal.id &&
              decision.assistantMessageId === goal.sourceAssistantMessageId;
            const returnEntries = Array.isArray(source?.returnCheckIns)
              ? source.returnCheckIns.filter(entry =>
                entry?.type === 'return-check-in' &&
                entry.author === 'user' &&
                entry.goalId === goal.id &&
                typeof entry.text === 'string'
              ) : [];
            if (selectedStatus === 'archive') return (
              <article key={`${userId}:${goal.id}`} className="reflect-goal-card reflect-goal-archived"
                aria-label={goal.text || 'Архивная цель'}>
                <h4>{goal.text || 'Архивная цель'}</h4>
                {goal.purpose && <p className="reflect-goal-purpose">{goal.purpose}</p>}
                <p>Статус на момент архива: {STATUS.find(([key]) => key === statusOf(goal))?.[1] || 'Не указан'}</p>
                {goal.checklistFeedback?.comment && <p className="reflect-goal-purpose">
                  Ваш итог: {goal.checklistFeedback.comment}</p>}
                {goal.sourceType==='user-accepted-ai-recommendation'&&<SourceReplyIdentity {...identityContext}
                  sessionId={goal.sessionId} answerId={goal.sourceAssistantMessageId} goal={goal}/>}
                {goal.sessionId && onOpenSession && <button type="button"
                  onClick={() => onOpenSession(goal.sessionId, goal.sourceAssistantMessageId || null)}>
                  Открыть исходный сеанс</button>}
                {onSetArchived && <ArchiveAction archived subject={`цель «${goal.text}»`}
                  onCommit={next => onSetArchived(goal.id, next)}/>}
              </article>
            );
            return <GoalCard key={`${userId}:${goal.id}`}
              goal={goal} userId={userId} identityContext={identityContext}
              returnEntries={returnEntries}
              goalReviews={savedGoalReviews(source, [goal])}
              onAppend={onAppend} onFeedback={onFeedback}
              onSetArchived={onSetArchived}
              onOpenSession={onOpenSession}
              onOpenGoalReturn={canOpenReturn ? onOpenGoalReturn : undefined}
              focused={goal.id === focusGoalId}/>;

  };

  return (
    <section className="reflect-goals-workspace reflect-goals-focused" aria-label="Цели и задачи">
      <header className="reflect-goals-focus-header">
        <h2><Target size={19} aria-hidden="true" /> Ваши цели</h2>
        <span aria-label="Количество целей">Всего {visibleGoals.length} · предложений {proposals.length}</span>
      </header>

      <form onSubmit={submit} className="reflect-goals-creator reflect-goals-creator--compact" aria-label="Самостоятельная цель вручную">
        <div className="reflect-goal-create-heading"><strong>Самостоятельная цель</strong><span>Ручное создание</span></div>
        <div className="reflect-goals-compose-row">
          <label className="sr-only" htmlFor="reflect-goal-name">Название цели</label>
          <input id="reflect-goal-name" type="text" required maxLength={240}
            placeholder="Новая цель…"
            value={draft.text} disabled={creating}
            onChange={event => {
              setCreateNotice('');
              setDraft(value => ({ ...value, text: event.target.value }));
            }} />
          <button type="button" className="reflect-goals-options-toggle"
            aria-label="Дополнительные параметры цели" aria-controls="reflect-goals-advanced"
            aria-expanded={advanced} title="Параметры цели"
            onClick={() => setAdvanced(open => !open)} disabled={creating}>
            <SlidersHorizontal size={18} aria-hidden="true"/>
          </button>
          <button className="reflect-goals-submit-compact" type="submit"
            aria-label="Создать цель" title="Создать цель"
            disabled={creating || !draft.text.trim()}>
            {creating ? <span className="sr-only">Сохранение…</span> : <Plus size={19} aria-hidden="true"/>}
          </button>
        </div>

        <div className="reflect-disclosure-content reflect-goals-advanced-motion"
          data-open={advanced} aria-hidden={!advanced}>
          <div className="reflect-disclosure-inner">
          <div id="reflect-goals-advanced" className="reflect-goals-advanced">
            <div className="reflect-goal-type-picker" role="group" aria-label="Тип цели">
              <button type="button" aria-pressed={draft.type === 'checklist'}
                onClick={() => setDraft(value => ({ ...value, type: 'checklist' }))}>
                Задачи и шаги
              </button>
              <button type="button" aria-pressed={draft.type === 'reflection'}
                onClick={() => setDraft(value => ({ ...value, type: 'reflection' }))}>
                Рефлексия
              </button>
            </div>
            <div className="reflect-goals-fields">
              <label>Зачем это нужно? <span>(необязательно)</span>
                <textarea rows={2} maxLength={1000} placeholder="Что изменится в результате?"
                  value={draft.purpose} onChange={event =>
                    setDraft(value => ({ ...value, purpose: event.target.value }))} />
              </label>
              <ReflectDatePicker label="Срок (необязательно)" value={draft.dueDay}
                onChange={dueDay => setDraft(value => ({ ...value, dueDay }))}/>
            </div>
            {draft.type === 'checklist' && (
              <div className="reflect-goals-draft-steps">
                {draft.subItems.map((item, index) => (
                  <div key={item.id} className="reflect-goals-draft-step">
                    <Check size={15} aria-hidden="true" /> {item.text}
                    <button type="button" aria-label={'Удалить черновую подзадачу: ' + item.text}
                      onClick={() => setDraft(value => ({
                        ...value, subItems: value.subItems.filter((_, i) => i !== index)
                      }))}><X size={16}/></button>
                  </div>
                ))}
                <div className="reflect-goal-subcreate">
                  <input aria-label="Шаг новой цели" value={newStep} maxLength={240}
                    onChange={event => setNewStep(event.target.value)}
                    placeholder="Добавить подзадачу"/>
                  <button type="button" disabled={!newStep.trim()} aria-label="Добавить шаг"
                    onClick={addDraftStep}><Plus size={17}/></button>
                </div>
              </div>
            )}
          </div>
          </div>
        </div>
        {createError && <p role="alert" className="reflect-goal-error">{createError}</p>}
        {createNotice && <p role="status" className="reflect-goal-feedback">{createNotice}</p>}
      </form>

      <div className="reflect-goals-focus-tabs" role="tablist" aria-label="Фильтр статуса целей">
        {groups.map(group => (
          <button key={group.status} role="tab" type="button"
            id={'reflect-goals-tab-' + group.status}
            aria-selected={selectedStatus === group.status}
            aria-controls="reflect-goals-current-panel"
            onClick={() => setSelectedStatus(group.status)}>
            {group.title} <span>{group.items.length}</span>
          </button>
        ))}
      </div>
      <section className="reflect-goals-board reflect-goals-board--focused"
        id="reflect-goals-current-panel" role="tabpanel"
        aria-labelledby={'reflect-goals-tab-' + currentGroup.status}>
        <div key={selectedStatus} className="reflect-goals-column reflect-goals-column--animate">
          {workspaceGroups.length === 0 && (
            <p className="reflect-goals-empty">
              {selectedStatus === 'active'
                ? 'Активных целей пока нет. Добавьте первую выше.'
                : 'В этом разделе пока нет целей.'}
            </p>
          )}
          {workspaceGroups.map(group => (
            <section key={group.key}
              className={`reflect-goal-source-group ${group.sessionId ? 'reflect-inbox-session reflect-diary-group' : 'reflect-goal-source-group--standalone'}`}
              aria-label={group.sessionId ? 'Цели сеанса: ' + group.title : group.title}>
              <header className="reflect-inbox-session-header reflect-goal-source-heading">
                {group.sessionId && <span className="reflect-diary-day-marker" aria-hidden="true"/>}
                <div className="reflect-inbox-session-identity">
                  <span className="reflect-inbox-session-label">
                    <ReflectContentIcon kind={group.sessionId ? 'session' : 'goal'} size={16}/>
                    {group.sessionId ? 'Цели сеанса' : 'Без привязки к сеансу'}
                  </span>
                  <h3>{group.title}</h3>
                  <div className="reflect-inbox-session-counts">
                    <span>Сохранено: <strong>{group.goals.length}</strong></span>
                    {group.proposals.length > 0 && <span>Предложения: <strong>{group.proposals.length}</strong></span>}
                  </div>
                </div>
                {group.source && onOpenSession && <button type="button" className="reflect-inbox-source"
                  onClick={() => onOpenSession(group.sessionId,null)}>Открыть сеанс</button>}
              </header>
              {group.goals.map(goal => <div key={goal.id} className={group.sessionId ? 'reflect-diary-event' : 'reflect-goal-standalone-entry'}>
                {group.sessionId && <span className="reflect-diary-event-marker" data-kind="goal" aria-hidden="true"/>}
                {renderGoal(goal)}
              </div>)}
              <GoalSuggestions items={group.proposals} sessions={sessions} userId={userId} replyIdentityEnabled={replyIdentityEnabled}
                onNewGoalId={() => newGoalId(userId)}
                onOpenGoals={id => {setSelectedStatus('active'); onOpenGoals?.(id);}}
                onOpenSession={onOpenSession}/>
            </section>
          ))}
        </div>
      </section>
    </section>
  );
}
