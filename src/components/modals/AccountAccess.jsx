import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useOwnerDeletionScope } from '../../security/OwnerDeletionContext';
import { ownerMutationOpen, runOwnerMutation } from '../../security/ownerMutationAdmission';
import OwnerDataExport from './OwnerDataExport';
import AccountDeletionPanel, { hasDeletionDemo } from './AccountDeletionPanel';
import { ArrowRight, KeyRound, LockKeyhole, Mail, ShieldCheck, UserRound, X } from 'lucide-react';
import {
  accountErrorMessage, registerCurrentAnonymous, signInExisting, signOutRegistered,
  requestPasswordReset, requestEmailVerification, refreshVerificationStatus,
  requestEmailChange, reauthenticateAndRequestEmailChange
} from '../../hooks/accountAccess';

/**
 * The guest account already exists in Firebase Auth. Creating an email account
 * LINKS it; sign-in only switches identities when guest storage is empty.
 * Neither the password nor auth error details enter Firestore or localStorage.
 */
export default function AccountAccess({
    user, hasLocalData = false, guestProfileOnly = false, welcome = false,
    signedOut = false, onGuest, onClose, onContinue, onAccountChanged, deletionDemo, runSignedOutAuth, onOpenDeletion
}) {
  const [mode, setMode] = useState(signedOut ? 'login' : 'register');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [passwordConfirmation, setPasswordConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [acceptGuestProfileSwitch, setAcceptGuestProfileSwitch] = useState(false);
  const [emailChangeNeedsReauth, setEmailChangeNeedsReauth] = useState(false);
  const busyRef = useRef(false);
  const linked = Boolean(user && !user.isAnonymous);
  const ownerScope = useOwnerDeletionScope();
  const binding = useMemo(() => ({user, ownerScope}), [user, ownerScope]);
  const active = useRef(binding);
  active.current = binding;
  useEffect(() => {
    active.current = binding;
    return () => { if (active.current === binding) active.current = null; };
  }, [binding]);
  const globalBound = signedOut && ownerScope === undefined && runSignedOutAuth !== undefined;
  const current = () => ownerScope === undefined
    ? (!globalBound || active.current === binding)
    : (active.current === binding && ownerMutationOpen(ownerScope, user?.uid));
  const assertCurrent = () => { if (!current()) throw Error('account-admission-blocked'); };
  // Track owner-initiated operations through SDK settlement, including
  // explicit identity transitions. A new identity is NOT admitted by the
  // old scope; the Auth listener and lifecycle composition own that handoff.
  // Signed-out guest creation and external action codes are separate paths.
  const runBound = (operation, ...args) => ownerScope === undefined
    ? globalBound
      ? runSignedOutAuth(assertGlobal => {
        assertCurrent(); assertGlobal();
        return operation(...args, {assertGlobal: () => { assertCurrent(); assertGlobal(); }});
      })
      : operation(...args)
    : runOwnerMutation(ownerScope, user?.uid, () => {
      assertCurrent();
      return operation(...args, {expectedOwner:user?.uid, assertCurrent});
    });

  // The dialog scrolls internally; do not leave a second browser page
  // scrollbar visible or allow the underlying diary to move.
  useEffect(() => {
    const root = document.documentElement;
    const body = document.body;
    const previousRootOverflow = root.style.overflow;
    const previousBodyOverflow = body.style.overflow;
    root.style.overflow = 'hidden';
    body.style.overflow = 'hidden';
    return () => {
      root.style.overflow = previousRootOverflow;
      body.style.overflow = previousBodyOverflow;
    };
  }, []);

  useEffect(() => {
    if (busy || mode === 'delete-account' || signedOut || (welcome && !linked)) return undefined;
    const close = welcome ? onContinue : onClose;
    if (!close) return undefined;
    const onKeyDown = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [busy, mode, signedOut, welcome, linked, onContinue, onClose]);

  const changeMode = nextMode => {
    if (busyRef.current) return;
    setMode(nextMode);
    if (nextMode === 'recover' && user?.email) setEmail(user.email);
    setPassword('');
    setPasswordConfirmation('');
    setError('');
    setNotice('');
    setAcceptGuestProfileSwitch(false);
    setEmailChangeNeedsReauth(false);
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (mode === 'login' && guestProfileOnly && !acceptGuestProfileSwitch) {
        throw new Error('Подтвердите, что гостевой профиль останется отдельно.');
      }
      if (mode === 'register' && password !== passwordConfirmation) {
        throw new Error('Пароли не совпадают. Повторите ввод.');
      }
      let delivery = 'unknown';
      const account = mode === 'register'
        ? await runBound((address, secret, options) => registerCurrentAnonymous(address, secret, {
          ...options, onVerificationDelivery: status => { delivery = status; }
        }), email, password)
        : await runBound((address, secret, options) => signInExisting(address, secret, {
          hasLocalData, ...options
        }), email, password);
      if (!current()) return;
      onAccountChanged?.(account);
      setPassword('');
      setPasswordConfirmation('');
      if (mode === 'register' && !account.emailVerified) {
        // Linking is permanent even when Firebase could not deliver mail.
        // Keep the dialog open so resend/recheck are visible after Auth updates.
        setNotice(delivery === 'sent'
          ? 'Аккаунт создан, но email ещё не подтверждён. Firebase принял запрос на отправку письма. Проверьте входящие и спам, завершите подтверждение по ссылке. При возвращении в Reflect статус обновится автоматически.'
          : 'Аккаунт создан, но email ещё не подтверждён. Автоматическая отправка письма не подтверждена. В аккаунте нажмите «Отправить подтверждение email», затем проверьте почту. Не регистрируйтесь повторно.');
        return;
      }
      onClose?.();
    } catch (failure) {
      if (current()) setError(accountErrorMessage(failure));
      setPassword('');
      setPasswordConfirmation('');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleResetRequest = async event => {
    event.preventDefault();
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await runBound(requestPasswordReset, email);
      if (!current()) return;
      // Never disclose existence of an email account to other visitors.
      setNotice('Если адрес зарегистрирован, инструкция для восстановления будет отправлена. Проверьте почту, включая спам.');
    } catch (failure) {
      if (!current()) return;
      // Explicit network/config/rate-limit failures may still be shown.
      const authCode = failure?.code;
      if (authCode === 'auth/user-not-found' || authCode === 'auth/invalid-email') {
        setNotice('Если адрес зарегистрирован, инструкция для восстановления будет отправлена. Проверьте почту, включая спам.');
      } else {
        setError(accountErrorMessage(failure));
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleEmailChange = async event => {
    event.preventDefault();
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (emailChangeNeedsReauth) {
        await runBound(reauthenticateAndRequestEmailChange, email, password);
      } else {
        await runBound(requestEmailChange, email);
      }
      if (!current()) return;
      setEmailChangeNeedsReauth(false);
      setNotice('Письмо отправлено на новый email. Подтвердите адрес по ссылке, затем вернитесь в приложение. До подтверждения текущая сессия, UID и записи остаются прежними.');
    } catch (failure) {
      if (!current()) return;
      if (failure?.code === 'auth/requires-recent-login') {
        // Firebase explicitly requests fresh credentials. Stay in this dialog,
        // without signing out, switching UID, or persisting the password.
        setEmailChangeNeedsReauth(true);
        setNotice('Firebase просит подтвердить личность для смены email. Введите пароль текущего аккаунта ниже — выходить из приложения не нужно.');
      } else if (emailChangeNeedsReauth &&
        ['auth/invalid-credential', 'auth/wrong-password', 'auth/user-mismatch']
          .includes(failure?.code)) {
        setError('Не удалось подтвердить текущий пароль. Вы остались в аккаунте; проверьте пароль и повторите попытку.');
      } else {
        setError(accountErrorMessage(failure));
      }
    } finally {
      setPassword('');
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleVerificationRequest = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await runBound(requestEmailVerification);
      if (!current()) return;
      setNotice('Firebase принял запрос на подтверждение. Проверьте почту и спам, завершите действие по ссылке. Когда вернётесь в Reflect, статус проверится автоматически.');
    } catch (failure) {
      if (current()) setError(accountErrorMessage(failure));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleVerificationRefresh = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const refreshed = await runBound(refreshVerificationStatus);
      if (!current()) return;
      onAccountChanged?.(refreshed);
      setNotice(refreshed.emailVerified
        ? 'Email подтверждён.'
        : 'Подтверждение пока не обнаружено. Откройте ссылку из письма и повторите проверку.');
    } catch (failure) {
      if (current()) setError(accountErrorMessage(failure));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleGuestContinuation = async () => {
    if (busyRef.current || !onGuest) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      await onGuest();
    } catch {
      setError('Не удалось открыть новый гостевой профиль. Повторите попытку.');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleSignOut = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      await runBound(signOutRegistered);
      if (current()) onClose?.();
    } catch (failure) {
      if (current()) setError(accountErrorMessage(failure));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  // Exclusive demo panel; normal account actions are hidden while it is open.
  if (mode === 'delete-account') return (
    <div className="reflect-auth-overlay">
      <AccountDeletionPanel user={user} demo={deletionDemo} onBack={() => changeMode('register')}/>
    </div>
  );

  return (
    <div className="reflect-auth-overlay">
      <section className="reflect-auth-card" role="dialog" aria-modal="true"
        aria-labelledby="reflect-auth-title" aria-describedby="reflect-auth-intro">
        {!signedOut && (!welcome || linked) && (
          <button type="button" className="reflect-auth-close" aria-label="Закрыть"
            disabled={busy} onClick={welcome ? onContinue : onClose}><X size={19} /></button>
        )}
        <div className="reflect-auth-mark" aria-hidden="true"><span>R</span></div>
        <p className="reflect-auth-eyebrow">REFLECT · ЛИЧНОЕ ПРОСТРАНСТВО</p>
        <h1 id="reflect-auth-title">
          {mode === 'change-email' ? 'Изменить email' : mode === 'recover' ? 'Восстановление доступа' : linked ? 'Ваш аккаунт' : signedOut ? 'С возвращением' : welcome ? 'Ваше пространство начинается здесь' : 'Защитите свой дневник'}
        </h1>
        <p id="reflect-auth-intro" className="reflect-auth-intro">
          {mode === 'change-email'
            ? 'Укажите адрес, к которому у вас есть доступ. Firebase сначала подтвердит новый email — UID и ваши записи останутся прежними.'
            : mode === 'recover'
            ? 'Запросите ссылку для смены пароля. Мы не будем переключать текущий аккаунт или изменять записи дневника.'
            : linked
            ? 'Вход привязан к email. История дневника остаётся связанной с вашим UID.'
            : signedOut
            ? 'Вы вышли из аккаунта. Войдите по email и паролю — ваши записи останутся в прежнем аккаунте.'
            : 'Сохраните доступ к своим записям на разных устройствах. Регистрация привяжет текущий гостевой UID, не создавая новую историю.'}
        </p>

        {mode === 'change-email' && linked ? (
          <form className="reflect-auth-form" onSubmit={handleEmailChange}>
            <label htmlFor="reflect-new-email">Новый email
              <span className="reflect-auth-field"><Mail size={19} aria-hidden="true" />
                <input id="reflect-new-email" type="email" autoComplete="email"
                  required maxLength={254} value={email} disabled={busy}
                  onChange={event => setEmail(event.target.value)}
                  placeholder="Ваш действующий email" />
              </span>
            </label>
            {emailChangeNeedsReauth && (
              <>
                <p className="reflect-auth-notice" role="status">
                  Для защиты аккаунта требуется текущий пароль. Это не повторный
                  вход: ваша сессия, UID и записи остаются на месте.
                </p>
                <label htmlFor="reflect-current-password">Пароль текущего аккаунта
                  <span className="reflect-auth-field">
                    <KeyRound size={19} aria-hidden="true" />
                    <input id="reflect-current-password" type="password"
                      autoComplete="current-password" required value={password}
                      disabled={busy}
                      onChange={event => setPassword(event.target.value)}
                      placeholder="Введите текущий пароль" />
                  </span>
                </label>
                <p className="reflect-auth-notice">
                  Забыли пароль, а старый email недоступен? Не выходите из
                  приложения: стандартное восстановление через него невозможно.
                  Для такого случая нужна отдельная защищённая процедура.
                </p>
              </>
            )}
            {error && <p className="reflect-auth-error" role="alert">{error}</p>}
            <button className="reflect-auth-primary" disabled={busy} type="submit">
              {busy ? 'Проверяем…' : emailChangeNeedsReauth
                ? 'Подтвердить личность и отправить письмо' : 'Подтвердить новый email'}
            </button>
            <button type="button" disabled={busy} className="reflect-auth-secondary"
              onClick={() => changeMode('register')}>Вернуться к аккаунту</button>
            <p className="reflect-auth-notice">
              Смена email проходит через подтверждение нового адреса. Пока вы
              не откроете ссылку из письма, текущий аккаунт не изменится.
              Пароль, UID и история дневника сохраняются.
            </p>
          </form>
        ) : mode === 'recover' ? (
          <form className="reflect-auth-form" onSubmit={handleResetRequest}>
            <label htmlFor="reflect-recovery-email">Email для восстановления
              <span className="reflect-auth-field"><Mail size={19} aria-hidden="true" />
                <input id="reflect-recovery-email" type="email" autoComplete="email"
                  required maxLength={254} value={email} disabled={busy}
                  onChange={event => setEmail(event.target.value)}
                  placeholder="name@example.com" />
              </span>
            </label>
            <button className="reflect-auth-primary" disabled={busy} type="submit">
              {busy ? 'Отправляем запрос…' : 'Запросить восстановление'}
            </button>
            <button type="button" disabled={busy} className="reflect-auth-secondary"
              onClick={() => changeMode(linked ? 'register' : 'login')}>
              {linked ? 'Вернуться к аккаунту' : 'Вернуться ко входу'}
            </button>
            <p className="reflect-auth-notice">
              В локальном Firebase Emulator настоящие письма не отправляются:
              тестовые ссылки появляются в терминале Auth Emulator.
              Для реального восстановления нужен доступ к подтверждённому email
              в постоянной Firebase-среде.
            </p>
          </form>
        ) : linked ? (
          <div className="reflect-auth-form">
            <div className="reflect-auth-identity">
              <ShieldCheck size={20} aria-hidden="true" />
              <div><strong>Аккаунт подключён</strong>
                <span>{user.email || 'Email не указан'}</span></div>
            </div>
            {welcome && (
              <button type="button" className="reflect-auth-primary" disabled={busy}
                onClick={onContinue}>Продолжить к профилю
                <ArrowRight size={19} aria-hidden="true" />
              </button>
            )}
            <p className="reflect-auth-identity-state" role="status">
              {user.emailVerified ? 'Email подтверждён' : 'Email ещё не подтверждён'}
            </p>
            {!user.emailVerified && (
              <p className="reflect-auth-notice">
                Аккаунт привязан к email, но владение адресом не проверено.
                Подтвердите почту по ссылке из письма — на стандартной странице
                Firebase также нажмите «Завершить проверку». После возвращения
                в Reflect статус обновится автоматически. Дневник пока доступен,
                защищённые функции требуют проверенного адреса.
              </p>
            )}
            {!user.emailVerified && (
              <div className="reflect-auth-action-row">
                <button type="button" className="reflect-auth-secondary" disabled={busy}
                  onClick={handleVerificationRequest}>Отправить подтверждение email</button>
                <button type="button" className="reflect-auth-secondary" disabled={busy}
                  onClick={handleVerificationRefresh}>Проверить подтверждение</button>
              </div>
            )}
            <button type="button" className="reflect-auth-secondary" disabled={busy}
              onClick={() => changeMode('change-email')}>Изменить email</button>
            <button type="button" className="reflect-auth-secondary" disabled={busy}
              onClick={() => changeMode('recover')}>Восстановить пароль</button>
            <button type="button" className="reflect-auth-secondary" disabled={busy}
              onClick={handleSignOut}>Выйти из аккаунта</button>
            <p className="reflect-auth-notice">При выходе ваши записи не удаляются. Для следующего входа понадобится пароль.</p>
          </div>
        ) : (
          <>
            {!signedOut && <div className="reflect-auth-tabs" role="group" aria-label="Способ доступа">
              <button type="button" aria-pressed={mode === 'register'}
                onClick={() => changeMode('register')}>Регистрация</button>
              <button type="button" aria-pressed={mode === 'login'}
                onClick={() => changeMode('login')}>Вход</button>
            </div>}
            <form className="reflect-auth-form" onSubmit={handleSubmit}>
              <label htmlFor="reflect-email">Email
                <span className="reflect-auth-field"><Mail size={19} aria-hidden="true" />
                  <input id="reflect-email" type="email" autoComplete="email"
                    value={email} onChange={e => setEmail(e.target.value)}
                    placeholder="name@example.com" required maxLength={254} disabled={busy} />
                </span>
              </label>
              <label htmlFor="reflect-password">Пароль
                <span className="reflect-auth-field"><KeyRound size={19} aria-hidden="true" />
                  <input id="reflect-password" type="password"
                    autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                    value={password} onChange={e => setPassword(e.target.value)}
                    placeholder={mode === 'register' ? 'Не менее 10 символов' : 'Ваш пароль'}
                    required minLength={mode === 'register' ? 10 : 1}
                    disabled={busy} />
                </span>
              </label>
              {mode === 'register' && (
                <label htmlFor="reflect-password-confirmation">Повторите пароль
                  <span className="reflect-auth-field"><KeyRound size={19} aria-hidden="true" />
                    <input id="reflect-password-confirmation" type="password"
                      autoComplete="new-password" value={passwordConfirmation}
                      onChange={e => setPasswordConfirmation(e.target.value)}
                      placeholder="Повторите пароль" required minLength={10}
                      disabled={busy} />
                  </span>
                </label>
              )}
              {mode === 'login' && hasLocalData && (
                <p className="reflect-auth-warning" role="status">
                  <LockKeyhole size={17} aria-hidden="true" />
                  В гостевом аккаунте есть записи дневника, цели или сеансы.
                  Сначала привяжите к нему email; вход в другой аккаунт
                  заблокирован для защиты данных.
                </p>
              )}
              {mode === 'login' && guestProfileOnly && !hasLocalData && (
                <label className="reflect-auth-warning">
                  <input type="checkbox" checked={acceptGuestProfileSwitch}
                    disabled={busy} onChange={e => setAcceptGuestProfileSwitch(e.target.checked)}/>
                  <span>Гостевой профиль останется в прежнем UID и не
                    перенесётся при входе. Я понимаю и хочу войти
                    в существующий аккаунт.</span>
                </label>
              )}
              {error && <p className="reflect-auth-error" role="alert">{error}</p>}
              <button type="submit" className="reflect-auth-primary"
                disabled={busy || (mode === 'login' &&
                  (hasLocalData || (guestProfileOnly && !acceptGuestProfileSwitch)))}>
                {busy ? 'Проверяем…' : mode === 'register' ? 'Создать аккаунт' : 'Войти'}
                {!busy && <ArrowRight size={19} aria-hidden="true" />}
              </button>
              {mode === 'login' && (
                <button type="button" className="reflect-auth-textbutton" disabled={busy}
                  onClick={() => changeMode('recover')}>Забыли пароль?</button>
              )}
              <p className="reflect-auth-notice">
                {mode === 'register'
                  ? 'Мы привяжем email к текущему UID. После регистрации подтвердите почту по ссылке из письма. Пароль обрабатывает Firebase Authentication — в дневнике он не хранится.'
                  : 'Вход восстановит записи указанного аккаунта, если они находятся в той же Firebase-среде.'}
              </p>
            </form>
          </>
        )}

        {error && mode === 'recover' && (
          <p className="reflect-auth-error" role="alert">{error}</p>
        )}
        {notice && <p className="reflect-auth-notice" role="status">{notice}</p>}
        {(signedOut || (welcome && !linked)) && mode !== 'recover' && (
          <button type="button" className="reflect-auth-guest" disabled={busy}
            onClick={signedOut ? handleGuestContinuation : onGuest}>
            <UserRound size={17} aria-hidden="true" />
            {signedOut ? 'Начать новый гостевой профиль' : 'Продолжить без регистрации'}
          </button>
        )}
        {!welcome && !signedOut && mode !== 'recover' && user?.uid && (
          <OwnerDataExport userId={user.uid} />
        )}
        {!welcome && !signedOut && user?.uid && mode !== 'recover' && mode !== 'change-email' &&
          hasDeletionDemo(deletionDemo) && <button type="button" className="reflect-auth-secondary"
            disabled={busy} onClick={() => {
              if (busyRef.current || !current()) return;
              if (typeof onOpenDeletion === 'function') onOpenDeletion();
              else changeMode('delete-account');
            }}>Удаление аккаунта (демо)</button>}
        <p className="reflect-auth-footer">Личный дневник · приватность прежде всего</p>
      </section>
    </div>
  );
}
