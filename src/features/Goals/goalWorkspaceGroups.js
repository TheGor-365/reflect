// Presentation-only projection. Stable saved source ID, never title/date adjacency.
export function groupGoalWorkspace(goals = [], proposals = [], sessions = []) {
  const sourceById = new Map(sessions.map(s => [s.id, s]));
  const groups = new Map();
  const group = sessionId => {
    const id = typeof sessionId === 'string' && sessionId.trim() ? sessionId : null;
    const key = id === null ? 'standalone' : 'session:' + id;
    if (!groups.has(key)) {
      const source = id === null ? null : sourceById.get(id);
      groups.set(key, { key, sessionId: id, source,
        title: id === null ? 'Самостоятельные цели' :
          (source?.title?.trim?.() || 'Исходный сеанс недоступен'),
        goals: [], proposals: [] });
    }
    return groups.get(key);
  };
  for (const goal of goals) group(goal.sessionId).goals.push(goal);
  for (const proposal of proposals) {
    if (typeof proposal.sessionId === 'string' && proposal.sessionId.trim())
      group(proposal.sessionId).proposals.push(proposal);
  }
  return [...groups.values()].sort((a,b) =>
    Number(b.sessionId === null) - Number(a.sessionId === null));
}
