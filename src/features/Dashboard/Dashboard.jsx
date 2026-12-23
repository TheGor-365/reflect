import React, { useMemo, useState } from 'react';
import {
  Activity, ArrowRight, BookOpen, BrainCircuit, CalendarDays, CheckSquare,
  GitBranch, MessageSquareText, Target, Lightbulb, ArrowUpRight
} from 'lucide-react';
import { buildDashboardSnapshot } from './dashboardModel';
import { buildRecommendationInbox } from '../Recommendations/recommendationInbox';
import { isArchivedRecord, isArchivedRecommendation } from '../Archive/archiveSelectors';
import SmoothDisclosure from '../../components/common/SmoothDisclosure';
import SourceReplyIdentity,{LinkedGoalReplyIdentity} from '../../components/common/SourceReplyIdentity';
import ReflectContentIcon from '../../components/common/ReflectContentIcon';

const dateLabel=at=>at===null?'Дата не сохранена':
  new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',year:'numeric'})
    .format(new Date(at));
const dayLabel=day=>new Intl.DateTimeFormat('ru-RU',{
  day:'numeric',month:'short',timeZone:'UTC'
}).format(new Date(day+'T12:00:00Z'));
const goalDue=day=>day?new Intl.DateTimeFormat('ru-RU',{
  day:'numeric',month:'long',year:'numeric',timeZone:'UTC'
}).format(new Date(day+'T12:00:00Z')):'Без срока';

