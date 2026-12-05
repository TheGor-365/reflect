import React, { useEffect, useRef, useState } from 'react';
import { checkActionCode, getIdToken, reload } from 'firebase/auth';
import { auth } from '../../firebase/config';
import { completeEmailVerification, completePasswordReset } from '../../hooks/accountAccess';
import { safeAuthActionError } from '../../auth/actionIntent';

const OPERATIONS = Object.freeze({
  verifyEmail: {
    title: 'Подтверждение email',
    intro: 'Проверьте адрес для существующего аккаунта Reflect.',
    action: 'Подтвердить адрес',
    done: 'Email подтверждён.'
  },
  verifyAndChangeEmail: {
    title: 'Подтверждение нового email',
    intro: 'Завершите ранее запрошенную смену адреса. Это не создаёт новый аккаунт.',
    action: 'Подтвердить новый адрес',
    done: 'Новый email подтверждён. В Reflect проверьте обновлённый адрес перед выходом из аккаунта.'
  },
  recoverEmail: {
    title: 'Отмена смены email',
    intro: 'Отмените ранее выполненную смену адреса, только если вы запросили восстановление.',
    action: 'Вернуть прежний адрес',
    done: 'Восстановление адреса подтверждено. Проверьте настройки безопасности аккаунта.'
  },
  resetPassword: {
    title: 'Новый пароль',
    intro: 'Создайте новый пароль для существующего аккаунта. Данные дневника не изменяются.',
    action: 'Сохранить новый пароль',
    done: 'Пароль изменён. Войдите в существующий аккаунт через Reflect.'
  }
});

const returnToActiveAccount = () => window.location.replace('/');

/**
 * Verifying possession of an email is NOT equivalent to signing in.
 * The email action can be opened in Chrome while an account is in Firefox.
 * Redirect to the diary automatically ONLY when the currently authenticated
 * Firebase user already belongs to the verified email and keeps the same UID.
 */
async function reconcileVerifiedActiveAccount(email, check = () => {}) {
  try {
    check();
    await auth.authStateReady?.();
    check();
    const user = auth.currentUser;
    const uid = user?.uid;
    if (!uid || user.isAnonymous ||
        String(user.email || '').trim().toLowerCase() !== email) return false;
    check();
    await reload(user);
    check();
    if (auth.currentUser !== user || user.uid !== uid ||
        !user.emailVerified ||
        String(user.email || '').trim().toLowerCase() !== email) return false;
    // A protected backend sees refreshed verified claims on future requests.
    check();
    await getIdToken(user, true);
    check();
    return auth.currentUser === user && user.uid === uid ? user : false;
  } catch {
    // Network/provider error after successful verification must not be
    // mislabeled as a failed email action or start an anonymous session.
    return false;
  }
}

