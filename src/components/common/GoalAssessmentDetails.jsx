import React from 'react';
import ReflectDetailRow from './ReflectDetailRow';

// Same saved assessment on Goals and Diary; never drives goal state.
const LABELS=Object.freeze({
  unconfirmed:'Результат не подтверждён',
  'owner-reported-met':'По сообщению владельца: критерий достигнут',
  'owner-reported-not-met':'По сообщению владельца: критерий не достигнут'
});
export default function GoalAssessmentDetails({assessment}) {
  if(!assessment)return null;
  const status=assessment.unavailableSources>0
    ? 'Историческая оценка · источник сейчас недоступен'
    : LABELS[assessment.criterionStatus];
  return <>
    <ReflectDetailRow kind="goal"><strong>{status}</strong><p>{assessment.outcome}</p></ReflectDetailRow>
    {assessment.availableSources>0&&<ReflectDetailRow kind="evidence"><p>Связанные наблюдения владельца: {assessment.availableSources}. Не независимое подтверждение.</p></ReflectDetailRow>}
    {assessment.unavailableSources>0&&<ReflectDetailRow kind="information"><p>Недоступные источники: {assessment.unavailableSources}.</p></ReflectDetailRow>}
    {assessment.unknowns.length>0&&<ReflectDetailRow kind="information"><strong>Неизвестно</strong><p>{assessment.unknowns.join(' · ')}</p></ReflectDetailRow>}
    <ReflectDetailRow kind="coach"><strong>Следующее действие</strong><p>{assessment.nextAction}</p></ReflectDetailRow>
  </>;
}
