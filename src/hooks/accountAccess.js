import {
  EmailAuthProvider, linkWithCredential, signInWithEmailAndPassword, signOut,
  sendPasswordResetEmail, sendEmailVerification, reload, confirmPasswordReset,
  applyActionCode, verifyBeforeUpdateEmail, reauthenticateWithCredential
} from 'firebase/auth';
import { auth } from '../firebase/config';
import { applyAuthEmailLocale } from '../i18n/authEmailLocale';
import { clearExplicitlySignedOut, isExplicitlySignedOut, setExplicitlySignedOut } from './accountSession';

/**
 * Account upgrade preserves the active anonymous Firebase UID and its Firestore
 * ownership paths. Signing in to a different UID is never an implicit upgrade.
 * No password is stored in app state beyond the explicit form lifetime.
 */
export function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

export function validateCredentials(email, password, { creating = true } = {}) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizeEmail(email))) {
    throw new Error('Введите корректный email.');
  }
  if (typeof password !== 'string' || (creating ? password.length < 10 : password.length === 0)) {
    throw new Error(creating ? 'Пароль должен содержать не менее 10 символов.' : 'Введите пароль.');
  }
}

export function accountErrorMessage(error) {
  if (error instanceof Error && !error.message.startsWith('Firebase:') &&
      !String(error.code || '').startsWith('auth/')) {
    return error.message;
  }
  const code = error?.code;
  const known = {
    'auth/email-already-in-use': 'Этот email уже зарегистрирован. Войдите в существующий аккаунт. Текущие анонимные данные не переключались.',
    'auth/credential-already-in-use': 'Этот email уже привязан к другому аккаунту. Текущий UID сохранён.',
    'auth/invalid-credential': 'Не удалось войти. Проверьте email и пароль.',
    'auth/wrong-password': 'Не удалось войти. Проверьте email и пароль.',
    'auth/user-not-found': 'Аккаунт не найден. Проверьте email или зарегистрируйтесь.',
    'auth/too-many-requests': 'Слишком много попыток. Повторите позже.',
    'auth/network-request-failed': 'Нет соединения с сервисом авторизации. Проверьте сеть и повторите.',
    'auth/weak-password': 'Слишком простой пароль. Используйте более длинную уникальную комбинацию.',
    'auth/operation-not-allowed': 'Вход по email сейчас не включён в Firebase Authentication.',
    'auth/requires-recent-login': 'Для смены email подтвердите личность текущим паролем. Выходить из аккаунта не нужно.',
    'auth/user-mismatch': 'Пароль относится к другому аккаунту. Текущая сессия не изменена.'
  };
  return known[code] || 'Не удалось выполнить операцию с аккаунтом. Повторите попытку.';
}

// Only the explicitly admitted same-owner path supplies options. This
// check cannot cancel an already dispatched Firebase SDK operation or an
// external Auth mutation; no claim of provider-level exclusion.
function assertBoundAuth(current, {expectedOwner, assertCurrent} = {}) {
  if (expectedOwner === undefined && assertCurrent === undefined) return;
  if (typeof assertCurrent !== 'function' || !expectedOwner ||
      current?.uid !== expectedOwner || auth.currentUser !== current)
    throw Error('account-admission-blocked');
  assertCurrent();
}

