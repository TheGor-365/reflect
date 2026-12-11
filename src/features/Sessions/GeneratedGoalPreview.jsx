import React from 'react';
import { Sparkles, Compass, ListChecks, Flag, CalendarDays } from 'lucide-react';

function GoalRubric({Icon, title, value}) {
  if (!value) return null;
  return <div className="reflect-goal-rubric">
    <div className="reflect-goal-rubric-label"><Icon size={17} aria-hidden="true"/><h6>{title}</h6></div>
    <p>{value}</p>
  </div>;
}

export default function GeneratedGoalPreview({draft}) {
  if (!draft) return null;
  return <section className="reflect-generated-goal" aria-label="Подготовленная цель Reflect AI">
    <div className="reflect-goal-ai-label"><Sparkles size={18} aria-hidden="true"/>Цель, сформированная Reflect AI</div>
    <h5 className="reflect-goal-ai-title">{draft.title}</h5>
    <GoalRubric Icon={Compass} title="Зачем" value={draft.purpose}/>
    <GoalRubric Icon={ListChecks} title="Первый шаг" value={draft.step}/>
    <GoalRubric Icon={Flag} title="Критерий результата" value={draft.criteria}/>
    <GoalRubric Icon={CalendarDays} title="Срок" value={draft.dueDay}/>
  </section>;
}
