import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ReflectionModal from './ReflectionModal';

test('reflection retains text after rejection and retries explicitly',async()=>{
  const onSave=vi.fn().mockRejectedValueOnce(Error('denied')).mockResolvedValueOnce(undefined);
  render(<ReflectionModal entry={{data:{title:'Synthetic'}}} onSave={onSave} onCancel={vi.fn()}/>);
  const input=screen.getByRole('textbox',{name:'Дополнение'});
  fireEvent.change(input,{target:{value:'Synthetic draft'}});
  fireEvent.click(screen.getByRole('button',{name:'Сохранить'}));
  expect(await screen.findByRole('alert')).toHaveTextContent('Текст остался в форме');
  expect(input).toHaveValue('Synthetic draft');
  fireEvent.click(screen.getByRole('button',{name:'Сохранить'}));
  await waitFor(()=>expect(onSave).toHaveBeenCalledTimes(2));
  expect(onSave).toHaveBeenLastCalledWith('Synthetic draft');
});
test('reflection blocks duplicate submission and closing while pending',async()=>{
  let release; const onSave=vi.fn(()=>new Promise(r=>{release=r;}));const onCancel=vi.fn();
  render(<ReflectionModal entry={{data:{title:'Synthetic'}}} onSave={onSave} onCancel={onCancel}/>);
  const input=screen.getByRole('textbox',{name:'Дополнение'});
  fireEvent.change(input,{target:{value:'Synthetic'}});
  fireEvent.click(screen.getByRole('button',{name:'Сохранить'}));
  expect(screen.getByRole('button',{name:'Сохраняется…'})).toBeDisabled();
  expect(screen.getByRole('button',{name:'Закрыть окно'})).toBeDisabled();
  fireEvent.submit(input.closest('form'));
  fireEvent.keyDown(document,{key:'Escape'});
  expect(onSave).toHaveBeenCalledOnce();expect(onCancel).not.toHaveBeenCalled();
  await act(async()=>release());
  expect(screen.getByRole('button',{name:'Сохранить'})).toBeEnabled();
});
