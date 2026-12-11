import { describe, expect, it } from 'vitest';
import {
  buildDiaryTimeline, filterDiaryTimeline, groupDiaryTimeline,
  localCalendarKey, timestampDate
} from './diaryTimeline';

const ts = (iso: string) => ({ toDate: () => new Date(iso) });

describe('schema-preserving diary event timeline', () => {
  it('groups 01:00 Armenian local time on the correct day, not UTC day', () => {
    const date = new Date('2026-11-04T21:00:00.000Z');
    expect(localCalendarKey(date, 'Asia/Yerevan')).toBe('2026-11-05');
    expect(localCalendarKey(date, 'UTC')).toBe('2026-11-04');
    const events = buildDiaryTimeline({
      moods: [{ id: 'm1', mood: 'content', createdAt: ts('2026-11-04T21:00:00Z') }]
    });
    expect(groupDiaryTimeline(events, 'Asia/Yerevan')[0]!.key).toBe('2026-11-05');
  });

  it('uses timezone-aware calendar components through DST transitions', () => {
    expect(localCalendarKey(new Date('2026-03-08T04:30:00Z'), 'America/New_York'))
      .toBe('2026-03-07');
    expect(localCalendarKey(new Date('2026-03-08T07:30:00Z'), 'America/New_York'))
      .toBe('2026-03-08');
  });

  it('keeps later session-linked goals on their own event dates', () => {
    const events = buildDiaryTimeline({
      sessions: [{ id: 's1', title: 'Сеанс', createdAt: ts('2026-11-01T09:00:00Z') }],
      goals: [{ id: 'g1', sessionId: 's1', text: 'Цель', createdAt: ts('2026-11-04T09:00:00Z') }]
    });
    expect(events.map(e => e.eventKey)).toEqual(['goal:g1', 'session:s1']);
    expect(events[0]!.parentSessionId).toBe('s1');
    expect(groupDiaryTimeline(events, 'Asia/Yerevan').map(g => g.key))
      .toEqual(['2026-11-04', '2026-11-01']);
  });

  it('M6c: one accepted goal is one confirmed Diary projection; edits do not duplicate and deletion removes it', () => {
    const createdAt = ts('2026-11-15T10:00:00Z');
    const acceptedGoal = Object.freeze({
      id: 'confirmed-goal', text: 'Проверить прототип',
      sessionId: 'saved-session',
      sourceType: 'user-accepted-ai-recommendation',
      sourceAssistantMessageId: 'assistant-turn',
      sourceRecommendationKey: 'r-assistant-turn-0',
      createdAt, successCriteria: 'Результат проверен владельцем'
    });
    const first = buildDiaryTimeline({ goals: [acceptedGoal] });
    expect(first).toHaveLength(1);
    expect(first[0]!.eventKey).toBe('goal:confirmed-goal');
    expect(first[0]!.parentSessionId).toBe('saved-session');
    expect(first[0]!.isPending).toBe(false);
    expect(first[0]!.data.sourceAssistantMessageId).toBe('assistant-turn');

    const edited = buildDiaryTimeline({
      goals: [{ ...acceptedGoal, text: 'Новая формулировка',
        status: 'paused' }]
    });
    expect(edited).toHaveLength(1);
    expect(edited[0]!.eventKey).toBe('goal:confirmed-goal');
    expect(edited[0]!.data.text).toBe('Новая формулировка');
    expect(buildDiaryTimeline({ goals: [] })).toHaveLength(0);
    expect(acceptedGoal.text).toBe('Проверить прототип');
  });

  it('M8a projects real owner-authored returns with stable IDs and individual device dates', () => {
    const session = Object.freeze({
      id: 's1', title: 'Старый сеанс',
      createdAt: ts('2026-09-10T09:00:00Z'),
      chatHistory: [{role:'assistant',content:'Не считать ответ фактом'}],
      returnCheckIns: Object.freeze([
        Object.freeze({
          id: 'r1', author: 'user', type: 'return-check-in',
          text: 'Фактически завершён только первый этап',
          nextStep: 'Проверить второй этап', goalId: 'g1',
          recordedAtClient: ts('2026-11-16T10:00:00Z')
        })
      ])
    });
    const events=buildDiaryTimeline({sessions:[session]});
    expect(events.map(event=>event.eventKey)).toEqual([
      'session:s1:return:r1','session:s1'
    ]);
    const visit=events[0]!;
    expect(visit.parentSessionId).toBe('s1');
    expect(visit.isAppend).toBe(true);
    expect(visit.data.returnCheckIn).toMatchObject({
      author:'user',goalId:'g1',nextStep:'Проверить второй этап'
    });
    expect(visit.data).not.toHaveProperty('chatHistory');
    expect(filterDiaryTimeline(events,{kind:'session',query:'второй этап'}))
      .toHaveLength(1);
    expect(groupDiaryTimeline(events,'Asia/Yerevan').map(group=>group.key))
      .toEqual(['2026-11-16','2026-09-10']);
    expect(session.returnCheckIns).toHaveLength(1);
    expect(buildDiaryTimeline({sessions:[{...session,returnCheckIns:[]}]}))
      .toHaveLength(1);
  });

  it('M8a refuses assistant-forged, malformed and duplicated return events',()=>{
    const events=buildDiaryTimeline({sessions:[{
      id:'s1', returnCheckIns:[
        {id:'one',type:'return-check-in',author:'user',text:'Первый'},
        {id:'one',type:'return-check-in',author:'user',text:'Повтор'},
        {id:'foreign',type:'return-check-in',author:'assistant',text:'Ложный результат'},
        {id:'../bad',type:'return-check-in',author:'user',text:'Вредный ID'},
        {id:'empty',type:'return-check-in',author:'user',text:'  '}
      ]
    }]});
    expect(events.map(event=>event.eventKey)).toEqual([
      'session:s1','session:s1:return:one'
    ]);
    expect(events.find(event=>event.eventKey==='session:s1:return:one')
      ?.isPending).toBe(true);
    expect(filterDiaryTimeline(events,{query:'Ложный результат'})).toHaveLength(0);
  });

  it('projects appended journal entries individually, without parent duplication', () => {
    const entries = [
      { text: 'Первоначальная мысль', createdAt: ts('2026-11-01T10:00:00Z') },
      { text: 'Дополнение позже', createdAt: ts('2026-11-05T10:00:00Z') }
    ];
    const note = { id: 'n1', title: 'Личная заметка', entries,
      createdAt: ts('2026-11-01T10:00:00Z') };
    const source = JSON.stringify(note);
    const events = buildDiaryTimeline({ diaryNotes: [note] });
    expect(events.map(e => e.eventKey))
      .toEqual(['note:n1:entry:1', 'note:n1:entry:0']);
    expect(events[0]!.data.entries).toEqual([entries[1]]);
    expect(events[0]!.isAppend).toBe(true);
    expect(events[0]!.sourceId).toBe('n1');
    expect(JSON.stringify(note)).toBe(source);
  });

  it('uses the reflection timestamp rather than its goal parent timestamp', () => {
    const events = buildDiaryTimeline({
      goals: [{
        id: 'g1', type: 'reflection', createdAt: ts('2026-10-01T08:00:00Z'),
        reflections: [{ text: 'Поздний вывод', createdAt: ts('2026-11-05T08:00:00Z') }]
      }]
    });
    expect(events).toHaveLength(2);
    expect(events[0]!.eventKey).toBe('goal:g1:reflection:0');
    expect(events[0]!.data.reflections).toHaveLength(1);
    expect(events[1]!.data.reflections).toHaveLength(0);
  });

  it('retains undated and pending events in an explicit last group', () => {
    const events = buildDiaryTimeline({
      diaryNotes: [{ id: 'pending', entries: [{ text: 'Часы ещё не получены' }] }],
      moods: [{ id: 'dated', createdAt: ts('2026-11-05T08:00:00Z') }]
    });
    const groups = groupDiaryTimeline(events, 'Asia/Yerevan');
    expect(groups).toHaveLength(2);
    expect(groups[1]!.key).toBe('undated');
    expect(groups[1]!.entries[0]!.isPending).toBe(true);
    expect(groups[1]!.title).toContain('Без даты');
  });

  it('orders timestamp ties deterministically by stable event key', () => {
    const first = buildDiaryTimeline({
      moods: [
        { id: 'z', createdAt: ts('2026-11-05T08:00:00Z') },
        { id: 'a', createdAt: ts('2026-11-05T08:00:00Z') }
      ]
    });
    expect(first.map(e => e.eventKey)).toEqual(['mood:a', 'mood:z']);
  });

  it('searches only the already loaded event data and supports kind filters', () => {
    const events = buildDiaryTimeline({
      diaryNotes: [{ id: 'n', entries: [{ text: 'Приватный синтетический текст' }] }],
      moods: [{ id: 'm', comment: 'Обычный день' }]
    });
    expect(filterDiaryTimeline(events, { kind: 'note', query: 'СИНТЕТИЧЕСКИЙ' }))
      .toHaveLength(1);
    expect(filterDiaryTimeline(events, { kind: 'mood', query: 'синтетический' }))
      .toHaveLength(0);
    expect(filterDiaryTimeline(events, { query: 'отсутствующий запрос' }))
      .toHaveLength(0);
  });

  it('filters inclusive local calendar date ranges and excludes undated events', () => {
    const events = buildDiaryTimeline({
      moods: [
        { id: 'early', createdAt: ts('2026-11-04T19:00:00Z') },
        { id: 'newday', createdAt: ts('2026-11-04T21:00:00Z') },
        { id: 'undated' }
      ]
    });
    const filtered = filterDiaryTimeline(events, {
      from: '2026-11-05', to: '2026-11-05', timeZone: 'Asia/Yerevan'
    });
    expect(filtered.map(e => e.eventKey)).toEqual(['mood:newday']);
  });

  it('does not discard malformed dates or throw on partially shaped records', () => {
    const unreadable = { toDate: () => { throw new Error('bad timestamp'); } };
    expect(timestampDate(unreadable)).toBeNull();
    expect(timestampDate({ toDate: () => new Date('invalid') })).toBeNull();
    const events = buildDiaryTimeline({
      sessions: [{ id: 's', createdAt: unreadable, chatHistory: null }],
      diaryNotes: [{ id: 'n', entries: [null, { text: 'Без даты' }] }]
    });
    expect(events).toHaveLength(3);
    expect(groupDiaryTimeline(events)[0]!.key).toBe('undated');
  });

  it('preserves read-only input objects, including frozen nested arrays', () => {
    const first = Object.freeze({
      text: 'Безопасная запись', createdAt: ts('2026-11-01T10:00:00Z')
    });
    const items = Object.freeze([first]);
    const note = Object.freeze({ id: 'n1', entries: items, title: 'Заголовок' });
    const events = buildDiaryTimeline({ diaryNotes: [note] });
    expect(events[0]!.data.entries).toEqual([first]);
    expect(note.entries).toBe(items);
  });

  it('recommendation lens stays empty until a distinct authorized source is implemented', () => {
    const data = buildDiaryTimeline({
      sessions: [{ id: 's1', createdAt: ts('2026-11-10T12:00:00Z'),
        chatHistory: [{ role: 'assistant', content: 'A generated answer, not a recommendation' }] }],
      diaryNotes: [{ id: 'n1', entries: [{ text: 'My note',
        createdAt: ts('2026-11-10T12:00:00Z') }] }],
      goals: [{ id: 'g1', text: 'Goal',
        createdAt: ts('2026-11-10T12:00:00Z') }]
    });
    expect(data).toHaveLength(3);
    expect(filterDiaryTimeline(data, { kind: 'recommendation' })).toEqual([]);
    expect(filterDiaryTimeline(data, { kind: 'all' })).toHaveLength(3);
  });

});

