import React from 'react';
import SmoothDisclosure from './SmoothDisclosure';
import ReflectDetailRow from './ReflectDetailRow';
import { MODE_CAPTIONS } from './ReflectContentIcon';
const KNOWN = new Set(['reflection','support','coach','companion','analytic']);
// Recorded answer metadata only; never infer a past role from today's settings.
export default function AIReplyIdentity({message, instructor=false, review=false}) {
  const mode=KNOWN.has(message?.interactionMode)?message.interactionMode:null;
  const caption=mode?MODE_CAPTIONS[mode]:null;
  const label=instructor?'Инструктор цели':review?'Анализ цели Reflect':
    caption?('Reflect · '+caption):'Reflect · режим не зафиксирован';
  const icon=instructor?'coach':review?'analytic':mode||'information';
  return <SmoothDisclosure label={label} iconKind={icon} className="reflect-reply-identity">
    <ReflectDetailRow kind={icon}><p>Автор: Reflect AI</p></ReflectDetailRow>
    {instructor&&<ReflectDetailRow kind="coach"><p>Специализация: инструктор цели</p></ReflectDetailRow>}
    <ReflectDetailRow kind={mode||'information'}><p>{caption?
      'Режим в сохранённом ответе: '+caption:
      'Режим этого ответа не зафиксирован в истории.'}</p></ReflectDetailRow>
    <ReflectDetailRow kind="information"><p>Точные настройки генерации и причина выбора режима пока не сохранены.</p></ReflectDetailRow>
  </SmoothDisclosure>;
}