export async function registerCurrentAnonymous(email, password, { onVerificationDelivery, expectedOwner, assertCurrent } = {}) {
  validateCredentials(email, password);
  const current = auth.currentUser;
  if (!current?.uid || !current.isAnonymous) {
    throw new Error('Регистрация доступна для текущего гостевого аккаунта. Уже зарегистрированный аккаунт менять не нужно.');
  }
  const options = {expectedOwner, assertCurrent};
  assertBoundAuth(current, options);
  const originalUid = current.uid;
  const credential = EmailAuthProvider.credential(normalizeEmail(email), password);
  assertBoundAuth(current, options);
  const result = await linkWithCredential(current, credential);
  assertBoundAuth(current, options);
  if (result.user.uid !== originalUid) {
    throw new Error('Не удалось подтвердить сохранение UID. Не продолжайте работу до проверки аккаунта.');
  }
  // Some auth backends can acknowledge linking without exposing the new
  // password provider yet; do not show a false "account created" state.
  if (result.user.isAnonymous || normalizeEmail(result.user.email) !== normalizeEmail(email)) {
    throw new Error('Привязка email не подтверждена. Не выходите из гостевого аккаунта; повторите проверку доступа.');
  }
  // A successful account link is permanent even if verification mail fails.
  // Do not surface a false registration failure or attempt a second link.
  // The existing account UI offers an explicit resend/recheck action.
  let delivery = 'already-verified';
  if (!result.user.emailVerified) {
    delivery = 'failed';
    assertBoundAuth(current, options);
    try {
      applyAuthEmailLocale(auth);
      assertBoundAuth(current, options);
      await sendEmailVerification(result.user);
      delivery = 'sent';
    } catch {
      // The permanent link succeeded. Do not claim the whole registration
      // failed or retry it; show an honest delivery status with a resend action.
    }
  }
  assertBoundAuth(current, options);
  onVerificationDelivery?.(delivery);
  return result.user;
}

export async function signInExisting(email, password, { hasLocalData = false, expectedOwner, assertCurrent, assertGlobal } = {}) {
  validateCredentials(email, password, { creating: false });
  if (hasLocalData) {
    throw new Error('В этом гостевом аккаунте уже есть записи. Сначала привяжите к нему email: вход в другой UID может сделать эти данные недоступными.');
  }
  const current = auth.currentUser;
  const options = {expectedOwner, assertCurrent};
  const bound = expectedOwner !== undefined || assertCurrent !== undefined;
  assertBoundAuth(current, options);
  if (assertGlobal !== undefined) {
    if (typeof assertGlobal !== 'function' || current || bound) throw Error('account-admission-blocked');
    assertGlobal();
  }
  const account = (await signInWithEmailAndPassword(auth, normalizeEmail(email), password)).user;
  if (assertGlobal !== undefined) assertGlobal();
  if (bound || assertGlobal !== undefined) {
    // Intentional UID transition: never use the OLD owner as proof of the
    // new identity. Auth listener owns sign-out marker and new workspace.
    // Keep the old admission held until the SDK promise settles.
    if (!account?.uid || auth.currentUser !== account) throw Error('account-admission-blocked');
  } else clearExplicitlySignedOut();
  return account;
}

export async function signOutRegistered(options) {
  const current = auth.currentUser;
  if (!current || current.isAnonymous) {
    throw new Error('Гостевой аккаунт нельзя отключать: его данные могут стать недоступны.');
  }
  // Mark the intent before Firebase emits its null Auth event, so the
  // listener renders a sign-in screen rather than creating a new guest.
  assertBoundAuth(current, options);
  const wasSignedOut = isExplicitlySignedOut();
  setExplicitlySignedOut();
  try {
    assertBoundAuth(current, options);
    await signOut(auth);
  } catch (error) {
    // Preserve intent when the actual principal changed or admission closed.
    // Never reopen the old workspace based on an ambiguous SDK failure.
    if (!wasSignedOut) {
      try { assertBoundAuth(current, options); clearExplicitlySignedOut(); }
      catch { /* keep the marker; recovery owns reconciliation */ }
    }
    throw error;
  }
}


/**
 * Recovery sends an Auth-provider email, never changes the active UID.
 * Keep the same generic UI response for registered/unregistered addresses;
 * the Auth service may apply its own enumeration protection/rate limits.
 */
export async function requestPasswordReset(email, options) {
  const normalized = normalizeEmail(email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    throw new Error('Введите корректный email.');
  }
  const current = auth.currentUser;
  const check = () => {
    assertBoundAuth(current, options);
    if (options?.assertGlobal !== undefined) {
      if (typeof options.assertGlobal !== 'function' || current || auth.currentUser !== current)
        throw Error('account-admission-blocked');
      options.assertGlobal();
    }
  };
  check();
  applyAuthEmailLocale(auth);
  check();
  await sendPasswordResetEmail(auth, normalized);
  check();
}

