import React, {
  forwardRef, useEffect, useImperativeHandle, useRef, useState
} from 'react';
import { CheckCircle2, KeyRound, LockKeyhole, ShieldAlert, Trash2 } from 'lucide-react';
import {
  discardProtectedDraft, openProtectedDraft, protectedDraftExists
} from '../../security/protectedDraft';
import { useOwnerDeletionScope } from '../../security/OwnerDeletionContext';

/**
 * Optional encrypted draft; not a substitute for server-confirmed persistence.
 * The user supplies a separate phrase in each tab. No plaintext or CryptoKey
 * is stored in localStorage. All saves are serialized and checked for conflicts.
 */
const ProtectedDraftControls = forwardRef(function ProtectedDraftControls({
  userId, surface, value, onRestore, compact = false, suspended = false
}, ref) {
  const scope = useOwnerDeletionScope();
  const [available, setAvailable] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [editingPhrase, setEditingPhrase] = useState(false);
  const [phrase, setPhrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('off');
  const [error, setError] = useState('');
  const controllerRef = useRef(null);
  const queueRef = useRef(Promise.resolve());
  const timerRef = useRef(null);
  const revisionRef = useRef(0);
  const generationRef = useRef(0);
  const scopeRef = useRef({ userId, surface, scope });
  scopeRef.current = { userId, surface, scope };
  const current = (generation, owner = userId, area = surface) =>
    generationRef.current === generation && scopeRef.current.userId === owner &&
    scopeRef.current.surface === area && scopeRef.current.scope === scope &&
    (!scope || (scope.isOpen(owner) &&
      (scope.recheckAdmission === undefined || scope.recheckAdmission())));

  // Only the explicitly bound coordinator facade adds browser admission.
  // Revalidate the component generation AFTER waiting for the shared lock.
  // The inner encrypted-draft API retains its existing same-context fence.
  const admit = (generation, operation, owner = userId, area = surface) => {
    const guarded = () => {
      if (!current(generation, owner, area)) throw Error('account-admission-blocked');
      return operation();
    };
    return scope?.runWriter === undefined ? guarded() : scope.runWriter(owner, guarded);
  };

  useEffect(() => {
    generationRef.current++;
    revisionRef.current++;
    clearTimeout(timerRef.current);
    controllerRef.current = null;
    queueRef.current = Promise.resolve();
    setEnabled(false);
    setBusy(false);
    setEditingPhrase(false);
    setPhrase('');
    setError('');
    setStatus('off');
    try { setAvailable((!scope || scope.isOpen(userId)) && protectedDraftExists(userId, surface)); }
    catch { setAvailable(false); }
    return () => {
      generationRef.current++;
      clearTimeout(timerRef.current);
      controllerRef.current = null;
    };
  }, [userId, surface, scope]);

  useEffect(() => {
    if (!enabled || !controllerRef.current || (scope && !scope.isOpen(userId))) return;
    const generation = generationRef.current;
    const active = controllerRef.current;
    const uid = userId;
    const draftSurface = surface;
    const revision = ++revisionRef.current;
    clearTimeout(timerRef.current);
    setStatus('pending');
    timerRef.current = setTimeout(() => {
      // A previous write may be encrypting; serialize updates so an older
      // result cannot win over a newer edit in the same tab.
      queueRef.current = queueRef.current.then(async () => {
        if (controllerRef.current !== active || !current(generation, uid, draftSurface)) return;
        await admit(generation, async () => {
          if (controllerRef.current !== active || revisionRef.current !== revision) return;
          setStatus('saving');
          await active.write({ title: value.title || '', text: value.text || '' });
          if (current(generation, uid, draftSurface) && controllerRef.current === active && revisionRef.current === revision) {
            setStatus('saved');
            setAvailable(true);
            setError('');
          }
        }, uid, draftSurface);
      }).catch(failure => {
        if (current(generation, uid, draftSurface) && controllerRef.current === active) {
          setStatus('error');
          setError(failure?.message || 'Не удалось зашифровать локальный черновик.');
        }
      });
    }, 350);
    return () => clearTimeout(timerRef.current);
  }, [value?.title, value?.text, enabled, userId, surface, scope]);

  useImperativeHandle(ref, () => ({
    async clearAfterCommit() {
      const generation = generationRef.current;
      if (!current(generation)) return;
      revisionRef.current++;
      clearTimeout(timerRef.current);
      const old = controllerRef.current;
      controllerRef.current = null;
      setEnabled(false);
      setStatus('off');
      if (!old) return;
      await queueRef.current.catch(() => undefined);
      if (!current(generation)) return;
      try {
        await admit(generation, () => {
          old.discard();
          setAvailable(false);
          setError('');
        });
      } catch (failure) {
        // Firestore save already succeeded. Keep encrypted copy if another
        // tab has changed it; never silently delete the other tab's draft.
        if (current(generation)) {
          setAvailable(true);
          setError(failure?.message || 'Локальный черновик не удалён.');
        }
      }
    }
  }), [userId, surface, scope]);

  const unlock = async event => {
    event.preventDefault();
    const generation = generationRef.current;
    if (busy || !current(generation)) return;
    setBusy(true);
    setError('');
    try {
      const { userId: owner, surface: area } = scopeRef.current;
      await admit(generation, async () => {
        const handle = await openProtectedDraft({
          uid: owner, surface: area, passphrase: phrase,
          ...(scope ? { draftFence: scope.draftFence } : {})
        });
        if (!current(generation, owner, area)) return;
        if (handle.recovered) {
          if ((value.text || value.title) &&
              !window.confirm('В форме есть текст. Заменить его восстановленным черновиком?')) {
            return;
          }
          if (!current(generation, owner, area)) return;
          onRestore(handle.recovered);
        }
        if (!current(generation, owner, area)) return;
        controllerRef.current = handle;
        queueRef.current = Promise.resolve();
        setEnabled(true);
        setEditingPhrase(false);
        setPhrase('');
        setStatus('pending');
      }, owner, area);
    } catch (failure) {
      if (current(generation)) setError(failure?.message || 'Не удалось открыть защищённый черновик.');
    } finally {
      if (current(generation)) setBusy(false);
    }
  };

  const deleteLocal = async () => {
    const generation = generationRef.current;
    if (!current(generation)) return;
    if (!window.confirm('Удалить только локальную зашифрованную копию? Текст в форме останется.')) return;
    revisionRef.current++;
    clearTimeout(timerRef.current);
    const previous = controllerRef.current;
    controllerRef.current = null;
    setEnabled(false);
    setStatus('off');
    // The in-flight WebCrypto write must finish before deleting a copy;
    // otherwise it could reappear after the user's explicit deletion.
    await queueRef.current.catch(() => undefined);
    if (!current(generation)) return;
    try {
      await admit(generation, () => {
        if (previous) previous.discard();
        else if (scope) discardProtectedDraft(userId, surface, undefined, scope.draftFence);
        else discardProtectedDraft(userId, surface);
        setAvailable(false);
        setError('');
      });
    } catch (failure) {
      if (current(generation)) {
        setAvailable(true);
        setError(failure?.message || 'Не удалось удалить локальную копию.');
      }
    }
  };

  // Retain the bound controller for acknowledged-write cleanup, but no
  // draft, phrase, controls or private state in the DOM while revalidating.
  if (suspended) return null;
  return (
    <section className={`reflect-protected-draft${compact ? ' reflect-protected-draft--compact' : ''}`} aria-label="Защищённый локальный черновик">
      <div className="reflect-protected-draft-heading">
        <LockKeyhole size={17} aria-hidden="true"/>
        <strong>{compact ? 'Локальный черновик' : 'Защищённый черновик'}</strong>
        {enabled && status === 'saved' && <CheckCircle2 size={17} aria-hidden="true" />}
      </div>
      <p className="reflect-protected-draft-help">
        {compact
          ? 'Необязательно. Зашифрованная копия останется в этом браузере. Для восстановления нужна отдельная фраза.'
          : 'По желанию: шифрование AES-GCM на этом устройстве. Ключ из отдельной фразы не сохраняется. В другом браузере черновик не появится.'}
      </p>

      {!enabled && !editingPhrase && (
        <div className="reflect-protected-draft-actions">
          <button type="button" onClick={() => setEditingPhrase(true)}>
            <KeyRound size={15} aria-hidden="true" />
            {available ? 'Восстановить локальный черновик' : compact ? 'Защитить текст на устройстве' : 'Включить шифрование черновика'}
          </button>
          {available && <button type="button" onClick={deleteLocal} aria-label="Удалить локальную зашифрованную копию">
            <Trash2 size={15} aria-hidden="true"/> Удалить копию
          </button>}
        </div>
      )}

      {editingPhrase && (
        <form className="reflect-protected-draft-unlock" onSubmit={unlock}>
          <label htmlFor={'reflect-draft-phrase-' + surface.replace(/[^a-z0-9]/gi, '-')}>
            {available ? 'Фраза для восстановления' : compact ? 'Придумайте отдельную фразу' : 'Новая фраза для шифрования'}
          </label>
          <input
            id={'reflect-draft-phrase-' + surface.replace(/[^a-z0-9]/gi, '-')}
            type="password" autoComplete="new-password" minLength={12}
            required value={phrase} disabled={busy}
            placeholder="Минимум 12 символов" onChange={event => setPhrase(event.target.value)}
          />
          <div className="reflect-protected-draft-actions">
            <button type="submit" disabled={busy || phrase.length < 12}>
              {busy ? 'Проверка шифрования…' : available ? 'Расшифровать' : 'Включить'}
            </button>
            <button type="button" disabled={busy} onClick={() => {
              setEditingPhrase(false); setPhrase(''); setError('');
            }}>Отмена</button>
          </div>
          <p className="reflect-protected-draft-help">
            {compact
              ? 'Не используйте пароль аккаунта. Если забыть фразу, копию не восстановить.'
              : 'Не используйте пароль Firebase. Если потеряете эту фразу, локальный черновик нельзя будет расшифровать.'}
          </p>
        </form>
      )}

      {enabled && (
        <div className="reflect-protected-draft-actions">
          <p role="status" className="reflect-protected-draft-state">
            {status === 'saved' ? 'Черновик зашифрован и сохранён на устройстве.' :
              status === 'error' ? 'Не удалось сохранить локальную копию.' :
                'Шифруем изменения… Не закрывайте вкладку до подтверждения.'}
          </p>
          <button type="button" onClick={deleteLocal}><Trash2 size={15} aria-hidden="true"/> Удалить копию</button>
        </div>
      )}
      {error && <p className="reflect-protected-draft-error" role="alert">
        <ShieldAlert size={15} aria-hidden="true" /> {error}
      </p>}
    </section>
  );
});

export default ProtectedDraftControls;