export default function AuthActionPage({
  intent, onReturnToActiveAccount = returnToActiveAccount, authAdmission
}) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [canReturnToActiveAccount, setCanReturnToActiveAccount] = useState(false);
  const busyRef = useRef(false);
  const automaticEmailAction = useRef(null);
  const mountedRef = useRef(true);
  const initial = useRef({admission:authAdmission, mode:intent?.mode, code:intent?.code, valid:intent?.valid, blocked:false});
  const binding = initial.current;
  const bound = binding.admission !== undefined || authAdmission !== undefined;
  if (bound && (binding.admission !== authAdmission || binding.mode !== intent?.mode ||
      binding.code !== intent?.code || binding.valid !== intent?.valid)) binding.blocked = true;
  const attempted = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const assertActionOpen = () => {
    if (binding.blocked) throw Error('account-admission-blocked');
    if (!bound) return;
    if (!mountedRef.current || typeof binding.admission?.run !== 'function' ||
        binding.admission.recheck?.() !== true) throw Error('account-admission-blocked');
  };
  const runAction = async operation => {
    if (!bound) return operation(assertActionOpen);
    assertActionOpen();
    return binding.admission.run(async assertOpen => {
      const check = () => { assertActionOpen(); assertOpen(); };
      check();
      const result = await operation(check);
      check();
      return result;
    });
  };
  // A link is an external capability, not proof that the current browser UID
  // owns it. Hold the global lock, never use an unrelated owner's scope.
  const operation = intent?.valid ? OPERATIONS[intent.mode] : null;
  const autoVerifyEmail = Boolean(operation && intent?.mode === 'verifyEmail');

  useEffect(() => {
    if (!autoVerifyEmail) return undefined;
    // Keep one in-flight operation across React StrictMode effect replays.
    // Firebase action codes are single-use and must never be retried on remount.
    if (!automaticEmailAction.current) {
      automaticEmailAction.current = runAction(async check => {
        // Validate the action's true destination before consuming the code;
        // never trust an arbitrary continueUrl, injected email or query field.
        check();
        const info = await checkActionCode(auth, intent.code);
        check();
        const email = String(info?.data?.email || '').trim().toLowerCase();
        if (!email) throw Object.assign(new Error('invalid action'), {
          code: 'auth/invalid-action-code'
        });
        if (bound) await completeEmailVerification(intent.code, {assertCurrent:check});
        else await completeEmailVerification(intent.code);
        check();
        return reconcileVerifiedActiveAccount(email, check);
      });
    }

    let mounted = true;
    setBusy(true);
    setError('');
    automaticEmailAction.current.then(principal => {
      if (!mounted) return;
      assertActionOpen();
      const canReturn = Boolean(principal && auth.currentUser === principal);
      setCanReturnToActiveAccount(canReturn);
      setDone(true);
      if (canReturn) onReturnToActiveAccount();
    }).catch(failure => {
      if (!mounted) return;
      setError(safeAuthActionError(failure));
    }).finally(() => {
      if (mounted) setBusy(false);
    });
    return () => { mounted = false; };
  }, [autoVerifyEmail, intent?.code, onReturnToActiveAccount, authAdmission]);
  const theme = typeof document !== 'undefined' &&
    document.documentElement.dataset.reflectTheme === 'light' ? 'light' : 'dark';

  async function submit(event) {
    event.preventDefault();
    if (busyRef.current || done || !operation || (bound && attempted.current)) return;
    const nextPassword = password;
    if (intent.mode === 'resetPassword' &&
        (nextPassword.length < 10 || nextPassword !== confirmation)) {
      setPassword(''); setConfirmation('');
      setError(nextPassword.length < 10
        ? 'Пароль должен содержать не менее 10 символов.'
        : 'Пароли не совпадают. Повторите ввод.');
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setError('');
    // Password inputs are cleared before any network request. Only the
    // transient local variable survives until Firebase settles the promise.
    setPassword(''); setConfirmation('');
    try {
      await runAction(async check => {
        check();
        if (bound) attempted.current = true; // no replay after ambiguous SDK dispatch
        if (intent.mode === 'resetPassword') {
          if (bound) await completePasswordReset(intent.code, nextPassword, {assertCurrent:check});
          else await completePasswordReset(intent.code, nextPassword);
        } else {
          if (bound) await completeEmailVerification(intent.code, {assertCurrent:check});
          else await completeEmailVerification(intent.code);
        }
        check();
      });
      assertActionOpen();
      if (mountedRef.current) setDone(true);
    } catch (failure) {
      if (mountedRef.current) setError(safeAuthActionError(failure));
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  }

  return (
    <div className="reflect-app" data-theme={theme}>
      <main className="reflect-auth-overlay">
        <section className="reflect-auth-card" aria-labelledby="reflect-action-title">
          <div className="reflect-auth-mark" aria-hidden="true"><span>R</span></div>
          <p className="reflect-auth-eyebrow">REFLECT · ДОСТУП К АККАУНТУ</p>
          <h1 id="reflect-action-title">
            {operation ? operation.title : 'Ссылка недействительна'}
          </h1>
          <p className="reflect-auth-intro">
            {operation ? operation.intro :
              'Не удалось проверить назначение ссылки. Откройте новое письмо из приложения.'}
          </p>
          {done ? (
            <p className="reflect-auth-notice" role="status">
              {autoVerifyEmail
                ? canReturnToActiveAccount
                  ? 'Email подтверждён. Открываем ваш дневник Reflect…'
                  : 'Email подтверждён. В этом браузере нет подходящей активной сессии. Войдите в существующий аккаунт Reflect с вашим паролем — новый профиль создавать не нужно.'
                : operation.done}
            </p>
          ) : autoVerifyEmail ? (
            error
              ? <p className="reflect-auth-error" role="alert">{error}</p>
              : <p className="reflect-auth-notice" role="status">
                  {busy ? 'Подтверждаем адрес электронной почты…' : 'Проверяем ссылку…'}
                </p>
          ) : operation ? (
            <form className="reflect-auth-form" onSubmit={submit}>
              {intent.mode === 'resetPassword' && (
                <>
                  <label htmlFor="reflect-action-password">Новый пароль
                    <span className="reflect-auth-field">
                      <input id="reflect-action-password" type="password"
                        autoComplete="new-password" minLength={10}
                        value={password} disabled={busy} required
                        onChange={event => setPassword(event.target.value)} />
                    </span>
                  </label>
                  <label htmlFor="reflect-action-confirm">Повторите пароль
                    <span className="reflect-auth-field">
                      <input id="reflect-action-confirm" type="password"
                        autoComplete="new-password" minLength={10}
                        value={confirmation} disabled={busy} required
                        onChange={event => setConfirmation(event.target.value)} />
                    </span>
                  </label>
                </>
              )}
              {error && <p className="reflect-auth-error" role="alert">{error}</p>}
              <button type="submit" className="reflect-auth-primary"
                disabled={busy || (bound && attempted.current)}>{busy ? 'Проверяем…' : operation.action}</button>
            </form>
          ) : null}
          <p className="reflect-auth-notice">
            Подтверждение адреса не создаёт новый UID и не открывает чужой дневник.
            Автоматический вход возможен только при уже действующей сессии того
            же аккаунта в этом браузере. В другом браузере потребуется вход.
          </p>
          <a href="/" className="reflect-auth-secondary">
            На главную Reflect
          </a>
        </section>
      </main>
    </div>
  );
}
