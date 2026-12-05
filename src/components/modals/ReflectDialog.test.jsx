import React, { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import ChecklistFeedbackModal from './ChecklistFeedbackModal';
import ContentModal from './ContentModal';
import ReflectDialog from './ReflectDialog';

test('R9.1 feedback keeps comment editable and submits exactly once', async () => {
  const save = vi.fn().mockResolvedValue(undefined);
  const cancel = vi.fn();
  render(<ChecklistFeedbackModal goal={{ text: 'Тестовая цель' }}
    onSave={save} onCancel={cancel} />);
  expect(screen.getByRole('dialog', { name: 'Итог по цели' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Оценка 4 из 5' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Комментарий (необязательно)' }), {
    target: { value: 'Результат подтверждён' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save).toHaveBeenCalledWith({ rating: 4, comment: 'Результат подтверждён' });
  expect(cancel).not.toHaveBeenCalled();
});

test('R9.1 failed feedback write remains visible and retryable', async () => {
  const save = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined);
  render(<ChecklistFeedbackModal goal={{ text: 'QA' }} onSave={save} onCancel={() => {}} />);
  fireEvent.change(screen.getByRole('textbox', { name: 'Комментарий (необязательно)' }), {
    target: { value: 'Не потерять комментарий' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
  await screen.findByRole('alert');
  expect(screen.getByRole('textbox', { name: 'Комментарий (необязательно)' }))
    .toHaveValue('Не потерять комментарий');
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
});

test('R9.1 content dialog shows whole text and allows Escape', () => {
  const close = vi.fn();
  render(<ContentModal content={'Первая строка\nВторая строка'} onClose={close} />);
  expect(screen.getByRole('dialog', { name: 'Полное содержание' })).toBeInTheDocument();
  expect(screen.getByText(/Первая строка/)).toHaveTextContent('Вторая строка');
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(close).toHaveBeenCalledTimes(1);
});

test('S5 shared dialog focus ignores collapsed and disabled controls, wraps and restores opener', async () => {
  function Example(){
    const [open,setOpen]=useState(false);
    return <><button onClick={()=>setOpen(true)}>Open QA</button>
      {open && <ReflectDialog title="QA dialog" onClose={()=>setOpen(false)}>
        <details><summary>QA disclosure</summary><button>Hidden QA</button></details>
        <button disabled>Disabled QA</button><button>Last QA</button>
      </ReflectDialog>}</>;
  }
  render(<Example/>);
  const opener=screen.getByRole('button',{name:'Open QA'});
  opener.focus();fireEvent.click(opener);
  const panel=screen.getByRole('dialog');
  const close=screen.getByRole('button',{name:'Закрыть окно'});
  const last=screen.getByRole('button',{name:'Last QA'});
  expect(panel).toHaveFocus();
  fireEvent.keyDown(document,{key:'Tab',shiftKey:true});
  expect(last).toHaveFocus();
  fireEvent.keyDown(document,{key:'Tab'});
  expect(close).toHaveFocus();
  fireEvent.keyDown(document,{key:'Tab',shiftKey:true});
  expect(last).toHaveFocus();
  opener.focus();
  expect(panel).toHaveFocus();
  fireEvent.keyDown(document,{key:'Escape'});
  await waitFor(()=>expect(opener).toHaveFocus());
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('S5 Escape consumed by an inner control or a busy dialog does not close it', ()=>{
  const close=vi.fn();
  const {rerender}=render(<ReflectDialog title="QA" onClose={close}>
    <button onKeyDown={event=>{if(event.key==='Escape')event.preventDefault();}}>Inner QA</button>
  </ReflectDialog>);
  fireEvent.keyDown(screen.getByRole('button',{name:'Inner QA'}),{key:'Escape'});
  expect(close).not.toHaveBeenCalled();
  rerender(<ReflectDialog title="QA" onClose={close} closeDisabled><button disabled>Busy QA</button></ReflectDialog>);
  fireEvent.keyDown(document,{key:'Escape'});
  expect(close).not.toHaveBeenCalled();
});
