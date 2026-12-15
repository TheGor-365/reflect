import React, {useEffect, useId, useRef, useState} from 'react';
import {CalendarDays, ChevronLeft, ChevronRight, X} from 'lucide-react';
import AnimatedRegion from './AnimatedRegion';

// Controlled calendar-day selector; never convert a user's date to UTC.
const dayKey = d => [String(d.getFullYear()).padStart(4,'0'),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
const localDate = value => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return null;
  const [y,m,d] = value.split('-').map(Number);
  const date = new Date(0); date.setFullYear(y,m-1,d); date.setHours(12,0,0,0);
  return dayKey(date) === value ? date : null;
};
const monthStart = d => {const next = new Date(d); next.setDate(1); return next;};
const formatDay = d => d.toLocaleDateString('ru-RU',{day:'2-digit',month:'2-digit',year:'numeric'});
const fullDay = d => d.toLocaleDateString('ru-RU',{day:'numeric',month:'long',year:'numeric'});
export default function ReflectDatePicker({label='Срок',value='',onChange,disabled=false,min='',max='',clearLabel='Без срока'}) {
  const id=useId(), root=useRef(null), trigger=useRef(null);
  const [open,setOpen]=useState(false);
  const [month,setMonth]=useState(()=>monthStart(localDate(value)||new Date()));
  const selected=localDate(value);
  const allowed=key=>!key||((!localDate(min)||key>=min)&&(!localDate(max)||key<=max));
  const openingMonth=()=>{const day=selected||new Date();const key=dayKey(day);return monthStart(key<min&&localDate(min)?localDate(min):key>max&&localDate(max)?localDate(max):day);};
  const close=(focus=false)=>{setOpen(false); if(focus) trigger.current?.focus();};
  useEffect(()=>{
    if(!open) return;
    const outside=e=>{if(!root.current?.contains(e.target))setOpen(false);};
    document.addEventListener('pointerdown',outside);
    return ()=>document.removeEventListener('pointerdown',outside);
  },[open]);
  useEffect(()=>{if(disabled)setOpen(false);},[disabled]);
  const choose=day=>{if(!disabled && open && allowed(day)){onChange(day);close(true);}};
  const shift=n=>setMonth(current=>{const next=new Date(current);next.setMonth(next.getMonth()+n);return next;});
  const count=new Date(month.getFullYear(),month.getMonth()+1,0).getDate();
  const offset=(month.getDay()+6)%7;
  return <div ref={root} className="reflect-date-picker" onKeyDown={e=>{if(e.key==='Escape'&&open){e.preventDefault();e.stopPropagation();close(true);}}}
      onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setOpen(false);}}>
    <span className="reflect-goal-field-label" id={id+'-label'}>{label}</span>
    <button type="button" ref={trigger} className="reflect-date-trigger" aria-label={label} aria-describedby={id+'-value'} aria-expanded={open}
      aria-controls={id+'-calendar'} disabled={disabled} onClick={()=>{if(open)close();else {setMonth(openingMonth());setOpen(true);}}}>
      <CalendarDays size={17} aria-hidden="true"/><span id={id+'-value'}>{selected?formatDay(selected):'Выбрать дату'}</span>
    </button>
    <AnimatedRegion open={open} id={id+'-calendar'} className="reflect-date-region">
      <div className="reflect-date-panel" role="group" aria-label="Календарь">
        <div className="reflect-date-month">
          <button type="button" aria-label="Предыдущий месяц" disabled={disabled} onClick={()=>shift(-1)}><ChevronLeft size={17} aria-hidden="true"/></button>
          <strong aria-live="polite">{month.toLocaleDateString('ru-RU',{month:'long',year:'numeric'})}</strong>
          <button type="button" aria-label="Следующий месяц" disabled={disabled} onClick={()=>shift(1)}><ChevronRight size={17} aria-hidden="true"/></button>
        </div>
        <div className="reflect-date-grid">
          {['Пн','Вт','Ср','Чт','Пт','Сб','Вс'].map(d=><span key={d} aria-hidden="true">{d}</span>)}
          {Array.from({length:offset},(_,i)=><span key={'blank'+i} aria-hidden="true"/>)}
          {Array.from({length:count},(_,i)=>{
            const date=new Date(month);date.setDate(i+1);const key=dayKey(date);
            return <button type="button" key={key} aria-label={fullDay(date)} aria-pressed={key===value}
              aria-current={key===dayKey(new Date())?'date':undefined} disabled={disabled||!allowed(key)} onClick={()=>choose(key)}>{i+1}</button>;
          })}
        </div>
        <div className="reflect-date-footer">
          <button type="button" disabled={disabled||!allowed(dayKey(new Date()))} onClick={()=>choose(dayKey(new Date()))}><CalendarDays size={15} aria-hidden="true"/>Сегодня</button>
          <button type="button" disabled={disabled||!value} onClick={()=>choose('')}><X size={15} aria-hidden="true"/>{clearLabel}</button>
        </div>
      </div>
    </AnimatedRegion>
  </div>;
}
