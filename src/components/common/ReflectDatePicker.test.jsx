import React,{useState} from 'react';
import {fireEvent,render,screen} from '@testing-library/react';
import ReflectDatePicker from './ReflectDatePicker';

test('styled date picker selects date-only value and clears without submitting the form',()=>{
  const submit=vi.fn(e=>e.preventDefault());
  function Fixture(){const [value,setValue]=useState('2026-12-11');return <form onSubmit={submit}><ReflectDatePicker label="Срок" value={value} onChange={setValue}/><output>{value}</output></form>;}
  const {container}=render(<Fixture/>);
  const trigger=screen.getByRole('button',{name:'Срок'});
  expect(container.querySelector('input[type="date"]')).toBeNull();
  fireEvent.click(trigger);
  expect(trigger).toHaveAttribute('aria-expanded','true');
  fireEvent.click(screen.getByRole('button',{name:/^15 декабря 2026/}));
  expect(screen.getByText('2026-12-15')).toBeInTheDocument();
  expect(trigger).toHaveAttribute('aria-expanded','false');
  expect(trigger).toHaveFocus();
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole('button',{name:'Без срока'}));
  expect(trigger).toHaveTextContent('Выбрать дату');
  expect(submit).not.toHaveBeenCalled();
});
test('Escape closes calendar and returns focus; disabled picker cannot open',()=>{
  const onChange=vi.fn();
  const {rerender}=render(<ReflectDatePicker label="Срок" value="2026-12-11" onChange={onChange}/>);
  const trigger=screen.getByRole('button',{name:'Срок'});
  fireEvent.click(trigger);
  fireEvent.keyDown(screen.getByRole('button',{name:'Следующий месяц'}),{key:'Escape'});
  expect(trigger).toHaveAttribute('aria-expanded','false');
  expect(trigger).toHaveFocus();
  rerender(<ReflectDatePicker label="Срок" value="2026-12-11" onChange={onChange} disabled/>);
  expect(trigger).toBeDisabled();
  expect(onChange).not.toHaveBeenCalled();
});

test('bounded diary range disables dates outside inclusive bounds and clears neutrally',()=>{
 const change=vi.fn();
 render(<ReflectDatePicker label="С даты" value="2026-12-12" min="2026-12-10" max="2026-12-14" clearLabel="Без ограничения" onChange={change}/>);
 fireEvent.click(screen.getByRole('button',{name:'С даты'}));
 expect(screen.getByRole('button',{name:/^9 декабря 2026/})).toBeDisabled();
 expect(screen.getByRole('button',{name:/^15 декабря 2026/})).toBeDisabled();
 fireEvent.click(screen.getByRole('button',{name:/^14 декабря 2026/}));
 expect(change).toHaveBeenCalledExactlyOnceWith('2026-12-14');
 fireEvent.click(screen.getByRole('button',{name:'С даты'}));
 fireEvent.click(screen.getByRole('button',{name:'Без ограничения'}));
 expect(change).toHaveBeenLastCalledWith('');
});
