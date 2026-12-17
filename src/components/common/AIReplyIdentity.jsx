import React from 'react';
import SmoothDisclosure from './SmoothDisclosure';
import ReflectDetailRow from './ReflectDetailRow';
import AnimatedRegion from './AnimatedRegion';
import ReflectContentIcon, { MODE_CAPTIONS } from './ReflectContentIcon';
const KNOWN = new Set(['reflection','support','coach','companion','analytic']);
const MANNER=Object.freeze({companion:'Внимательный собеседник',mentor:'Наставник',
  challenger:'Бережный оппонент',reflective:'Рефлексивный собеседник'});
const TONE={supportive:'Поддержка',analytical:'Анализ',strategic:'Стратегия'};
const DEPTH={concise:'Кратко',balanced:'Сбалансированно',deep:'Подробно'};
const EMPATHY={low:'Сдержанная',balanced:'Сбалансированная',high:'Тёплая'};
const AUTO_REASON=Object.freeze({
  'listen-only':'Вы попросили выслушать без советов.',
  'emotional-support':'В сообщении выражена потребность в поддержке.',
  'explicit-plan':'Запрошен план или следующий шаг.',
  'compare-options':'Запрошено сравнение или помощь с выбором.',
  'casual-dialogue':'Запрошено непринуждённое общение.',
  'self-understanding':'Запрошено понимание собственных чувств.',
  'ambiguous-purpose':'Цель разговора неясна; выбран осторожный подход.'
});

export function actualReplyCaption(identity){
  if(!identity)return null;
  if(identity.taskRole==='goal-instructor')return 'Инструктор цели';
  const caption=MODE_CAPTIONS[identity.method];
  return caption?(identity.selection==='auto'?'Авто · '+caption:caption):null;
}
export function actualReplyManner(identity){
  return identity?.taskRole==='conversation'?MANNER[identity.effectiveSettings?.assistantRole]||null:null;
}

export function SessionLastReplyIdentity({latest,verification}){
  const actual=verification?.state==='verified'?verification.identity:null;
  const caption=actualReplyCaption(actual),manner=actualReplyManner(actual);
  return <p className="reflect-session-last-identity" role="status">
    <ReflectContentIcon kind={actual?.taskRole==='goal-instructor'?'coach':actual?.method||'information'} size={16}/>
    <span>Последний ответ: {caption?(caption+(manner?' · '+manner:'')):
      !latest?'ещё нет':verification?.state==='pending'?'проверяется':'режим не подтверждён'}</span>
  </p>;
}

// Verified data is supplied separately by the guarded read, never read
// from a client-writable message.executionIdentity or current preferences.
export default function AIReplyIdentity({message, instructor=false, review=false, verification=null, onVerify, sourceOnly=false}){
  const actual=verification?.state==='verified'?verification.identity:null;
  const actualInstructor=actual?.taskRole==='goal-instructor';
  const mode=KNOWN.has(actual?.method)?actual.method:!actual&&KNOWN.has(message?.interactionMode)?message.interactionMode:null;
  const caption=mode?MODE_CAPTIONS[mode]:null;
  const label=actualInstructor?'Инструктор цели':actual?('Reflect · '+actualReplyCaption(actual)):
    instructor?'Инструктор цели':review?'Анализ цели Reflect':
    caption?('Reflect · '+caption):'Reflect · режим не зафиксирован';
  const icon=actualInstructor||(!actual&&instructor)?'coach':!actual&&review?'analytic':mode||'information';
  const settings=actual?.effectiveSettings;
  const state=verification?.state;
  const status=actual?'Серверная запись подтверждена.':
    state==='pending'?'Проверяются сведения об ответе…':
    state==='error'?'Не удалось проверить сведения.':
    state==='unknown'?'Подтверждённые сведения об этом ответе отсутствуют.':
    'Точные настройки генерации и причина выбора режима не подтверждены.';
  return <SmoothDisclosure label={sourceOnly?'Исходный ответ · '+label:label} iconKind={icon} className="reflect-reply-identity">
    {sourceOnly&&<ReflectDetailRow kind="information"><p>Сведения относятся к исходному ответу, а не к авторству, выполнению или изменённому тексту этой карточки.</p></ReflectDetailRow>}
    <ReflectDetailRow kind={icon}><p>{actual?'Автор: Reflect AI':'Автор в истории: Reflect AI · не подтверждён сервером'}</p></ReflectDetailRow>
    {(actualInstructor||(!actual&&instructor))&&<ReflectDetailRow kind="coach"><p>{actualInstructor?'Специализация: инструктор цели':'Специализация в истории: инструктор цели'}</p></ReflectDetailRow>}
    <ReflectDetailRow kind={mode||'information'}><p>{actualInstructor?'Отдельный метод анализа сохранённой цели.':
      caption?(actual?'Применённый режим: ':'Режим в сохранённом ответе: ')+caption:
      'Режим этого ответа не зафиксирован в истории.'}</p></ReflectDetailRow>
    <ReflectDetailRow kind={actual?'evidence':'information'}><p role="status">{status}</p></ReflectDetailRow>
    <AnimatedRegion open={Boolean(actual)} className="reflect-actual-reply-settings">
      {actual&&<div className="reflect-actual-reply-detail">
        <ReflectDetailRow kind="information"><p>Выбор: {actual.selection==='manual'?'ручной режим':
          actual.selection==='auto'?'автоматический режим':
          actual.selection==='inherited'?'настройки аккаунта или безопасные значения по умолчанию':'запрос анализа цели'}</p></ReflectDetailRow>
        {actual.selection==='auto'&&<ReflectDetailRow kind="information"><p>Причина: {AUTO_REASON[actual.reasonCode]}</p>
          <p>Подходящие режимы: {actual.candidates.map(candidate=>MODE_CAPTIONS[candidate]).join(' · ')}</p></ReflectDetailRow>}
        {actual.taskRole==='conversation'&&<>
          <ReflectDetailRow kind={mode}><p>Манера: {actualReplyManner(actual)} · тон: {TONE[settings.responseTone]}</p></ReflectDetailRow>
          <ReflectDetailRow kind="information"><p>Глубина: {DEPTH[settings.responseDepth]} · эмпатия: {EMPATHY[settings.empathyLevel]}</p></ReflectDetailRow>
          <ReflectDetailRow kind="recommendation"><p>Уточнения: {settings.askClarifyingQuestions?'разрешены':'выключены'} · рекомендации: {settings.recommendationsEnabled?(settings.recommendationFrequency==='rare'?'редко':'умеренно'):'выключены'}</p></ReflectDetailRow>
        </>}
        <ReflectDetailRow kind="companion"><p>Обращение: {settings.addressForm==='ty'?'на ты':'на вы'}</p></ReflectDetailRow>
        <ReflectDetailRow kind="information"><p>Модель: {actual.model} · версия: {actual.promptVersion}</p></ReflectDetailRow>
      </div>}
    </AnimatedRegion>
    {onVerify&&['unchecked','error'].includes(state)&&
      <button type="button" className="reflect-detail-source-link" onClick={onVerify}>
        <ReflectContentIcon kind="evidence" size={16}/><span>Проверить сведения об ответе</span>
      </button>}
  </SmoothDisclosure>;
}
