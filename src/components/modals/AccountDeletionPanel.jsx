import React, { useEffect, useId, useRef, useState } from 'react';
import { KeyRound } from 'lucide-react';
import useDialogFocus from './useDialogFocus';
import { reauthenticateDeletionOwner } from '../../hooks/accountDeletionReauth';

// Only explicitly injected demo capability; App does not construct or pass it.
// A local record is not proof of deletion, and this panel is not a lifecycle fence.
export function hasDeletionDemo(demo) {
  return demo?.enabled === true && demo.auth &&
    typeof demo.recovery?.inspect === 'function' &&
    ('lane' in demo ? typeof demo.lane?.run === 'function' :
      ['start', 'retry', 'checkStatus'].every(k => typeof demo.transport?.[k] === 'function'));
}
export default function AccountDeletionPanel({ user, demo, onBack }) {
  const id = useId();
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const [receipt, setReceipt] = useState(null);
  const pending = useRef(false);
  const mounted = useRef(false);
  const latest = useRef({ user, demo });
  latest.current = { user, demo };
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => { setDraft(null); setMessage(null); setReceipt(null); }, [user, demo]);
  const retained = demo != null && 'lane' in demo;
  const ready = Boolean(hasDeletionDemo(demo) && user?.uid && demo.auth.currentUser === user);
  const uid = user?.uid;
  const anonymous = user?.isAnonymous;
  const email = user?.email;
  const state = ready ? demo.recovery.inspect(uid) : { status: 'attention' };
  const phase = state.status;
  const panelRef = useDialogFocus({onEscape: ready && phase === 'idle' && !busy && onBack
    ? () => { if (!pending.current) onBack(); } : undefined});
  const currentDraft = draft?.owner === user && draft?.uid === uid &&
    draft?.anonymous === anonymous && draft?.email === email && draft?.demo === demo ? draft : null;
  const password = currentDraft?.password || '';
  const confirmed = currentDraft?.confirmed === true;
  const update = patch => setDraft({ owner: user, uid, anonymous, email, demo,
    password, confirmed, ...patch });
  const passwordRequired = anonymous !== true;
  const allowed = operation => operation === 'start' ? phase === 'idle' :
    operation === 'retry' ? state.canExplicitRetry === true :
    operation === 'checkStatus' && state.canCheckStatus === true;
  const eligible = operation => ready && allowed(operation) &&
    (operation === 'checkStatus' || confirmed) && (!passwordRequired || Boolean(password));

  async function perform(operation) {
    if (pending.current || !eligible(operation)) return;
    pending.current = true;
    setBusy(true);
    setDraft(null); // Clear the visible password/confirmation before any await.
    setMessage(null);
    setReceipt(null);
    const same = () => mounted.current && latest.current.user === user &&
      latest.current.demo === demo && demo.auth.currentUser === user &&
      user.uid === uid && user.isAnonymous === anonymous && user.email === email;
    try {
      if (!same()) return;
      const input = { ownerUid: uid,
        ...(operation !== 'checkStatus' ? { confirmed: true } : {}) };
      let result;
      if (retained) {
        // The lane owns reauth and transport within one exclusive lock.
        result = await demo.lane.run(operation, {...input,password});
      } else {
        await reauthenticateDeletionOwner({ auth: demo.auth, owner: user, ownerUid: uid,
          password, confirmed: true });
        if (!same()) return;
        result = await demo.transport[operation](input);
      }
      if (!same()) return;
      if (retained && result?.outcome === 'accepted' && result.status === 'accepted') {
        setReceipt({owner:user,demo,cleanup:result.localCleanup});
      }
      if (result?.outcome !== 'accepted') {
        setMessage({ owner: user, demo, text: 'Операция не подтверждена. Проверьте состояние запроса.' });
      }
    } catch {
      if (same()) setMessage({ owner: user, demo, text: 'Не удалось подтвердить личность или выполнить запрос.' });
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return (
    <section className="reflect-auth-card" role="dialog" aria-modal="true" aria-labelledby={id} ref={panelRef} tabIndex={-1}>
      <h1 id={id}>Удаление аккаунта — демо</h1>
      <p className="reflect-auth-notice">Запрос на удаление необратим после принятия. Принятие запроса не означает завершение удаления.</p>
      {phase === 'accepted' && <p role="status">{!retained || (receipt?.owner === user && receipt?.demo === demo)
        ? 'Запрос принят. Завершение удаления не подтверждено.'
        : 'Локальная запись о принятии запроса. Завершение удаления не подтверждено.'}</p>}
      {retained && phase === 'accepted' && receipt?.owner === user && receipt?.demo === demo &&
        receipt.cleanup === 'attention' && <p role="alert">Локальная очистка не подтверждена. Не повторяйте запрос автоматически.</p>}
      {phase === 'unconfirmed' && <p role="status">Результат запроса не подтверждён. Не создавайте новый аккаунт для восстановления.</p>}
      {(!ready || !['idle', 'accepted', 'unconfirmed'].includes(phase)) &&
        <p role="alert">Операция недоступна. Состояние требует проверки.</p>}
      {message && message.owner === user && message.demo === demo &&
        <p role="alert">{message.text}</p>}
      {ready && (phase === 'idle' || (phase === 'unconfirmed' &&
        (state.canCheckStatus || state.canExplicitRetry))) && (
        <div className="reflect-auth-form">
          {passwordRequired && <label>Текущий пароль для удаления
            <span className="reflect-auth-field">
              <KeyRound size={19} aria-hidden="true" />
              <input type="password" autoComplete="current-password" value={password}
                disabled={busy} onChange={e => update({ password: e.target.value })}/>
            </span>
          </label>}
          {(phase === 'idle' || state.canExplicitRetry) && <label className="reflect-auth-warning">
            <input type="checkbox" checked={confirmed} disabled={busy}
              onChange={e => update({ confirmed: e.target.checked })}/>
            <span>Подтверждаю запрос на удаление текущего аккаунта и его данных</span>
          </label>}
          {phase === 'idle' && <button type="button" className="reflect-auth-secondary"
            disabled={busy || !eligible('start')} onClick={() => void perform('start')}>
            Отправить запрос на удаление</button>}
          {phase === 'unconfirmed' && state.canCheckStatus && <button type="button"
            className="reflect-auth-secondary" disabled={busy || !eligible('checkStatus')}
            onClick={() => void perform('checkStatus')}>Проверить статус запроса</button>}
          {phase === 'unconfirmed' && state.canExplicitRetry && <button type="button"
            className="reflect-auth-secondary" disabled={busy || !eligible('retry')}
            onClick={() => void perform('retry')}>Повторить запрос на удаление</button>}
        </div>
      )}
      {busy && <p role="status">Проверяем запрос…</p>}
      {ready && phase === 'idle' && onBack && <button type="button"
        className="reflect-auth-secondary" disabled={busy} onClick={() => { if (!pending.current) onBack(); }}>
        Отмена</button>}
    </section>
  );
}
