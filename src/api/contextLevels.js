/** Owner-facing limits mirrored by the server. Selection is NOT consent. */
export const CONTEXT_LEVELS = Object.freeze({
  optimal: Object.freeze({ label: 'Оптимальный', maxTurns: 2, maxBytes: 400 }),
  detailed: Object.freeze({ label: 'Подробный', maxTurns: 4, maxBytes: 800 }),
  deep: Object.freeze({ label: 'Глубокий', maxTurns: 6, maxBytes: 1100 })
});
export const DEFAULT_CONTEXT_LEVEL = 'optimal';
export function contextLevelPolicy(value) {
  if (typeof value !== 'string' || !Object.hasOwn(CONTEXT_LEVELS, value)) {
    throw new Error('invalid-context-level');
  }
  return CONTEXT_LEVELS[value];
}

// Ordinary reply coverage is a numerical server result, never a client
// request parameter. Missing legacy metadata is unknown, not full history.
export function normalizeContextCoverage(value, excerptCount) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).sort().join(',') !== 'availableTurns,clippedTurns,omittedTurns' ||
      !Number.isSafeInteger(excerptCount) || excerptCount < 1 || excerptCount > 6 ||
      !Number.isSafeInteger(value.availableTurns) || value.availableTurns < excerptCount ||
      value.availableTurns > 999 || value.omittedTurns !== value.availableTurns - excerptCount ||
      !Number.isSafeInteger(value.clippedTurns) || value.clippedTurns < 0 ||
      value.clippedTurns > excerptCount) return null;
  return Object.freeze({availableTurns:value.availableTurns,
    omittedTurns:value.omittedTurns, clippedTurns:value.clippedTurns});
}
