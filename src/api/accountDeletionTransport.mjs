// AD6.4a isolated demo transport. No Firebase imports, live origin or UI wiring.
const UID = /^[A-Za-z0-9_-]{1,128}$/;
const PATH = '/v1/privacy/account-deletion';
const exact = (body, key, value) => body !== null && typeof body === 'object' &&
  Object.getPrototypeOf(body) === Object.prototype && Object.keys(body).length === 1 &&
  Object.hasOwn(body, key) && body[key] === value;
const tokenOk = value => typeof value === 'string' && value.length >= 24 &&
  value.length <= 8185 && !/\s/.test(value);
const result = (outcome, status, code) => Object.freeze({ outcome, status, ...(code ? { code } : {}) });
const refused = new Map([[400,['invalid-argument']],[401,['unauthenticated','reauthentication-required']],[403,['permission-denied']]]);
export function createDemoAccountDeletionTransport({
  enabled = false, origin, auth, recovery, getLimitedUseToken, fetchImpl, timeoutMs = 15000
} = {}) {
  if (enabled === false) return null;
  let url;
  try { url = new URL(origin); } catch { throw Error('unsafe-account-deletion-transport'); }
  if (enabled !== true || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' ||
    !url.port || url.origin !== origin || typeof fetchImpl !== 'function' ||
    typeof getLimitedUseToken !== 'function' || typeof recovery?.inspect !== 'function' ||
    typeof recovery?.begin !== 'function' || typeof recovery?.observeResponse !== 'function' ||
    !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 15000)
    throw Error('unsafe-account-deletion-transport');
  let busy = false;
  async function perform(operation, { ownerUid, confirmed } = {}) {
    const user = auth?.currentUser;
    const same = () => auth?.currentUser === user && user?.uid === ownerUid;
    if (typeof ownerUid !== 'string' || !UID.test(ownerUid) || !same() ||
        (operation !== 'status' && confirmed !== true))
      return result('not-sent','unconfirmed','identity-or-confirmation-required');
    if (busy) return result('not-sent','unconfirmed','busy');
    busy = true;
    const controller = new AbortController();
    let timer, dispatched = false, observed = false;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(Error('deadline')); }, timeoutMs);
    });
    const wait = p => Promise.race([Promise.resolve(p), deadline]);
    const available = () => same() && !controller.signal.aborted;
    try {
      const initial = recovery.inspect(ownerUid);
      if (operation === 'start' ? initial.status !== 'idle' :
          operation === 'retry' ? !initial.canExplicitRetry : !initial.canCheckStatus)
        return result('not-sent',initial.status,'recovery-state-blocked');
      const [idToken, attestation] = await wait(Promise.all([user.getIdToken(true),getLimitedUseToken()]));
      if (!available() || !tokenOk(idToken) || !tokenOk(attestation?.token))
        return result('not-sent','unconfirmed','identity-or-token-unavailable');
      if (operation === 'start') {
        const intent = recovery.begin({ownerUid,currentUid:user.uid,confirmed:true});
        if (!intent.mayDispatch) return result('not-sent',intent.status,'recovery-state-blocked');
      }
      const pending = recovery.inspect(ownerUid);
      if (!available() || pending.status !== 'unconfirmed' ||
          (operation === 'status' && !pending.canCheckStatus) ||
          (operation !== 'status' && !pending.canExplicitRetry))
        return result('not-sent',pending.status,'recovery-state-blocked');
      dispatched = true;
      const response = await wait(fetchImpl(origin + PATH + (operation === 'status' ? '/status' : ''), {
        method:'POST', mode:'cors', cache:'no-store', credentials:'omit', redirect:'error',
        signal:controller.signal,
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+idToken,'X-Firebase-AppCheck':attestation.token},
        body:operation === 'status' ? '{}' : '{"confirmed":true}'
      }));
      const body = await wait(response.json());
      // Correlate a response only while the original Auth object remains current.
      // If Auth disappears in flight, the persisted intent remains uncertain.
      if (!available()) return result('unknown','unconfirmed','identity-or-token-unavailable');
      const phase = recovery.observeResponse({ownerUid,operation:operation==='status'?'status':'intake',httpStatus:response.status,body});
      observed = true;
      // Local phase alone is not correlated evidence of this response.
      // A synchronous recovery subscriber may also invalidate the captured
      // principal while the accepted marker is written.
      if (!available()) return result('unknown','unconfirmed','identity-or-token-unavailable');
      if (phase === 'accepted') {
        const exactAccepted = response.status === (operation === 'status' ? 200 : 202) &&
          exact(body,'status','accepted');
        return exactAccepted ? result('accepted','accepted') : result('unknown','unconfirmed');
      }
      const code = (refused.get(response.status)||[]).find(x=>exact(body,'error',x));
      if (code) return result('rejected','unconfirmed',code);
      if (operation==='status' && response.status===200 && exact(body,'status','not-requested'))
        return result('observed-not-requested','unconfirmed');
      return result('unknown','unconfirmed');
    } catch {
      return result(dispatched?'unknown':'not-sent','unconfirmed',observed?'recovery-state-blocked':undefined);
    } finally { clearTimeout(timer); controller.abort(); busy = false; }
  }
  return Object.freeze({start:input=>perform('start',input),retry:input=>perform('retry',input),checkStatus:input=>perform('status',input)});
}
