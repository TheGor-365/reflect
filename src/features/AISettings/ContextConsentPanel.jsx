import React, { useEffect, useMemo, useRef, useState } from 'react';
import { LockKeyhole } from 'lucide-react';
import SmoothDisclosure from '../../components/common/SmoothDisclosure';
import {
  CONTEXT_CONSENT_VERSION, CONTEXT_SCOPE,
  contextConsentUiEnabled, requestContextConsent
} from '../../api/contextConsentService';
import ContextPreviewPanel from './ContextPreviewPanel';
import ReflectSelect from '../../components/ReflectSelect';
import { useConsentInvalidation, notifyConsentInvalidation } from '../../security/consentInvalidation';
import { useOwnerDeletionScope } from '../../security/OwnerDeletionContext';
import { ownerMutationOpen, runOwnerMutation } from '../../security/ownerMutationAdmission';
import StagingPreviewGate5AuditPanel from './StagingPreviewGate5AuditPanel';

/**
 * Owner-visible consent management ONLY. Session titles come from the
 * already owner-scoped app state; no session transcript goes to the server.
 * Grants are scoped to a saved session, not blanket permission to call Grok.
 */
export default function ContextConsentPanel({ userId, sessions = [] }) {
  const [selected, setSelected] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [grants, setGrants] = useState([]);
  const [loaded, setLoaded] = useState(false);
  // A separate QA harness may revoke a grant without updating this list.
  // Invalidate cached permissions immediately; never show a stale grant as active.
  const [auditRevokePending, setAuditRevokePending] = useState(false);
  const [auditRevokeInFlight, setAuditRevokeInFlight] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const ownerScope = useOwnerDeletionScope();
  const {epoch,online}=useConsentInvalidation();
  const binding = useMemo(() => ({userId, ownerScope, epoch, online}), [userId, ownerScope, epoch, online]);
  const activeBinding = useRef(binding);
  activeBinding.current = binding;
  const pending = useRef(null);
  const current = () => activeBinding.current === binding && online && navigator.onLine !== false && ownerMutationOpen(ownerScope, userId);
  const assertCurrent = () => {
    if (!current()) throw Error('account-admission-blocked');
  };

  useEffect(() => {
    activeBinding.current = binding;
    pending.current = null;
    setSelected('');
    setConfirmed(false);
    setGrants([]);
    setLoaded(false);
    setAuditRevokePending(false);
    setAuditRevokeInFlight(false);
    setBusy(false);
    setMessage('');
    return () => { if (activeBinding.current === binding) activeBinding.current = null; };
  }, [binding]);

  const choices = sessions.filter(s => typeof s?.id === 'string' &&
    /^[A-Za-z0-9_-]{1,128}$/.test(s.id)).slice(0, 100);

  const call = async (payload, action) => {
    if (!contextConsentUiEnabled || !current() || pending.current === binding || busy || auditRevokeInFlight ||
        (auditRevokePending && action !== 'list')) return;
    pending.current = binding;
    const options = { expectedOwner: userId, assertCurrent };
    setBusy(true); setMessage('');
    try {
      // The grant/revoke and its signed readback share one admission.
      const result = await runOwnerMutation(ownerScope, userId, async () => {
        assertCurrent();
        if (action === 'revoke') notifyConsentInvalidation();
        let response;
        try { response = await requestContextConsent(payload, options); }
        finally { if (action === 'revoke') notifyConsentInvalidation(); }
        assertCurrent();
        if (action === 'list') return response;
        const readback = await requestContextConsent({ action: 'list' }, options);
        assertCurrent();
        return readback;
      });
      if (!current()) return;
      if (action === 'list') {
        setGrants(result.grants);
        setLoaded(true);
        setAuditRevokePending(false);
        setMessage('Список действующих разрешений обновлён.');
      } else {
        // A successful write/revoke response alone is not enough to show
        // success. Re-check exactly this grant on the authenticated server.
        const serverGrants = result.grants;
        if (!Array.isArray(serverGrants)) {
          throw new Error('consent-unavailable');
        }
        if (action === 'grant' && !serverGrants.some(g =>
          g.grantId === payload.grantId &&
          g.sourceId === payload.sourceId &&
          g.scope === CONTEXT_SCOPE &&
          Number.isSafeInteger(g.expiresAtMs) &&
          g.expiresAtMs > Date.now())) {
          throw new Error('grant-readback-mismatch');
        }
        if (action === 'revoke' && serverGrants.some(g =>
          g.grantId === payload.grantId)) {
          throw new Error('revoke-readback-mismatch');
        }
        setGrants(serverGrants);
        setLoaded(true);
        setConfirmed(false);
        setMessage(action === 'grant'
          ? 'Разрешение подтверждено сервером на 15 минут. Передача в Grok требует отдельного просмотра и подтверждения в сеансе.'
          : 'Отзыв доступа подтверждён сервером. История в Grok не передавалась.');
      }
    } catch (error) {
      if (!current()) return;
      setMessage('Не удалось подтвердить операцию (код: ' +
        (['unauthenticated', 'reauthentication-required', 'permission-denied',
          'not-found', 'already-exists', 'resource-exhausted', 'invalid-argument',
          'unavailable', 'consent-unavailable', 'grant-readback-mismatch',
          'revoke-readback-mismatch'].includes(error?.message)
          ? error.message : 'consent-unavailable') +
        '). Проверьте действующие разрешения: операция могла выполниться, даже если подтверждение не удалось.');
      // On ambiguous errors do not imply grant or revoke succeeded.
      setLoaded(false);
      setGrants([]);
    } finally {
      if (pending.current === binding) pending.current = null;
      if (current()) setBusy(false);
    }
  };

  const grant = () => {
    if (!current() || pending.current === binding || auditRevokePending || !selected || !confirmed ||
        !choices.some(s => s.id === selected) ||
        !globalThis.crypto?.randomUUID) return;
    call({
      action: 'grant', grantId: globalThis.crypto.randomUUID(),
      scope: CONTEXT_SCOPE, sourceId: selected,
      consentVersion: CONTEXT_CONSENT_VERSION
    }, 'grant');
  };

  return (
    <section className="reflect-ai-settings-card reflect-context-consent"
      aria-label="Разрешения на историю">
      <div className="reflect-ai-settings-card-title">
        <LockKeyhole size={19} aria-hidden="true"/>
        <h3>Контекст и доступ к истории</h3>
      </div>
      <SmoothDisclosure label="Как работает отдельное разрешение на историю"
        iconKind="information" className="reflect-ai-setting-help">
        <p>По умолчанию доступ закрыт для отдельной истории вне обычного контекста
          текущей беседы. Можно разрешить только один конкретный сохранённый
          сеанс на 15 минут и отозвать доступ в любое время.
          Выдача разрешения не передаёт историю в Grok. В выбранном сеансе
          отдельно проверьте выдержки и подтвердите отправку.</p>
      </SmoothDisclosure>
      {!contextConsentUiEnabled ? (
        <p role="status" className="reflect-context-consent-off">
          Управление разрешениями ещё не включено на этом сервере.
          Никакие данные истории не отправляются в AI.
        </p>
      ) : (
        <div className="reflect-context-consent-controls">
          <ReflectSelect label="Выберите сохранённый сеанс" value={selected}
            className="reflect-context-source-select"
            options={[['', 'Не выбран'], ...choices.map(s => [s.id, String(s.title || 'Сеанс без названия').slice(0, 90)])]}
            disabled={!online || busy || auditRevokePending}
            onChange={value => { setSelected(value); setConfirmed(false); }}/>
          <label className="reflect-context-consent-confirm">
            <input type="checkbox" checked={confirmed} disabled={!online || busy || auditRevokePending || !selected}
              onChange={event => setConfirmed(event.target.checked)}/>
            Я разрешаю доступ только к выбранному сеансу на 15 минут.
          </label>
          <div className="reflect-context-consent-actions">
            <button type="button" disabled={!online || busy || auditRevokePending || !selected || !confirmed}
              onClick={grant}>Разрешить на 15 минут</button>
            <button type="button" disabled={!online || busy || auditRevokeInFlight}
              onClick={() => call({ action: 'list' }, 'list')}>Проверить разрешения</button>
          </div>
          {!online && <p role="status">Нет сети. После восстановления проверьте разрешения заново.</p>}
          {message && <p role="status" className="reflect-context-consent-message">{message}</p>}
          {auditRevokePending && loaded && <p role="alert">
            После запуска QA-отзыва список разрешений может быть устаревшим.
            Для подтверждения текущего состояния нажмите «Проверить разрешения».
            До обновления выдача и использование разрешений заблокированы.
          </p>}
          {loaded && !auditRevokePending && (grants.length ? (
            <ul className="reflect-context-consent-grants">
              {grants.map(g => {
                const title = choices.find(s => s.id === g.sourceId)?.title ||
                  'Сохранённый сеанс';
                return <li key={g.grantId}>
                  <span>{String(title).slice(0, 90)} · до {new Date(g.expiresAtMs).toLocaleTimeString('ru-RU')}</span>
                  <button type="button" disabled={!online || busy}
                    onClick={() => call({ action: 'revoke', grantId: g.grantId }, 'revoke')}>
                    Отозвать
                  </button>
                </li>;
              })}
            </ul>
          ) : <p role="status">Действующих разрешений нет.</p>)}
          <ContextPreviewPanel key={epoch} userId={userId} grants={grants}
            loaded={loaded} disabled={!online || busy || auditRevokePending} choices={choices}/>
          <StagingPreviewGate5AuditPanel userId={userId} grants={grants}
            loaded={loaded} disabled={!online || busy || auditRevokePending} choices={choices}
            onRevokeAttempt={() => {
              if (!current()) return;
              notifyConsentInvalidation();
              setAuditRevokePending(true);
              setAuditRevokeInFlight(true);
            }}
            onRevokeFinished={() => { notifyConsentInvalidation(); if (current()) setAuditRevokeInFlight(false); }}/>
        </div>
      )}
    </section>
  );
}
