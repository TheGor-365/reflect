import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import OwnerDataExport from './OwnerDataExport';

const mock = vi.hoisted(() => ({
  build: vi.fn(), download: vi.fn(), scope: vi.fn()
}));
vi.mock('../../security/ownerDataExport', () => ({
  buildOwnerExport: mock.build,
  downloadOwnerExport: mock.download,
  ownerExportScope: mock.scope
}));

vi.mock('./OwnerDataRecovery', () => ({
  default: () => null
}));

beforeEach(() => {
  vi.clearAllMocks();
  mock.scope.mockReturnValue('full');
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  mock.build.mockResolvedValue({
    json: '{\n  "format": "reflect-owner-data-export"\n}',
    count: 4,
    sizeBytes: 2048
  });
});

afterEach(() => vi.restoreAllMocks());

test('guest/registered owner sees explicit export warning and consent before any query', () => {
  render(<OwnerDataExport userId="synthetic-owner" />);
  expect(screen.getByText(/JSON не зашифрован/)).toBeInTheDocument();
  expect(mock.build).not.toHaveBeenCalled();
});

test('rejecting consent does not read, download or mutate any data', async () => {
  window.confirm.mockReturnValue(false);
  render(<OwnerDataExport userId="synthetic-owner" />);
  fireEvent.click(screen.getByRole('button', { name: 'Скачать мои данные (JSON)' }));
  expect(mock.build).not.toHaveBeenCalled();
  expect(mock.download).not.toHaveBeenCalled();
});

test('explicit export reports only a download request, not confirmed filesystem writing', async () => {
  render(<OwnerDataExport userId="synthetic-owner" />);
  fireEvent.click(screen.getByRole('button', { name: 'Скачать мои данные (JSON)' }));
  await waitFor(() => expect(mock.download).toHaveBeenCalledOnce());
  expect(mock.download).toHaveBeenCalledWith(
    '{\n  "format": "reflect-owner-data-export"\n}'
  );
  expect(screen.getByRole('status')).toHaveTextContent('Убедитесь, что браузер действительно сохранил файл');
});

test('failed Firestore read never initiates a partial or fabricated download', async () => {
  mock.build.mockRejectedValueOnce(new Error('Сбой доступа к Firestore'));
  render(<OwnerDataExport userId="synthetic-owner" />);
  fireEvent.click(screen.getByRole('button', { name: 'Скачать мои данные (JSON)' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Экспорт не выполнен. Никакой файл не сформирован.');
  expect(mock.download).not.toHaveBeenCalled();
});

test('busy export prevents a second concurrent download', async () => {
  let resolve;
  mock.build.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  render(<OwnerDataExport userId="synthetic-owner" />);
  fireEvent.click(screen.getByRole('button', { name: 'Скачать мои данные (JSON)' }));
  expect(screen.getByRole('button', { name: 'Проверяем и собираем записи…' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Проверяем и собираем записи…' }));
  expect(mock.build).toHaveBeenCalledTimes(1);
  resolve({ json: '{\n}', count: 0, sizeBytes: 3 });
  await waitFor(() => expect(mock.download).toHaveBeenCalledTimes(1));
});

test('fenced memory export never initiates a download', async () => {
  mock.build.mockRejectedValueOnce(new Error('Экспорт памяти недоступен: очистка не подтверждена. Файл не создан.'));
  render(<OwnerDataExport userId="synthetic-owner" />);
  fireEvent.click(screen.getByRole('button', { name: 'Скачать мои данные (JSON)' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('очистка не подтверждена');
  expect(mock.download).not.toHaveBeenCalled();
});

test('prototype copy is explicitly labelled and uses only the restricted scope', async()=>{
  mock.scope.mockReturnValue('prototype-primary-copy');
  mock.build.mockResolvedValueOnce({json:'{\n  "format": "reflect-owner-primary-copy"\n}',count:4,sizeBytes:2048});
  render(<OwnerDataExport userId="synthetic-owner"/>);
  expect(screen.getByText(/Темы, события и проекции памяти не включены/)).toBeInTheDocument();
  expect(screen.queryByRole('button',{name:'Скачать мои данные (JSON)'})).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'Скачать ограниченную копию (JSON)'}));
  expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('без производной памяти'));
  await waitFor(()=>expect(mock.download).toHaveBeenCalledOnce());
  expect(mock.build).toHaveBeenCalledWith({scope:'prototype-primary-copy'});
});
test('restricted copy failure never falls back to full export',async()=>{
  mock.scope.mockReturnValue('prototype-primary-copy');
  mock.build.mockRejectedValueOnce(new Error('Ограниченный режим экспорта не подтверждён'));
  render(<OwnerDataExport userId="synthetic-owner"/>);
  fireEvent.click(screen.getByRole('button',{name:'Скачать ограниченную копию (JSON)'}));
  await screen.findByRole('alert');
  expect(mock.build).toHaveBeenCalledTimes(1);
  expect(mock.download).not.toHaveBeenCalled();
});


test.each(['memory-erasure-fenced', 'memory-unconfirmed-server-snapshot'])('restricted denial %s is localized without fallback or download', async (code) => {
  mock.scope.mockReturnValue('prototype-primary-copy');
  mock.build.mockRejectedValueOnce(new Error(code));
  render(<OwnerDataExport userId="synthetic-owner"/>);
  fireEvent.click(screen.getByRole('button', {name:'Скачать ограниченную копию (JSON)'}));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Экспорт недоступен: состояние очистки или данные сервера не подтверждены. Файл не создан.');
  expect(alert).not.toHaveTextContent(code);
  expect(mock.build).toHaveBeenCalledTimes(1);
  expect(mock.download).not.toHaveBeenCalled();
});

test('unknown SDK details never enter the export alert', async () => {
  mock.scope.mockReturnValue('prototype-primary-copy');
  mock.build.mockRejectedValueOnce(new Error('permission denied for artifacts/synthetic-app/users/private-id/diaryNotes'));
  render(<OwnerDataExport userId="synthetic-owner"/>);
  fireEvent.click(screen.getByRole('button', {name:'Скачать ограниченную копию (JSON)'}));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Экспорт не выполнен. Никакой файл не сформирован.');
  expect(alert).not.toHaveTextContent('private-id');
  expect(mock.download).not.toHaveBeenCalled();
});
