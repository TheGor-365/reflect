import { sessionDisplayTitle } from '../Diary/diaryPresentation';
import { readableSessionDate } from '../Sessions/sessionLibrary';
import { isSupportedInteraction } from '../Sessions/interactionVersions';
import { isArchivedRecord, isArchivedRecommendation } from '../Archive/archiveSelectors';

const VALID_STATUS = new Set(['accepted', 'saved', 'postponed', 'dismissed']);
const STATUS_RANK = Object.freeze({
  pending: 0, saved: 1, postponed: 2, accepted: 3, dismissed: 4
});
const safeText = value => typeof value === 'string' ? value.trim() : '';
const refOk = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);

/**
 * Only show source-linked, already persisted model output. Legacy prose and
 * unrelated diary entries are never classified into fabricated actions.
 * Status sorting means "needs a decision", NOT a model-derived importance score.
 */
export function buildRecommendationInbox(sessions = []) {
  const recommendations = [];
  const clarifications = [];
  if (!Array.isArray(sessions)) return { recommendations, clarifications, pendingCount: 0 };

  for (const session of sessions) {
    if (!refOk(session?.id) || !Array.isArray(session.chatHistory)) continue;
    const title = sessionDisplayTitle(session);
    const history = session.chatHistory;
    const decisions = session.recommendationDecisions || {};
    for (let i = 0; i < history.length; i++) {
      const turn = history[i];
      const interaction = turn?.interaction;
      if (turn?.role !== 'assistant' || !refOk(turn.id) ||
          !isSupportedInteraction(interaction)) continue;

      const preceding = history.slice(0, i).reverse().find(item =>
        item?.role === 'user' && refOk(item.id));
      if (!preceding) continue; // No provable owner-authored source turn.

      const date = readableSessionDate(turn.timestamp) ||
        readableSessionDate(session.updatedAt) ||
        readableSessionDate(session.createdAt);
      const hypotheses = Array.isArray(interaction.insights)
        ? interaction.insights.filter(item => safeText(item)).slice(0, 2) : [];
      const reviews = session.hypothesisReviews || {};
      const reviewed = hypotheses.reduce((count, _hypothesis, index) =>
        count + (Number.isInteger(reviews[`h-${turn.id}-${index}`]?.grade) ? 1 : 0), 0);
      const challenged = hypotheses.reduce((count, _hypothesis, index) => {
        const grade = reviews[`h-${turn.id}-${index}`]?.grade;
        return count + (Number.isInteger(grade) && grade <= 1 ? 1 : 0);
      }, 0);
      const base = {
        sessionId: session.id, sessionTitle: title,
        sourceSessionArchived: isArchivedRecord(session),
        assistantMessageId: turn.id, sourceMessageId: preceding.id,
        sourceExcerpt: safeText(preceding.content).slice(0, 260),
        hypothesisCount: hypotheses.length, reviewedCount: reviewed,
        challengedCount: challenged,
        contextScope: 'current-message',
        date, unknowns: Array.isArray(interaction.unknowns)
          ? interaction.unknowns.filter(x => safeText(x)).slice(0, 2) : []
      };

      const clarification = safeText(interaction.clarifyingQuestion);
      // Conversation continuation is not proof that a particular question
      // was answered. Keep its source visible, but distinguish historical
      // questions from fresh prompts in the notification count.
      const hasLaterUserTurn = history.slice(i + 1).some(next =>
        next?.role === 'user' && refOk(next.id) && safeText(next.content));
      if (clarification) {
        clarifications.push({
          ...base, id: session.id + ':' + turn.id + ':clarify',
          question: clarification, hasLaterUserTurn
        });
      }

      const candidates = Array.isArray(interaction.recommendationCandidates)
        ? interaction.recommendationCandidates.slice(0, 2) : [];
      candidates.forEach((item, index) => {
        if (!safeText(item?.title) || !safeText(item?.rationale) ||
            !Array.isArray(item.sourceRefs) ||
            !item.sourceRefs.includes('current-message')) return;
        const key = `r-${turn.id}-${index}`;
        const decision = decisions[key];
        const status = VALID_STATUS.has(decision?.status) ? decision.status : 'pending';
        recommendations.push({
          ...base, id: session.id + ':' + key,
          index, title: safeText(item.title), rationale: safeText(item.rationale),
          status, goalId: refOk(decision?.goalId) ? decision.goalId : null,
          ...(decision?.archivedAt != null ? { archivedAt: decision.archivedAt } : {})
        });
      });
    }
  }
  const mostRecent = (a, b) => (b.date?.getTime() ?? 0) - (a.date?.getTime() ?? 0);
  recommendations.sort((a, b) =>
    STATUS_RANK[a.status] - STATUS_RANK[b.status] ||
    mostRecent(a, b) || a.id.localeCompare(b.id));
  clarifications.sort((a, b) => mostRecent(a, b) || a.id.localeCompare(b.id));
  const pendingCount = recommendations.filter(x =>
    x.status === 'pending' && !isArchivedRecommendation(x)).length +
    clarifications.filter(x => !x.sourceSessionArchived && !x.hasLaterUserTurn).length;
  return { recommendations, clarifications, pendingCount };
}

/** Presentation only: group already filtered, source-linked items by stable session ID.
 * Never merge equal titles or infer a source from text. Preserve item order inside each status.
 */
export function groupRecommendationInbox(recommendations, clarifications) {
  const groups = new Map();
  for (const [items, kind] of [[recommendations, 'recommendations'], [clarifications, 'clarifications']]) {
    for (const item of items) {
      let group = groups.get(item.sessionId);
      if (!group) {
        group = { id: item.sessionId, title: item.sessionTitle,
          pending: [], decided: [], clarifications: [], latest: item };
        groups.set(item.sessionId, group);
      }
      const date = item.date?.getTime() ?? 0;
      const latestDate = group.latest.date?.getTime() ?? 0;
      if (date > latestDate || (date === latestDate && item.id.localeCompare(group.latest.id) < 0)) {
        group.latest = item;
      }
      if (kind === 'clarifications') group.clarifications.push(item);
      else if (item.status === 'pending') group.pending.push(item);
      else group.decided.push(item);
    }
  }
  return [...groups.values()].sort((a, b) =>
    (b.latest.date?.getTime() ?? 0) - (a.latest.date?.getTime() ?? 0) || a.id.localeCompare(b.id));
}
