// Stable categories from the server. No raw provider details, balances or
// distinction between another owner's usage and shared project exhaustion.
export const AI_CAPACITY_EXPLANATIONS = Object.freeze({
  'reflect-rate-limited': 'Сработал минутный лимит запросов Reflect. Проверьте статус ответа; после паузы можно снова оценить доступность.',
  'reflect-daily-request-limit': 'Исчерпан суточный лимит запросов Reflect. Новая генерация возможна после обновления лимита по UTC.',
  'reflect-token-limit': 'Недостаточно суточного лимита токенов Reflect для полного запроса. Проверьте статус ответа; уменьшение объёма контекста может помочь.',
  'reflect-budget-limit': 'Финансовый лимит Reflect не позволяет зарезервировать этот запрос. Проверьте статус ответа и доступность лимита.'
});
export const AI_CAPACITY_CODES = Object.freeze(Object.keys(AI_CAPACITY_EXPLANATIONS));
