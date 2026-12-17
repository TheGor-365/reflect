import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import ReflectContentIcon, {
  MODE_CAPTIONS
} from '../../components/common/ReflectContentIcon';
import { ACCOUNT_MODE, AUTO_MODE, MODE_OPTIONS, normalizedSessionMode } from './sessionModeModel';
import { saveSessionMode } from './sessionModePersistence';
import { useOwnerDeletionScope } from '../../security/OwnerDeletionContext';
import { ownerMutationOpen, runOwnerMutation } from '../../security/ownerMutationAdmission';

/**
 * Immediate-selection, owner-bound mode picker.
 * Choosing a saved-session mode starts ONE Firestore write + server readback.
 * The enclosing Sessions screen blocks a paid send during that write; no
 * Grok request, provider cost or additional history grant is performed here.
 */
export default function SessionModePicker({
  userId, sessionId = null, value = ACCOUNT_MODE, accountMode = null,
  onSaved, onNewSessionMode, onDirtyChange, disabled = false, autoAvailable = false
}) {
  const safe = normalizedSessionMode(value);
  const [draft, setDraft] = useState(safe || ACCOUNT_MODE);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState('');
  const rootRef = useRef(null);
  const ownerScope = useOwnerDeletionScope();
  const binding = useMemo(() => ({userId, sessionId, ownerScope}), [userId, sessionId, ownerScope]);
  const active = useRef(binding);
  active.current = binding;
  const pendingBinding = useRef(null);
  useEffect(() => {
    active.current = binding;
    return () => { if (active.current === binding) active.current = null; };
  }, [binding]);
  const current = () => active.current === binding && ownerMutationOpen(ownerScope, userId);
  const assertCurrent = () => {
    if (!current()) throw Error('account-admission-blocked');
  };
  const run = (operation, args) => runOwnerMutation(ownerScope, userId, () => {
    assertCurrent();
    return operation(ownerScope === undefined ? args : {...args, assertCurrent});
  });

  useEffect(() => {
    setDraft(safe || ACCOUNT_MODE);
    setOpen(false);
    setPending(false);
    setFeedback('');
  }, [binding, safe]);
  useEffect(() => {
    if (!open) return undefined;
    const outside = event => {
      if (!rootRef.current?.contains(event.target)) setOpen(false);
    };
    const keydown = event => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', keydown);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', keydown);
    };
  }, [open]);

  const choose = async next => {
    if (disabled || pending || pendingBinding.current === binding || !current() || safe === null ||
        normalizedSessionMode(next) === null || (next === AUTO_MODE && !autoAvailable)) return;
    setOpen(false);
    setDraft(next);
    setFeedback('');
    if (!sessionId) {
      onNewSessionMode?.(next);
      return;
    }
    if (next === safe) {
      onDirtyChange?.(false);
      return;
    }
    const scope = { userId, sessionId };
    pendingBinding.current = binding;
    onDirtyChange?.(true);
    setPending(true);
    try {
      const saved = await run(saveSessionMode, { ...scope, mode: next });
      if (!current()) return;
      onSaved?.(saved);
      onDirtyChange?.(false);
      // The selected mode already communicates success; retain errors only.
      setFeedback('');
    } catch {
      if (current()) {
        setDraft(safe);
        onDirtyChange?.(false);
        setFeedback('Режим не подтверждён сервером. Выберите его повторно.');
      }
    } finally {
      if (pendingBinding.current === binding) pendingBinding.current = null;
      if (current()) setPending(false);
    }
  };

  const inherited = draft === ACCOUNT_MODE &&
    normalizedSessionMode(accountMode) && accountMode !== ACCOUNT_MODE ? accountMode : null;
  const displayedMode = inherited || draft;
  const displayedCaption = inherited ? MODE_CAPTIONS[inherited] + ' · по умолчанию' :
    MODE_CAPTIONS[draft] || 'Режим AI';

  return (
    <div className="reflect-mode-control" ref={rootRef}>
      <button type="button" className="reflect-mode-trigger"
        aria-label="Режим AI этого сеанса" aria-haspopup="listbox"
        aria-expanded={open}
        title={'Режим AI: ' + displayedCaption}
        disabled={disabled || pending || safe === null}
        onClick={() => setOpen(previous => !previous)}>
        <ReflectContentIcon kind={displayedMode} size={19}/>
        <span>{displayedCaption}</span>
        <ChevronDown size={15} aria-hidden="true"/>
      </button>
      {open && (
        <div className="reflect-mode-options" role="listbox"
          aria-label="Выбор режима AI">
          <p className="reflect-mode-options-caption">Стиль следующих ответов в этом сеансе</p>
          {MODE_OPTIONS.filter(([mode]) => mode !== AUTO_MODE || autoAvailable).map(([mode, title]) => (
            <button type="button" role="option" key={mode}
              aria-selected={mode === draft}
              className="reflect-mode-option"
              disabled={pending}
              onClick={() => choose(mode)}>
              <ReflectContentIcon kind={mode} size={18}/>
              <span>{title}</span>
              {mode === draft && <Check size={16} aria-hidden="true"/>}
            </button>
          ))}
          <p className="reflect-mode-options-footnote">
            Настройка аккаунта задаёт режим по умолчанию. Выбор режима не меняет разрешения на контекст.
          </p>
        </div>
      )}
      {pending && <span className="reflect-mode-pending" role="status">
        Сохраняю режим…
      </span>}
      {feedback && <span className="reflect-mode-feedback"
        role={feedback.startsWith('Режим не') ? 'alert' : 'status'}>
        {feedback}
      </span>}
    </div>
  );
}
