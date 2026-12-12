// Optional local UX suggestion only. Never a server decision, authorization,
// diagnosis or automatic switch. Inspect only the current unsent draft.
const MODES=new Set(['reflection','support','coach','companion','analytic']);
export function manualModeSuggestion(message,configuredMode,accountMode){
  const mode=configuredMode==='account'?accountMode:configuredMode;
  if(!MODES.has(mode)||typeof message!=='string'||message.length>1400)return null;
  const text=message.trim().toLowerCase();
  let method,reason;
  if(/без советов|просто (?:хочу )?(?:выговориться|высказаться)|не (?:хочу|нужны?|надо|нужно).{0,24}(?:совет|рекомендац)|^(?:поддержи|поддержите)(?:[\s,.!?]|$)/u.test(text)){
    method='support';reason='Вы просите выслушать или поддержать.';
    if(mode==='reflection'||mode==='companion')return null;
  }else if(/^(?:составь|составьте|предложи|предложите|дай|дайте|разработай|разработайте).{0,45}(?:план|следующий шаг)(?:[\s,.!?]|$)/u.test(text)){
    method='coach';reason='В сообщении прямо запрошен план или следующий шаг.';
  }else if(/^(?:сравни|сравните|взвесь|помоги выбрать)(?:[\s,.!?]|$)/u.test(text)){
    method='analytic';reason='В сообщении прямо запрошено сравнение вариантов.';
  }else return null;
  return method===mode?null:{method,reason,configuredMode:mode};
}
