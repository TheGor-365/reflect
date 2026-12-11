import { isArchivedRecord } from '../Archive/archiveSelectors';
import { dueDayOf, statusOf } from '../Goals/goalDomain';

const idOk = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const clean = value => typeof value === 'string' ? value.trim() : '';
export const GOAL_REVIEW_VERSION = 'reflect.goal-review.v1';

export function acceptedReviewGoal(session, goals, goalId, allowArchived = false) {
  if (!idOk(session?.id) || !idOk(goalId) || (!allowArchived && isArchivedRecord(session))) return null;
  const matches = (Array.isArray(goals) ? goals : []).filter(goal => goal?.id === goalId);
  if (matches.length !== 1) return null;
  const goal = matches[0];
  const decision = session.recommendationDecisions?.[goal.sourceRecommendationKey];
  return (allowArchived || !isArchivedRecord(goal)) && goal.sessionId === session.id &&
    goal.sourceType === 'user-accepted-ai-recommendation' &&
    idOk(goal.sourceAssistantMessageId) && decision?.status === 'accepted' &&
    !decision.goalRemovedAt && decision.goalId === goal.id &&
    decision.assistantMessageId === goal.sourceAssistantMessageId ? goal : null;
}

// Selected owner-loaded goal snapshot and only its own saved observations.
// The owner deliberately initiates the current-session request.
export function buildGoalReviewRequest(session, goals, goalId, comment = '') {
  const goal = acceptedReviewGoal(session, goals, goalId);
  if (!goal || !clean(goal.text)) throw Error('Связь цели с исходным сеансом не подтверждена.');
  const steps = Array.isArray(goal.subItems) ? goal.subItems : [];
  const observations = (Array.isArray(session.returnCheckIns) ? session.returnCheckIns : [])
    .filter(entry => entry?.type === 'return-check-in' && entry.author === 'user' &&
      entry.goalId === goal.id && clean(entry.text));
  const message = [
    'Автоматический запрос Reflect по действию владельца. Проанализируй сохранённое состояние цели: отдели выполненные шаги от подтверждённого результата, не выдумывай факты, предложи следующий шаг или нужный вопрос.',
    'Цель: ' + clean(goal.text),
    clean(goal.purpose) && 'Назначение: ' + clean(goal.purpose),
    'Критерий: ' + (clean(goal.successCriteria) || 'не задан'),
    'Статус: ' + statusOf(goal),
    dueDayOf(goal) && 'Срок: ' + dueDayOf(goal),
    ...steps.map(step => (step?.completed === true ? '[x] ' : '[ ] ') + (clean(step?.text) || 'текст недоступен')),
    ...observations.map(entry => 'Наблюдение владельца: ' + clean(entry.text) +
      (clean(entry.nextStep) ? ' / шаг: ' + clean(entry.nextStep) : '')),
    clean(goal.checklistFeedback?.comment) && 'Комментарий к итогу: ' + clean(goal.checklistFeedback.comment),
    clean(comment) && 'Дополнение владельца: ' + clean(comment)
  ].filter(Boolean).join('\n');
  // Fail closed instead of truncating potentially decisive evidence.
  if (message.length > 1400 || new TextEncoder().encode(message).length > 2000)
    throw Error('Данные цели превышают текущую ёмкость запроса Reflect. Анализ не отправлен; данные не изменены.');
  return { message, goalReview: { version: GOAL_REVIEW_VERSION, goalId: goal.id,
    sourceAssistantMessageId: goal.sourceAssistantMessageId } };
}

// Read-only saved transcript projection, not signed proof of payment,
// provider settlement, or authority to mutate the goal.
export function savedGoalReviews(session, goals) {
  const history = Array.isArray(session?.chatHistory) ? session.chatHistory : [];
  const counts = new Map();
  for (const turn of history) if (idOk(turn?.id)) counts.set(turn.id, (counts.get(turn.id) || 0) + 1);
  const result = [];
  for (const turn of history) {
    if (turn?.role !== 'user' || !idOk(turn.id) || counts.get(turn.id) !== 1 ||
        turn.goalReview?.version !== GOAL_REVIEW_VERSION || !clean(turn.content)) continue;
    const goal = acceptedReviewGoal(session, goals, turn.goalReview.goalId, true);
    if (!goal || goal.sourceAssistantMessageId !== turn.goalReview.sourceAssistantMessageId) continue;
    const replies = history.filter(answer => answer?.role === 'assistant' &&
      answer.sourceTurnId === turn.id && idOk(answer.id) && counts.get(answer.id) === 1 && clean(answer.content));
    if (replies.length !== 1) continue;
    const answer = replies[0];
    result.push({ id: answer.id, sourceTurnId: turn.id, goalId: goal.id,
      title: goal.text, text: answer.content, timestamp: answer.timestamp,
      ...(answer.goalInstructorVersion==='reflect.goal-instructor.v1'?{instructor:true,question:typeof answer.interaction?.clarifyingQuestion==='string'?answer.interaction.clarifyingQuestion:''}:{}),
      goalArchived: isArchivedRecord(goal) });
  }
  return result;
}