it('projects exactly one saved linked AI analysis, never an unanswered or foreign command',()=>{
  const goal={id:'g1',sessionId:'s1',text:'Проверка оплаты',sourceType:'user-accepted-ai-recommendation',sourceRecommendationKey:'r',sourceAssistantMessageId:'a0'};
  const command={role:'user',id:'u1',content:'Запрос анализа',goalReview:{version:'reflect.goal-review.v1',goalId:'g1',sourceAssistantMessageId:'a0'}};
  const answer={role:'assistant',id:'a1',sourceTurnId:'u1',content:'Перевод не подтверждён',timestamp:ts('2026-12-11T10:00:00Z')};
  const session={id:'s1',recommendationDecisions:{r:{status:'accepted',goalId:'g1',assistantMessageId:'a0'}},chatHistory:[command,answer]};
  const events=buildDiaryTimeline({sessions:[session],goals:[goal]});
  expect(events.filter(e=>e.eventKey==='session:s1:goal-review:a1')).toHaveLength(1);
  expect(filterDiaryTimeline(events,{query:'перевод не подтверждён'}).some(e=>e.eventKey==='session:s1:goal-review:a1')).toBe(true);
  for(const chatHistory of [[command],[command,answer,answer],[command,{...answer,sourceTurnId:'foreign'}]]){
    expect(buildDiaryTimeline({sessions:[{...session,chatHistory}],goals:[goal]}).some(e=>e.eventKey.includes(':goal-review:'))).toBe(false);
  }
  expect(buildDiaryTimeline({sessions:[session],goals:[]}).some(e=>e.eventKey.includes(':goal-review:'))).toBe(false);
});