/** A quiet activity overview sourced only from explicitly stored objects. */
export default function Dashboard({
  sessions=[],goals=[],diaryNotes=[],moods=[],onOpenGoal,onOpenSession,onOpenReturn,
  onOpenJourney,onOpenMindspace,onOpenDiary,onOpenDiaryNote,onNewSession,
  onOpenRecommendations,nowMs,userId,replyIdentityEnabled=false
}){
  const identityContext={sessions,userId,enabled:replyIdentityEnabled};
  const [days,setDays]=useState(7);
  const snapshot=useMemo(()=>buildDashboardSnapshot({
    sessions,goals,diaryNotes,moods,days,nowMs
  }),[sessions,goals,diaryNotes,moods,days,nowMs]);
  const inbox=useMemo(()=>buildRecommendationInbox(sessions),[sessions]);
  const waitingRecommendation=inbox.recommendations.find(item=>
    item.status==='pending'&&!isArchivedRecommendation(item));
  const waitingClarification=inbox.clarifications.find(item=>!item.sourceSessionArchived)||null;
  const recommendationProvisional=Boolean(waitingRecommendation &&
    (waitingRecommendation.reviewedCount < waitingRecommendation.hypothesisCount ||
      waitingRecommendation.challengedCount > 0 ||
      waitingRecommendation.unknowns.length > 0));
  const maxCount=Math.max(1,...snapshot.activity.map(day=>day.total));
  const hasAny=sessions.length>0||goals.length>0||diaryNotes.length>0||snapshot.hasMoodEntries;
  const archivedOnly=(sessions.length>0||goals.length>0) && !diaryNotes.length && !snapshot.hasMoodEntries &&
    !sessions.some(item=>!isArchivedRecord(item)) &&
    !goals.some(item=>!isArchivedRecord(item));
  const hasPeriodEvents=snapshot.eventCounts.total>0;
  return (
    <section className="reflect-dashboard" aria-label="Личный обзор Reflect">
      <header className="reflect-dashboard-header">
         <div className="reflect-dashboard-header-links">
          {onOpenMindspace&&(
            <button type="button" onClick={onOpenMindspace}>
              <BrainCircuit size={17} aria-hidden="true"/> Mindspace
            </button>
          )}
          {onOpenJourney&&(
            <button type="button" onClick={onOpenJourney}>
              <GitBranch size={17} aria-hidden="true"/> Карта пути
            </button>
          )}
        </div>
      </header>
      {snapshot.sourceTruncated&&(
        <p role="status" className="reflect-dashboard-note">
          Часть событий не вошла в текущий лимит аналитической проекции.
          Показатели неполные; исходные записи не изменены.
        </p>
      )}
      {archivedOnly && <p role="status" className="reflect-dashboard-note">
        Все сеансы и цели находятся в архиве. История сохранена; для продолжения
        восстановите нужный объект в его разделе.
      </p>}
      {!hasAny?(
        <div className="reflect-dashboard-empty" role="status">
          <h3>Ваше пространство пока пусто</h3>
          <p>Начните с собственной мысли или цели. Reflect не создаёт результаты без вашего участия.</p>
          {onNewSession&&<button type="button" onClick={onNewSession}>Начать сеанс</button>}
        </div>
      ):(
        <>
          {inbox.pendingCount>0 && (
            <section className="reflect-dashboard-section reflect-dashboard-next-decision"
              aria-label="Ожидающие вашего решения предложения Reflect">
              <div className="reflect-dashboard-section-heading">
                <h3><Lightbulb size={19} aria-hidden="true"/>
                  {recommendationProvisional ? 'Гипотеза на проверке' : 'Следующее решение'}
                </h3>
                <span>{inbox.pendingCount} предложений и уточнений без решения</span>
              </div>
              {waitingRecommendation?(
                <div className="reflect-dashboard-pending">
                  <div className="reflect-dashboard-source">
                    <small>Тема: <strong>{waitingRecommendation.sessionTitle}</strong></small>
                    {onOpenSession && <button type="button"
                      onClick={()=>onOpenSession(waitingRecommendation.sessionId,
                        waitingRecommendation.assistantMessageId)}>
                      Открыть исходный сеанс <ArrowUpRight size={15} aria-hidden="true"/>
                    </button>}
                  </div>
                  <strong>Я предложил вам рассмотреть: {waitingRecommendation.title}</strong>
                  <p>Почему мне показался полезным этот вариант: {waitingRecommendation.rationale}
                    Но я мог неверно понять вашу ситуацию.</p>
                  <SourceReplyIdentity {...identityContext} sessionId={waitingRecommendation.sessionId}
                    answerId={waitingRecommendation.assistantMessageId} expectedSourceTurnId={waitingRecommendation.sourceMessageId}/>
                  <div className="reflect-dashboard-decision-path" aria-label="Путь от гипотезы к цели">
                    <span className="is-done">1. Разговор</span>
                    <span className="is-done">2. Гипотеза AI</span>
                    <span className={waitingRecommendation.hypothesisCount > 0 &&
                      waitingRecommendation.reviewedCount === waitingRecommendation.hypothesisCount &&
                      waitingRecommendation.challengedCount === 0 ? 'is-reviewed' : 'is-pending'}>
                      3. Проверка человеком
                    </span>
                    <span className="is-pending">4. Решение</span>
                    <span className="is-pending">5. Цель</span>
                  </div>

                  {onOpenRecommendations&&(
                    <button type="button" onClick={onOpenRecommendations}>
                      <ArrowUpRight size={16} aria-hidden="true"/>
                      Проверить и обсудить предложение
                    </button>
                  )}
                </div>
              ):waitingClarification?(
                <div className="reflect-dashboard-pending">
                  <small>Нужна информация · не готовая рекомендация</small>
                  <strong>{waitingClarification.question}</strong>
                  <small>Источник: {waitingClarification.sessionTitle}</small>
                  <SourceReplyIdentity {...identityContext} sessionId={waitingClarification.sessionId}
                    answerId={waitingClarification.assistantMessageId} expectedSourceTurnId={waitingClarification.sourceMessageId}/>
                  {onOpenSession&&(
                    <button type="button"
                      onClick={()=>onOpenSession(waitingClarification.sessionId)}>
                      <ArrowUpRight size={16} aria-hidden="true"/>
                      Ответить в сеансе
                    </button>
                  )}
                </div>
              ):null}
            </section>
          )}
          <section className="reflect-dashboard-section" aria-label="Что сейчас важно">
            <div className="reflect-dashboard-section-heading">
              <h3><Target size={19} aria-hidden="true"/> Что сейчас важно</h3>
              {onOpenGoal&&<span>Открыть конкретную цель можно из карточки</span>}
            </div>
            {snapshot.activeGoals.length?(
              <div className="reflect-dashboard-goal-grid">
                {snapshot.activeGoals.slice(0,4).map(goal=>(
                  <article key={goal.id} className="reflect-dashboard-goal">
                    <small>{goal.status==='paused'?'На паузе':'В работе'} · {goalDue(goal.dueDay)}</small>
                    <h4>{goal.title}</h4>
                    <LinkedGoalReplyIdentity {...identityContext} goals={goals} goalId={goal.id}/>
                    {goal.nextStep&&<p>Следующий отмеченный вами шаг: <strong>{goal.nextStep}</strong></p>}
                    {goal.stepsTotal>0&&<p>Шаги: {goal.stepsDone} из {goal.stepsTotal} отмечены выполненными, без привязки к периоду</p>}
                    {onOpenGoal&&<button type="button" onClick={()=>onOpenGoal(goal.id)}>
                      Открыть цель <ArrowRight size={15} aria-hidden="true"/>
                    </button>}
                  </article>
                ))}
              </div>
            ):(
              <p className="reflect-dashboard-section-empty">
                Активных целей нет. Это не означает отсутствие прогресса или неудачу.
              </p>
            )}
          </section>
          <section className="reflect-dashboard-section" aria-label="Подтверждённая активность">
            <div className="reflect-dashboard-section-heading">
              <h3><Activity size={19} aria-hidden="true"/> Подтверждённая активность</h3>
              <div className="reflect-dashboard-period" role="group" aria-label="Период активности">
                {[7,30].map(value=>(
                  <button type="button" key={value} aria-pressed={days===value}
                    onClick={()=>setDays(value)}>{value} дней</button>
                ))}
              </div>
            </div>
            {hasPeriodEvents?(
              <>
                <div className="reflect-dashboard-metrics" aria-label="Подтверждённые события за период">
                  <p><strong>{snapshot.eventCounts.acceptedDecisions}</strong> принятых решений</p>
                  <p><strong>{snapshot.eventCounts.returns}</strong> возвращений к темам</p>
                  <p><strong>{snapshot.eventCounts.diaryEntries}</strong> собственных записей</p>
                  <p><strong>{snapshot.eventCounts.moodEntries}</strong> Отметки настроения</p>
                </div>
                <div className="reflect-dashboard-activity-chart" role="img"
                  aria-label={`Активность за ${days} дней: ${snapshot.eventCounts.total} сохранённых событий. По одному столбцу на календарный день.`}>
                  {snapshot.activity.map(day=>(
                    <div className="reflect-dashboard-activity-day" key={day.day}
                      title={`${day.day}: решений ${day.decisions}, возвращений ${day.returns}, записей ${day.notes}, отметок настроения ${day.moods}`}>
                      <div className="reflect-dashboard-activity-barbox">
                        <div className="reflect-dashboard-activity-bar"
                          style={{height:`${Math.max(0,Math.round(100*day.total/maxCount))}%`}}/>
                      </div>
                      {(days===7||day.day.endsWith('-01')||snapshot.activity.indexOf(day)===snapshot.activity.length-1)&&(
                        <small>{dayLabel(day.day)}</small>
                      )}
                    </div>
                  ))}
                </div>
              </>
            ):(
              <p className="reflect-dashboard-activity-empty" role="status">
                Нет событий с датой за {days} дней
              </p>
            )}
            <SmoothDisclosure label="Как считается активность"
              iconKind="information" className="reflect-dashboard-activity-method">
              <dl className="reflect-dashboard-activity-method-list">
                <div>
                  <dt>Период и источники</dt>
                  <dd>Календарные дни UTC. Считаются только сохранённые решения,
                    наблюдения, записи дневника и отметки настроения с датой. Не оценивается психическое здоровье.</dd>
                </div>
                {!hasPeriodEvents&&(
                  <div>
                    <dt>Пустой период</dt>
                    <dd>За выбранный период нет подтверждённых событий с датой.
                      Отсутствие записей не является оценкой результата.</dd>
                  </div>
                )}
                {snapshot.stepProgress&&(
                  <div>
                    <dt>Шаги за всё время</dt>
                    <dd><CheckSquare size={13} aria-hidden="true"/>
                      За всё время: {snapshot.stepProgress.done} из {snapshot.stepProgress.total} шагов
                      имеют отметку «выполнено». Без дат завершения мы не приписываем
                      их последним {days} дням.</dd>
                  </div>
                )}
              </dl>
            </SmoothDisclosure>
          </section>
          <div className="reflect-dashboard-bottom-grid">
            <section className="reflect-dashboard-section" aria-label="Последние возвращения к темам">
              <div className="reflect-dashboard-section-heading">
                <h3><MessageSquareText size={19} aria-hidden="true"/> Возвращения к темам</h3>
              </div>
              {snapshot.recentReturns.length?(
                <ul className="reflect-dashboard-list">
                  {snapshot.recentReturns.map(item=>(
                    <li key={item.id}>
                      <small>{item.sessionTitle} · {dateLabel(item.at)}
                        {item.timestampSource==='client-device'?' (время устройства)':''}
                      </small>
                      <p className="reflect-session-last-identity"><ReflectContentIcon kind="return" size={16}/>Ваше наблюдение</p>
                      <p>{item.text}</p>
                      {onOpenReturn&&item.sourceRef?.kind==='return'?<button type="button"
                        onClick={()=>onOpenReturn(item.sourceRef)}>Открыть наблюдение</button>:
                        onOpenSession&&<button type="button"
                          onClick={()=>onOpenSession(item.sessionId)}>Открыть сеанс</button>}
                    </li>
                  ))}
                </ul>
              ):<p className="reflect-dashboard-section-empty">Вы ещё не сохранили наблюдений при возвращении к темам.</p>}
            </section>
            <section className="reflect-dashboard-section" aria-label="Собственные записи дневника">
              <div className="reflect-dashboard-section-heading">
                <h3><BookOpen size={19} aria-hidden="true"/> Записи дневника</h3>
              </div>
              {snapshot.recentNotes.length?(
                <ul className="reflect-dashboard-list">
                  {snapshot.recentNotes.map(note=>(
                    <li key={note.id}>
                      <small>{note.title} · {dateLabel(note.at)}</small>
                      <p className="reflect-session-last-identity"><ReflectContentIcon kind="diary" size={16}/>Ваша запись</p>
                      <p>{note.text}</p>
                      {onOpenDiaryNote&&<button type="button"
                        onClick={()=>onOpenDiaryNote(note.sourceRef)}>
                        Открыть запись <ArrowRight size={15} aria-hidden="true"/>
                      </button>}
                    </li>
                  ))}
                </ul>
              ):<p className="reflect-dashboard-section-empty">Записей дневника пока нет.</p>}
              {snapshot.recentNotes.length>0&&onOpenDiary&&(
                <button type="button" className="reflect-dashboard-section-link"
                  onClick={onOpenDiary}>Открыть дневник <ArrowRight size={15}/></button>
              )}
            </section>
          </div>
        </>
      )}
      <p className="reflect-dashboard-disclaimer">
        Данные об активности — записи, а не оценка личности. Время возвращений указано
        по устройству; несохранённые ответы и неподтверждённые AI-гипотезы не учитываются.
      </p>
    </section>
  );
}
