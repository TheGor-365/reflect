import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArchiveRestore, FileCheck2, LockKeyhole, ShieldAlert } from 'lucide-react';
import {
  demoRecoveryAllowed, inspectOwnerArchive, restoreMissingOwnerDocsInDemo
} from '../../security/ownerDataRecovery';
import { auditOwnerSchema } from '../../security/schemaAudit';
import { useOwnerDeletionScope } from '../../security/OwnerDeletionContext';
import { ownerMutationOpen, runOwnerMutation } from '../../security/ownerMutationAdmission';

/**
 * File is inspected entirely in the browser. Only a local demo emulator can
 * offer an explicit create-only restore; production never has this action.
 */
export default function OwnerDataRecovery({ userId }) {
  const [inspection, setInspection] = useState(null);
  const [schemaAudit, setSchemaAudit] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);
  const [typedConfirmation, setTypedConfirmation] = useState('');
  const inputRef = useRef(null);
  const ownerScope = useOwnerDeletionScope();
  const binding = useMemo(() => ({userId, ownerScope}), [userId, ownerScope]);
  const activeBinding = useRef(binding);
  activeBinding.current = binding;
  const busyRef = useRef(null);
  const current = () => activeBinding.current === binding && ownerMutationOpen(ownerScope, userId);
  const assertCurrent = () => {
    if (!current()) throw Error('account-admission-blocked');
  };
  const isDemo = demoRecoveryAllowed();

  useEffect(() => {
    activeBinding.current = binding;
    setInspection(null);
    setSchemaAudit(null);
    setBusy(false);
    setError('');
    setResult('');
    setAcknowledged(false);
    setTypedConfirmation('');
    busyRef.current = null;
    if (inputRef.current) inputRef.current.value = '';
    return () => { if (activeBinding.current === binding) activeBinding.current = null; };
  }, [binding]);

  const chooseFile = async event => {
    if (!current() || busyRef.current === binding) return;
    const file = event.target.files?.[0];
    const owner = userId;
    setInspection(null);
    setSchemaAudit(null);
    setError('');
    setResult('');
    setAcknowledged(false);
    setTypedConfirmation('');
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.json')) {
      setError('Нужен файл экспорта JSON.');
      return;
    }
    if (file.size > 25 * 1024 * 1024) {
      setError('Файл больше 25 МБ.');
      return;
    }
    busyRef.current = binding;
    setBusy(true);
    try {
      const raw = await file.text();
      if (!current()) return;
      const verified = inspectOwnerArchive(raw, { uid: owner });
      // Local in-memory read only; the report includes numeric counts, never
      // personal text, field names, document IDs or the user UID.
      const report = auditOwnerSchema(verified);
      // The recovery object is not modified: its original verified structure
      // and explicit confirmation controls remain the only restore input.
      setInspection(verified);
      setSchemaAudit(report);
    } catch (failure) {
      if (current()) {
        setError(failure?.message || 'Проверка файла не удалась.');
      }
    } finally {
      if (busyRef.current === binding) busyRef.current = null;
      if (current()) setBusy(false);
    }
  };

  const recover = async () => {
    if (!current() || !isDemo || busyRef.current === binding || !inspection || !acknowledged ||
        typedConfirmation !== 'ВОССТАНОВИТЬ') return;
    const owner = userId;
    if (!window.confirm(
      'Только локальный Firebase Emulator. Создать отсутствующие документы из ' +
      'этого файла без перезаписи существующих? Любой конфликт отменит операцию.'
    )) return;
    if (!current()) return;
    busyRef.current = binding;
    setBusy(true);
    setError('');
    setResult('');
    try {
      const summary = await runOwnerMutation(ownerScope, owner, () => {
        assertCurrent();
        return restoreMissingOwnerDocsInDemo(inspection, ownerScope === undefined
          ? {uid: owner} : {uid: owner, assertCurrent});
      });
      if (!current()) return;
      setResult(
        'Проверено: ' + (summary.created + summary.alreadyPresent) +
        '. Создано отсутствующих документов: ' + summary.created +
        '. Уже существовало без отличий: ' + summary.alreadyPresent + '.'
      );
      setAcknowledged(false);
      setTypedConfirmation('');
    } catch (failure) {
      if (current()) {
        setError(failure?.message || 'Восстановление не выполнено.');
      }
    } finally {
      if (busyRef.current === binding) busyRef.current = null;
      if (current()) setBusy(false);
    }
  };

  return (
    <details className="reflect-owner-recovery">
      <summary><ArchiveRestore size={16} aria-hidden="true"/>
        Проверить архив и восстановить тестовые записи
      </summary>
      <div className="reflect-owner-recovery-body">
        <p>Проверка файла выполняется только в браузере: мы не отправляем
          личные записи на сервер при выборе файла.</p>
        <p className="reflect-owner-export-warning">
          <ShieldAlert size={16} aria-hidden="true"/>
          JSON не зашифрован. Открывайте его только на доверенном устройстве.
          Восстановление доступно исключительно в локальном Firebase Emulator;
          production никогда не изменяется этой функцией.
        </p>
        <label htmlFor="reflect-owner-import-file">Файл экспорта Reflect (JSON)</label>
        <input ref={inputRef} id="reflect-owner-import-file" type="file"
          accept=".json,application/json" disabled={busy || !userId}
          onChange={chooseFile}/>
        {busy && <p role="status">Проверяем файл или документы…</p>}
        {inspection && (
          <div className="reflect-owner-recovery-summary" aria-label="Результат проверки архива">
            <div className="reflect-owner-export-heading">
              <FileCheck2 size={17} aria-hidden="true" />
              <strong>Структура архива проверена</strong>
            </div>
            <p>Документов: {inspection.total} · Профиль: {inspection.hasProfile ? 'есть' : 'нет'}</p>
            <p>Сеансы: {inspection.counts.sessions} · Цели: {inspection.counts.goals}
              {' '}· Настроение: {inspection.counts.moods}
              {' '}· Дневник: {inspection.counts.diaryNotes}</p>
            {inspection.schemaVersion === 2 && (
              <p>Темы памяти: {inspection.counts.memoryTopics}
                {' '}· События: {inspection.counts.memoryEvents}
                {' '}· Проекции: {inspection.counts.memoryProjections}</p>
            )}
            <p>Данные записей намеренно не выводятся на экран.
              Файл не имеет криптографической подписи и не доказывает подлинность содержимого.</p>
            {schemaAudit && (
              <details className="reflect-owner-schema-audit">
                <summary>Совместимость данных со staging</summary>
                <div aria-label="Сводка структуры архива">
                  <p>Проверено документов: {schemaAudit.totals.documents}
                    {' '}· Коллекций с данными: {schemaAudit.reviewedCollections} из {Object.keys(schemaAudit.collectionSummary).length}</p>
                  <p>Нестандартных полей: {schemaAudit.totals.unknownFields}
                    {' '}· Структурных предупреждений: {schemaAudit.totals.shapeWarnings}</p>
                  <p>Старых записей без номера версии: {schemaAudit.totals.legacyEntries}
                    {' '}· Сохранённых предыдущих версий: {schemaAudit.totals.noteVersions}</p>
                  <p>Больших документов: {schemaAudit.totals.nearLimitDocuments}
                    {' '}· Очень больших: {schemaAudit.totals.oversizedDocuments}</p>
                  {schemaAudit.memoryRequiresServerAttestation && (
                    <p>События памяти требуют независимой серверной аттестации;
                      проверки имён полей недостаточно для подтверждения истории.</p>
                  )}
                  <p>Это только анализ локального файла. Никакие записи не изменяются.
                    Отсутствие предупреждений не означает готовность Rules к production.
                    Старые форматы не удаляются и не считаются повреждёнными.</p>
                </div>
              </details>
            )}
            {isDemo ? (
              inspection.canRestore ? (
                <>
                  <label className="reflect-owner-recovery-consent">
                    <input type="checkbox" checked={acknowledged}
                      onChange={e => setAcknowledged(e.target.checked)}/>
                    Только тестовая среда. Существующие отличающиеся данные
                    не будут перезаписаны; в случае конфликта операция отменяется.
                  </label>
                  <label htmlFor="reflect-recovery-confirmation">
                    Введите ВОССТАНОВИТЬ для подтверждения
                  </label>
                  <input id="reflect-recovery-confirmation" value={typedConfirmation}
                    autoComplete="off" spellCheck={false}
                    onChange={e => setTypedConfirmation(e.target.value)}/>
                  <button type="button" className="reflect-auth-secondary reflect-owner-export-button"
                    disabled={busy || !acknowledged || typedConfirmation !== 'ВОССТАНОВИТЬ'}
                    onClick={recover}>
                    <LockKeyhole size={16} aria-hidden="true"/>
                    Восстановить отсутствующие записи в тестовой среде
                  </button>
                </>
              ) : inspection.schemaVersion === 2 ? (
                <p>R10 архив включает память. Восстановление отключено,
                  пока не готова серверная проверка событий и источников.
                  Файл доступен только для просмотра структуры.</p>
              ) : (
                <p>Для атомарного восстановления необходимо не более 100 документов
                  и размер файла не больше 1 МБ. Этот файл можно только просмотреть.</p>
              )
            ) : (
              <p>В настоящем приложении восстановление отключено до отдельной
                проверки безопасности, резервных копий и правил Firestore.</p>
            )}
          </div>
        )}
        {result && <p className="reflect-owner-export-status" role="status">{result}</p>}
        {error && <p className="reflect-auth-error" role="alert">{error}</p>}
      </div>
    </details>
  );
}
