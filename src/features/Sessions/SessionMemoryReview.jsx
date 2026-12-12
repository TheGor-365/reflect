import React, { useEffect, useMemo, useRef, useState } from 'react';
import { LockKeyhole, ShieldCheck } from 'lucide-react';
import { requestContextConsent, CONTEXT_SCOPE } from '../../api/contextConsentService';
import {
  sessionMemoryPreviewUiEnabled, requestSessionMemoryPreview
} from '../../api/sessionMemoryPreviewService';
import { sessionMemoryReplyUiEnabled } from '../../api/sessionMemoryReplyService';
import { contextLevelPolicy } from '../../api/contextLevels';
import { useOwnerDeletionScope } from '../../security/OwnerDeletionContext';
import { ownerMutationOpen, runOwnerMutation } from '../../security/ownerMutationAdmission';
import { useConsentInvalidation } from '../../security/consentInvalidation';
import ReflectContentIcon,{MODE_CAPTIONS} from '../../components/common/ReflectContentIcon';
import AnimatedRegion from '../../components/common/AnimatedRegion';

/**
 * M3d.2a: owner-driven, preview-only inspector. Never sends any transcript
 * to Grok and never writes an external-dispatch approval. Existing one-message
 * composer remains the only SEND pathway.
 */
export default function SessionMemoryReview({
  sessionId, userId, draftMessage = '', disabled = false,
  onConfirmHistory = null, contextLevel, expanded = false, ordinaryContextEnabled = false, modeSuggestion = null
}) {
  const [grant, setGrant] = useState(null);
  const [preview, setPreview] = useState(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [externalApproved, setExternalApproved] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const generation = useRef(0);
  const ownerScope = useOwnerDeletionScope();
  const {epoch,online}=useConsentInvalidation();
  const binding = useMemo(() => ({userId, sessionId, draftMessage, contextLevel, ownerScope, epoch, online}),
    [userId, sessionId, draftMessage, contextLevel, ownerScope, epoch, online]);
  const activeBinding = useRef(binding);
  activeBinding.current = binding;
  const pendingLookup = useRef(null);
  const submittedBinding = useRef(null);
  const lastSuggestion=useRef(null);
  if(modeSuggestion)lastSuggestion.current=modeSuggestion;
  const suggestion=lastSuggestion.current;
  const current = () => activeBinding.current === binding && online && navigator.onLine !== false && ownerMutationOpen(ownerScope, userId);
  const assertCurrent = () => {
    if (!current()) throw Error('account-admission-blocked');
  };

  useEffect(() => {
    generation.current++;
    activeBinding.current = binding;
    pendingLookup.current = null;
    submittedBinding.current = null;
    setGrant(null); setPreview(null); setAcknowledged(false);
    setExternalApproved(false); setSubmitted(false);
    setBusy(false); setNotice('');
    return () => { if (activeBinding.current === binding) activeBinding.current = null; };
  }, [binding]);

  if (!sessionMemoryPreviewUiEnabled || !userId || !sessionId) return null;

  const policy = contextLevel === undefined
    ? { label: 'Подробный', maxTurns: 4, maxBytes: 1200 }
    : contextLevelPolicy(contextLevel);
  const bytes = new TextEncoder().encode(draftMessage.trim()).length;
  const draftReady = bytes > 0 && bytes <= 2000;
  const safeGrant = grant && grant.sourceId === sessionId &&
    grant.scope === CONTEXT_SCOPE && grant.expiresAtMs > Date.now();
  const canInteract = current() && !disabled && !busy && !submitted;
  const failMessage = 'Просмотр не подтверждён. Разрешение могло истечь или быть отозвано. ' +
    'Проверьте его заново; история не отправлялась в Grok.';

  const refreshGrant = async () => {
    if (!canInteract || !current() || pendingLookup.current === binding) return;
    pendingLookup.current = binding;
    const marker = generation.current;
    setGrant(null); setPreview(null); setAcknowledged(false);
    setExternalApproved(false);
    setBusy(true); setNotice('');
    try {
      const result = await runOwnerMutation(ownerScope, userId, () => {
        assertCurrent();
        return requestContextConsent({ action: 'list' }, {expectedOwner:userId, assertCurrent});
      });
      if (!current() || marker !== generation.current) return;
      const valid = (result.grants || []).filter(item =>
        item.sourceId === sessionId && item.scope === CONTEXT_SCOPE &&
        Number.isSafeInteger(item.expiresAtMs) && item.expiresAtMs > Date.now()
      ).sort((a,b) => a.expiresAtMs - b.expiresAtMs);
      if (!valid.length) {
        setNotice('Действующего разрешения на эту беседу нет. ' +
          'Выдайте его в «Настройках AI → Контекст и доступ к истории».');
      } else {
        setGrant(valid[0]);
        setNotice('Разрешение найдено. Просмотр выбранных фрагментов требует отдельного нажатия.');
      }
    } catch { if (current() && marker === generation.current) setNotice(failMessage); }
    finally {
      if (pendingLookup.current === binding) pendingLookup.current = null;
      if (current() && marker === generation.current) setBusy(false);
    }
  };

  const inspect = async () => {
    if (!current() || !canInteract || pendingLookup.current === binding || !draftReady || !safeGrant) return;
    const marker = generation.current;
    const requestId = globalThis.crypto?.randomUUID?.();
    if (!requestId) { setNotice('Предпросмотр на этом устройстве недоступен.'); return; }
    pendingLookup.current = binding;
    const assertPreviewCurrent = () => {
      assertCurrent();
      if (marker !== generation.current || grant.expiresAtMs <= Date.now()) throw Error('permission-denied');
    };
    setBusy(true); setPreview(null); setAcknowledged(false);
    setExternalApproved(false); setNotice('');
    try {
      const result = await runOwnerMutation(ownerScope, userId, () => {
        assertPreviewCurrent();
        return requestSessionMemoryPreview({
        grantId: grant.grantId, sourceId: sessionId, requestId,
        message: draftMessage.trim(),
          ...(contextLevel === undefined ? {} : { contextLevel })
        }, {expectedOwner:userId, assertCurrent:assertPreviewCurrent});
      });
      if (!current() || marker !== generation.current) return;
      if (grant.expiresAtMs <= Date.now()) throw Error('permission-denied');
      if (contextLevel !== undefined && result.contextLevel !== contextLevel) {
        throw new Error('preview-tier-mismatch');
      }
      setPreview(result);
      setNotice('Выдержки получены только с сервера Reflect. В Grok они не отправлялись.');
    } catch { if (current() && marker === generation.current) setNotice(failMessage); }
    finally {
      if (pendingLookup.current === binding) pendingLookup.current = null;
      if (current() && marker === generation.current) setBusy(false);
    }
  };

  const sendWithHistory = async (suggestedMode = null) => {
    if (!sessionMemoryReplyUiEnabled || typeof onConfirmHistory !== 'function' ||
        !canInteract || !safeGrant || !preview || !acknowledged ||
        !externalApproved || !draftReady || submitted || submittedBinding.current===binding ||
        (suggestedMode!==null&&suggestedMode!==modeSuggestion?.method) ||
        (contextLevel !== undefined && preview.contextLevel !== contextLevel)) return;
    const snapshot = Object.freeze({
      sourceId: sessionId, message: draftMessage.trim(),
      requestId: preview.requestId, approvedDigest: preview.approvalDigest,
      grantId: grant.grantId, confirmed: true,
      ...(suggestedMode===null?{}:{suggestedMode}),
      ...(contextLevel === undefined ? {} : { contextLevel })
    });
    // One deliberate click consumes this UI authorization irreversibly.
    // A failed or ambiguous response cannot be sent again with this preview.
    submittedBinding.current=binding;
    setSubmitted(true); setBusy(true);
    setPreview(null); setAcknowledged(false); setExternalApproved(false);
    setNotice('Отправка инициирована один раз. Если ответ не появится, ' +
      'проверьте квитанцию бесплатно. Не повторяйте платный запрос.');
    try { await onConfirmHistory(snapshot); }
    catch {
      setNotice('Результат не подтверждён. Проверьте бесплатный статус ' +
        'сохранённой реплики. Повторная отправка отключена.');
    } finally { setBusy(false); }
  };

  return (
    <details open={expanded} className="reflect-evidence-ledger reflect-memory-review"
      aria-label="Просмотр истории перед отправкой">
      <summary><ShieldCheck size={17} aria-hidden="true"/>
        {ordinaryContextEnabled ? 'Контекст текущей беседы — включён' : 'Контекст текущей беседы — отдельное разрешение'}</summary>
      <div className="reflect-evidence-ledger-content">
        <p>Для просмотра выдержек нужно выдать разрешение на конкретный сеанс
          в настройках AI. Сначала мы проверим его на сервере. Текст текущего
          черновика при просмотре передаётся только на сервер Reflect, не в Grok.</p>
        <p><LockKeyhole size={15} aria-hidden="true"/>
          <strong>Это предварительный просмотр, не разрешение передать историю в xAI.</strong>
          {ordinaryContextEnabled
            ? 'Обычная отправка уже использует выдержки текущего сеанса. Этот точный предпросмотр и отдельная отправка необязательны. Контекст можно отключить в настройках AI.'
            : 'Обычная кнопка «Отправить» передаёт Grok только текст поля. Для отдельной отправки с историей потребуется подтверждение ниже.'}
          Никаких автоматических отправок или повторов.</p>
        <p><strong>Выбранный уровень: {policy.label}.</strong>
          Для отдельного точного предпросмотра: максимум {policy.maxTurns} реплик, {policy.maxBytes} байт
          только из текущего сеанса. Изменить уровень можно в «Настройках AI»,
          затем сделать новый предпросмотр.</p>
        <div className="reflect-memory-review-actions">
          <button type="button" disabled={!canInteract}
            onClick={refreshGrant}>Проверить разрешение</button>
          <button type="button" onClick={inspect}
            disabled={!canInteract || !draftReady || !safeGrant}>
            {contextLevel === undefined
              ? 'Посмотреть до четырёх реплик'
              : 'Посмотреть до ' + policy.maxTurns + ' реплик'}
          </button>
        </div>
        {!draftReady && <p>Чтобы проверить контекст, сначала напишите
          сообщение в поле ввода (не больше 2000 байт).</p>}
        {!online && <p role="status">Нет сети. После восстановления проверьте разрешение заново.</p>}
        {notice && <p role="status">{notice}</p>}
        {online && preview && safeGrant && (
          <section aria-label="Просмотр разрешённой истории">
            <p>Источники: {preview.turns.length} ·
              объём {preview.totalBytes} байт.
              {preview.truncated ? ' Некоторые фрагменты сокращены.' : ''}</p>
            <ol className="reflect-memory-review-turns">
              {preview.turns.map(turn => (
                <li key={turn.sourceTurnId}>
                  <strong>{turn.role === 'user' ? 'Ваше сообщение' : 'Ответ Reflect'}</strong>
                  <p>{turn.content}</p>
                  {turn.truncated && <small>Фрагмент сокращён</small>}
                </li>
              ))}
            </ol>
            <label><input type="checkbox"
              checked={acknowledged}
              onChange={event => setAcknowledged(event.target.checked)} />
              Я ознакомился с показанными фрагментами. Это пока не разрешение
              отправить их в Grok.
            </label>
            {acknowledged && <p role="status">
              Просмотр отмечен только на этом экране. Само по себе
              ознакомление не разрешает передачу данных провайдеру.</p>}
            {sessionMemoryReplyUiEnabled &&
              typeof onConfirmHistory === 'function' && acknowledged && (
                <div className="reflect-memory-review-confirm" role="group"
                  aria-label="Отдельное разрешение отправить историю в Grok">
                  <p><strong>Передача внешнему провайдеру xAI / Grok.</strong>
                    Будет передан ваш новый вопрос и только показанные
                    выдержки текущего сеанса (максимум {policy.maxTurns}).
                    xAI может хранить API-запрос и ответ до 30 дней.
                    Это один потенциально платный запрос; повтор не производится
                    автоматически. Разрешение можно отозвать до отправки,
                    сняв отметку или закрыв предпросмотр.</p>
                  <label><input type="checkbox"
                    checked={externalApproved}
                    onChange={event => setExternalApproved(event.target.checked)}/>
                    Я отдельно разрешаю передать именно эти выдержки
                    и мой текущий вопрос в xAI для одного ответа.
                  </label>
                  <AnimatedRegion open={Boolean(modeSuggestion)} className="reflect-mode-suggestion-region">
                    {suggestion&&<div className="reflect-mode-suggestion">
                      <ReflectContentIcon kind={suggestion.method} size={17}/>
                      <div className="reflect-mode-suggestion-content">
                        <p>{suggestion.reason} Возможно, лучше подойдёт «{MODE_CAPTIONS[suggestion.method]}».</p>
                        <div className="reflect-mode-suggestion-actions">
                          <button type="button" className="reflect-detail-source-link"
                            disabled={!modeSuggestion||!canInteract||!safeGrant||!externalApproved||!acknowledged||!draftReady}
                            onClick={()=>sendWithHistory(suggestion.method)}>
                            <ReflectContentIcon kind={suggestion.method} size={16}/><span>Сменить для ответа и отправить с историей</span>
                          </button>
                        </div>
                      </div>
                    </div>}
                  </AnimatedRegion>
                  <button type="button" onClick={()=>sendWithHistory()}
                    disabled={!canInteract || !safeGrant || !externalApproved ||
                      !acknowledged || !draftReady}>
                    {modeSuggestion?'Оставить режим и отправить с историей':'Отправить в Grok с историей (один платный запрос)'}
                  </button>
                </div>
              )}
            <button type="button" onClick={() => {
              setPreview(null); setAcknowledged(false);
              setExternalApproved(false);
            }}>Скрыть просмотр</button>
          </section>
        )}
      </div>
    </details>
  );
}
