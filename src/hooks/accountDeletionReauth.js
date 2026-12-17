import { EmailAuthProvider, reauthenticateWithCredential } from 'firebase/auth';

// AD6.4b: no sign-in, linking, sign-out, email change, or deletion here.
// Server remains the authority on auth_time (registered) / iat (guest).
const refused = () => new Error('account-deletion-reauthentication-required');
export async function reauthenticateDeletionOwner({ auth, owner, ownerUid, password, confirmed } = {}) {
  if (confirmed !== true || typeof ownerUid !== 'string' || !ownerUid ||
      !owner || owner.uid !== ownerUid || auth?.currentUser !== owner) throw refused();
  const anonymous = owner.isAnonymous;
  const email = owner.email;
  const same = () => auth.currentUser === owner && owner.uid === ownerUid &&
    owner.isAnonymous === anonymous && owner.email === email;
  if (anonymous === true) {
    // Guest freshness is checked by the server using iat after token refresh.
    // Never create a new guest, link credentials, or force registration.
    if (password !== '' || email || owner.phoneNumber ||
        !Array.isArray(owner.providerData) || owner.providerData.length !== 0) throw refused();
    return true;
  }
  const passwordProvider = () => Array.isArray(owner.providerData) &&
    owner.providerData.some(p => p?.providerId === 'password');
  if (anonymous !== false || typeof email !== 'string' || !email ||
      !passwordProvider() || typeof password !== 'string' || !password) throw refused();
  try {
    const credential = EmailAuthProvider.credential(email, password);
    if (!same()) throw refused();
    const result = await reauthenticateWithCredential(owner, credential);
    if (!same() || result?.user?.uid !== ownerUid || !passwordProvider()) throw refused();
    return true;
  } catch { throw refused(); }
}
