import React, { useEffect, useRef, useState } from 'react';
import { Download, FileJson2, ShieldAlert } from 'lucide-react';
import OwnerDataRecovery from './OwnerDataRecovery';
import { buildOwnerExport, downloadOwnerExport, ownerExportScope } from '../../security/ownerDataExport';

// Only exact, locally defined messages may cross the UI error boundary.
// SDK messages can contain private paths or identifiers; never render them.
const EXPORT_SAFE_MESSAGES = new Set([
  'Недопустимая дата в данных.',
  'В данных обнаружено неподдерживаемое поле.',
  'Циклические данные невозможно экспортировать.',
  'Неподдерживаемый тип поля Firestore.',
  'Экспорт доступен только после входа в собственный аккаунт.',
  'Аккаунт изменился во время экспорта. Никакой файл не создан.',
  'Ограниченный режим экспорта не подтверждён. Файл не создан.',
  'Экспорт памяти недоступен: очистка не подтверждена. Файл не создан.',
  'Ограниченная копия недоступна: состояние очистки не подтверждено.',
  'Экспорт превышает 25 МБ. Нужна постраничная защищённая выгрузка.',
  'Аккаунт сменился до скачивания.'
]);

function exportErrorMessage(failure) {
  const message = failure?.message;
  if (message === 'memory-erasure-fenced' || message === 'memory-unconfirmed-server-snapshot') {
    return 'Экспорт недоступен: состояние очистки или данные сервера не подтверждены. Файл не создан.';
  }
  return EXPORT_SAFE_MESSAGES.has(message)
    ? message : 'Экспорт не выполнен. Никакой файл не сформирован.';
}

/**
 * Only a deliberate owner action produces an unencrypted local JSON download.
 * Never persist the archive in app storage, never log it or transmit it to AI.
 */
export default function OwnerDataExport({ userId }) {
  const scope = ownerExportScope();
  const limited = scope === 'prototype-primary-copy';
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const busyRef = useRef(false);
  const activeUidRef = useRef(userId);
  activeUidRef.current = userId;

  useEffect(() => {
    setBusy(false);
    setMessage('');
    setError('');
    busyRef.current = false;
  }, [userId]);

  const handleExport = async () => {
    if (busyRef.current || !userId) return;
    const accepted = window.confirm(
      (limited ? 'Скачать ограниченную копию: сеансы, дневник, цели, настроение и профиль, без производной памяти? ' :
        'Скачать сеансы, дневник, цели, настроение, память и профиль в JSON? ') +
      'Файл НЕ зашифрован. Храните его только в защищённом месте и не ' +
      'загружайте в публичный GitHub, общие папки или сторонний ИИ.'
    );
    if (!accepted) return;
    busyRef.current = true;
    setBusy(true);
    setMessage('');
    setError('');

    try {
      const result = await buildOwnerExport({scope});
      if (activeUidRef.current !== userId) {
        throw new Error('Аккаунт сменился до скачивания.');
      }
      downloadOwnerExport(result.json);
      setMessage(
        'Запрос на скачивание сформирован: ' + result.count +
        ' документов, ' + Math.ceil(result.sizeBytes / 1024) +
        ' КБ. Убедитесь, что браузер действительно сохранил файл.'
      );
    } catch (failure) {
      // Never expose complete Firestore errors/paths that could contain
      // personal content or authentication metadata.
      if (activeUidRef.current === userId) setError(exportErrorMessage(failure));
    } finally {
      busyRef.current = false;
      if (activeUidRef.current === userId) setBusy(false);
    }
  };

  return (
    <section className="reflect-owner-export" aria-labelledby="reflect-owner-export-title">
      <div className="reflect-owner-export-heading">
        <FileJson2 size={18} aria-hidden="true" />
        <strong id="reflect-owner-export-title">Копия моих данных</strong>
      </div>
      <p>
        {limited
          ? 'Ограниченная копия: дневник, цели, настроение, сеансы и профиль. Темы, события и проекции памяти не включены. Выгрузка не удаляет данные с сервера.'
          : 'Можно сохранить собственные записи дневника, цели, отметки настроения, историю сеансов, память тем, события памяти и профиль. Выгрузка не удаляет данные с сервера.'}
      </p>
      <p className="reflect-owner-export-warning">
        <ShieldAlert size={16} aria-hidden="true" />
        JSON не зашифрован. Это личная копия, но пока не проверенный формат
        автоматического восстановления. При изменении записей во время экспорта
        разные разделы могут относиться к разным моментам времени.
        Серверные согласия, AI-квитанции и другие служебные записи в этот
        клиентский архив не входят. {limited ? 'Ограниченная копия не предназначена для восстановления и не доказывает очистку содержимого.' : 'R10 JSON нельзя автоматически восстановить.'}
      </p>
      <button type="button" onClick={handleExport} disabled={busy || !userId}
        className="reflect-auth-secondary reflect-owner-export-button">
        <Download size={17} aria-hidden="true" />
        {busy ? 'Проверяем и собираем записи…' : limited ? 'Скачать ограниченную копию (JSON)' : 'Скачать мои данные (JSON)'}
      </button>
      {message && <p className="reflect-owner-export-status" role="status">{message}</p>}
      {error && <p className="reflect-auth-error" role="alert">{error}</p>}
      <OwnerDataRecovery userId={userId}/>
    </section>
  );
}
