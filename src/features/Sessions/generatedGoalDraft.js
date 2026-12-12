import { isDateOnly } from '../Goals/goalDomain';
import { isSupportedInteraction } from './interactionVersions';

// Read only the complete persisted model proposal paired with a single source
// recommendation. Legacy titles/answer text never become fabricated AI goals.
const text = (x,max,empty=false) => typeof x === 'string' && x.length <= max &&
  (empty || Boolean(x.trim())) && !/[\u0000-\u001f\u007f]/.test(x);
const refs = x => Array.isArray(x) && x.length === 1 && x[0] === 'current-message';
export function readGeneratedGoalDraft(interaction,index) {
  if (!isSupportedInteraction(interaction) || index !== 0 ||
      !Array.isArray(interaction.recommendationCandidates) ||
      interaction.recommendationCandidates.length !== 1 ||
      !refs(interaction.recommendationCandidates[0]?.sourceRefs) ||
      !Array.isArray(interaction.goalCandidates) || interaction.goalCandidates.length !== 1) return null;
  const g=interaction.goalCandidates[0];
  if (!g || typeof g !== 'object' || Array.isArray(g) || Object.keys(g).length !== 6 ||
      !text(g.title,120) || !text(g.purpose,350,true) || !text(g.step,240) ||
      !text(g.criteria,350) || !refs(g.sourceRefs) ||
      !(g.dueDay === '' || isDateOnly(g.dueDay))) return null;
  return {title:g.title.trim(),purpose:g.purpose.trim(),step:g.step.trim(),
    criteria:g.criteria.trim(),dueDay:g.dueDay};
}