export async function requestEmailVerification(options) {
  const current = auth.currentUser;
  if (!current || current.isAnonymous || !current.email) {
    throw new Error('Сначала войдите в зарегистрированный аккаунт.');
  }
  assertBoundAuth(current, options);
  if (current.emailVerified) return;
  applyAuthEmailLocale(auth);
  assertBoundAuth(current, options);
  await sendEmailVerification(current);
  assertBoundAuth(current, options);
}

/**
 * Change a registered user's unreachable address WITHOUT switching UID or
 * touching Firestore data. Firebase first verifies the destination email;
 * until the action link is consumed the previous sign-in email remains.
 */
export async function requestEmailChange(nextEmail, options) {
  const current = auth.currentUser;
  if (!current?.uid || current.isAnonymous || !current.email) {
    throw new Error('Сначала войдите в зарегистрированный аккаунт.');
  }
  const normalized = normalizeEmail(nextEmail);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    throw new Error('Введите корректный новый email.');
  }
  if (normalized === normalizeEmail(current.email)) {
    throw new Error('Новый email должен отличаться от текущего.');
  }
  assertBoundAuth(current, options);
  const previousUid = current.uid;
  applyAuthEmailLocale(auth);
  assertBoundAuth(current, options);
  await verifyBeforeUpdateEmail(current, normalized);
  assertBoundAuth(current, options);
  if (auth.currentUser?.uid !== previousUid) {
    throw new Error('Изменился идентификатор аккаунта. Не продолжайте работу до проверки доступа.');
  }
  return true;
}

/**
 * Reauthenticate an ALREADY SIGNED-IN account in place, only after Firebase
 * explicitly returned auth/requires-recent-login. Never call signOut or
 * signInWithEmailAndPassword here: the user keeps the exact same UID and docs.
 * The UI passes a transient password and clears it after this Promise settles.
 */
export async function reauthenticateAndRequestEmailChange(nextEmail, currentPassword, options) {
  const current = auth.currentUser;
  if (!current?.uid || current.isAnonymous || !current.email) {
    throw new Error('Для смены email нужен текущий зарегистрированный аккаунт.');
  }
  if (typeof currentPassword !== 'string' || currentPassword.length === 0) {
    throw new Error('Введите текущий пароль аккаунта для подтверждения личности.');
  }
  assertBoundAuth(current, options);
  const originalUid = current.uid;
  const credential = EmailAuthProvider.credential(
    normalizeEmail(current.email), currentPassword
  );
  assertBoundAuth(current, options);
  await reauthenticateWithCredential(current, credential);
  assertBoundAuth(current, options);
  if (auth.currentUser?.uid !== originalUid) {
    throw new Error('Изменился идентификатор аккаунта. Смена email отменена.');
  }
  return requestEmailChange(nextEmail, options);
}

export async function refreshVerificationStatus(options) {
  const current = auth.currentUser;
  if (!current || current.isAnonymous || !current.email) {
    throw new Error('Сначала войдите в зарегистрированный аккаунт.');
  }
  assertBoundAuth(current, options);
  const originalUid = current.uid;
  await reload(current);
  assertBoundAuth(current, options);
  if (auth.currentUser?.uid !== originalUid) {
    throw new Error('Изменился идентификатор аккаунта. Доступ не подтверждён.');
  }
  return auth.currentUser;
}

/** Testable SDK boundary; codes must never be logged or persisted by Reflect. */
export async function completePasswordReset(code, nextPassword, {assertCurrent = () => {}} = {}) {
  if (typeof code !== 'string' || !code) throw new Error('Код восстановления отсутствует.');
  if (typeof nextPassword !== 'string' || nextPassword.length < 10) {
    throw new Error('Новый пароль должен содержать не менее 10 символов.');
  }
  assertCurrent();
  await confirmPasswordReset(auth, code, nextPassword);
  assertCurrent();
}


/** Used by a future verified action handler and synthetic emulator E2E. */
export async function completeEmailVerification(code, {assertCurrent = () => {}} = {}) {
  if (typeof code !== 'string' || !code) throw new Error('Код подтверждения отсутствует.');
  assertCurrent();
  await applyActionCode(auth, code);
  assertCurrent();
}
