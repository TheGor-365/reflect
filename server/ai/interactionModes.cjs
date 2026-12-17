"use strict";

/**
 * Reflect M4 mode contract. User-selected preference, NEVER a consent grant,
 * medical credential, provider choice, permission to write, or history scope.
 *
 * Enforced by server prompt and post-response validation; user text cannot
 * override this policy. No extra provider calls, no new storage schema.
 */
const MODES = Object.freeze(["reflection", "support", "coach", "companion", "analytic"]);
const MODES_POLICY = Object.freeze({
  reflection: Object.freeze({
    label: "Рефлексия",
    directives: Object.freeze([
      "Помогай человеку заметить собственные мысли, ценности, факты и альтернативные трактовки.",
      "Не делай вывод о скрытых мотивах. Уточняй существенную неопределённость, не навязывая вывод."
    ]),
    allowRecommendationCards: true
  }),
  support: Object.freeze({
    label: "Поддержка",
    directives: Object.freeze([
      "Начни с внимательного признания чувства и границ понимания ситуации.",
      "Не выдавай диагнозов, успокоительных гарантий, обязательных шагов и непрошенных советов.",
      "Если владелец прямо просит план, обсуди варианты словами, но не создавай карточек действий."
    ]),
    allowRecommendationCards: false
  }),
  coach: Object.freeze({
    label: "Коучинг",
    directives: Object.freeze([
      "Помогай сформулировать цель самого человека, ограничения и проверяемый следующий шаг.",
      "Не обещай результат, не создавай цель автоматически и не заменяй выбор владельца.",
      "Карточка действия допустима только если отдельно разрешена владельцем, опирается на факты текущего сообщения и прошла серверный evidence gate."
    ]),
    allowRecommendationCards: true
  }),
  companion: Object.freeze({
    label: "Собеседник",
    directives: Object.freeze([
      "Поддерживай естественный непринуждённый разговор, не превращай каждую реплику в анализ или план.",
      "Не утверждай, что ты человек, друг вне приложения, что обладаешь чувствами или знаешь чужие мысли.",
      "Не побуждай к социальной изоляции или эмоциональной зависимости от ассистента."
    ]),
    allowRecommendationCards: false
  }),
  analytic: Object.freeze({
    label: "Аналитика",
    directives: Object.freeze([
      "Разделяй проверенные слова владельца, предположения, неизвестное и альтернативные варианты.",
      "Помогай сравнивать критерии, плюсы/минусы и ограничения, без ложных количественных вероятностей.",
      "Не переходи от анализа к автоматическому созданию карточки действия или цели."
    ]),
    allowRecommendationCards: false
  })
});

function modePolicy(value) {
  return Object.hasOwn(MODES_POLICY, value) ? MODES_POLICY[value] : null;
}
function modePrompt(mode) {
  const policy = modePolicy(mode);
  if (!policy) return null;
  return Object.freeze([
    "Режим продукта: " + policy.label + " (" + mode + ").",
    ...policy.directives,
    "Приоритет всегда за глобальными ограничениями безопасности, " +
      "согласием пользователя и evidence gate."
  ]);
}
// Explicit semantic cues, not inferred diagnoses, probabilities or model
// self-reported intentions. Only the current message and already approved
// complete owner excerpts may participate. No provider call or data read.
const ROUTER_VERSION="reflect.semantic-router.v1";
const AUTO_REASONS=Object.freeze({
  "listen-only":["support","companion"],"emotional-support":["support","reflection"],
  "explicit-plan":["coach","analytic"],"compare-options":["analytic","reflection"],
  "casual-dialogue":["companion","reflection"],"self-understanding":["reflection","support"],
  "ambiguous-purpose":["reflection","support"]
});
function routingDecision(reason){
  const candidates=AUTO_REASONS[reason];
  return Object.freeze({version:ROUTER_VERSION,method:candidates[0],reasonCode:reason,candidates:Object.freeze([...candidates])});
}
function explicitPurpose(message){
  const text=message.toLowerCase();
  // Explicit limits override positive task cues. Do not turn distress
  // into a productivity request. Quoted history never overrides a new intent.
  if(/без советов|не (?:хочу|нужны?|давай|предлагай|надо|нужно).{0,32}(?:совет|решени|план|рекомендац)|просто (?:хочу )?(?:выговориться|высказаться|поговорить)|just listen|no advice|need to vent/u.test(text))return "listen-only";
  if(/(?:поддержи|поддержите|мне нужна поддержка|побудь со мной|мне тяжело|мне очень плохо|чувствую себя одиноко|i need support|i feel overwhelmed)/u.test(text))return "emotional-support";
  if(/(?:помоги|помогите|хочу|давай|давайте).{0,45}(?:понять себя|разобраться в себе|понять свои чувства|разобраться в чувствах)|почему я (?:злюсь|обижаюсь|тревожусь|чувствую)|help me understand (?:myself|my feelings)/u.test(text))return "self-understanding";
  if(/(?:составь|составьте|предложи|предложите|дай|дайте|разработай|разработайте).{0,45}(?:план|следующий шаг)|помоги.{0,35}(?:разбить на шаги|сформулировать цель|выработать привычку)|how (?:can|should) i (?:plan|start)|make (?:me )?a plan/u.test(text))return "explicit-plan";
  if(/сравни|сравните|взвесь|плюсы и минусы|стоит ли|не могу решить|помоги выбрать|compare |pros and cons|help me decide/u.test(text))return "compare-options";
  if(/^(?:привет|здравствуй|доброе утро|добрый вечер|hello|hi)[!.?\s]*$|давай поболтаем|просто поболтаем|let.s chat/u.test(text))return "casual-dialogue";
  return null;
}
function resolveAutoMode(message,approvedTurns=[]){
  if(typeof message!=="string")throw Error("invalid-routing-message");
  const direct=explicitPurpose(message);
  if(direct)return routingDecision(direct);
  // A short, explicit continuation may inherit the most recent complete
  // owner request; truncated/assistant excerpts and older requests are not
  // substitutes for the owner's latest words. Unclear new purpose is safe.
  if(/^(?:да[,.\s]*)?(?:продолжим|продолжай|давай дальше|и что дальше|continue|go on)[!.?\s]*$/iu.test(message.trim())&&Array.isArray(approvedTurns)){
    const last=approvedTurns.findLast(turn=>turn?.role==="user");
    if(last?.truncated===false&&typeof last.content==="string"){
      const prior=explicitPurpose(last.content);
      if(prior)return routingDecision(prior);
    }
  }
  return routingDecision("ambiguous-purpose");
}
function validAutoRouting(value){
  if(!value||Object.getPrototypeOf(value)!==Object.prototype||
     Object.keys(value).sort().join(",")!=="candidates,method,reasonCode,version"||
     value.version!==ROUTER_VERSION||!Object.hasOwn(AUTO_REASONS,value.reasonCode))return false;
  const expected=AUTO_REASONS[value.reasonCode];
  return value.method===expected[0]&&Array.isArray(value.candidates)&&
    value.candidates.length===expected.length&&expected.every((mode,index)=>value.candidates[index]===mode);
}
module.exports = { MODES, MODES_POLICY, modePolicy, modePrompt, resolveAutoMode, validAutoRouting, ROUTER_VERSION };
