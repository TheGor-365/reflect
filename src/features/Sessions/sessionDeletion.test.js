import { deleteOwnerSession } from './sessionDeletion';
import { doc, runTransaction } from 'firebase/firestore';

vi.mock('../../firebase/config', () => ({
  db: { kind: 'mocked-db' }, appId: 'reflect-8fdc8'
}));
vi.mock('firebase/firestore', () => ({
  doc: vi.fn(() => ({ path: 'synthetic-session-ref' })),
  runTransaction: vi.fn()
}));

let documentState;
let present;
let tx;
beforeEach(() => {
  vi.clearAllMocks();
  documentState = { title: 'Мой сеанс' };
  present = true;
  tx = {
    get: vi.fn(async () => ({ exists: () => present, data: () => documentState })),
    delete: vi.fn()
  };
  vi.mocked(runTransaction).mockImplementation(async (_db, perform) => perform(tx));
});

test('deletes exactly one existing, non-archived owner session transactionally', async () => {
  await expect(deleteOwnerSession('eric-uid', 'session-a')).resolves.toEqual({
    status: 'revoked',
    retentionStatus: 'not-scheduled',
    derivedDataStatus: 'not-scheduled',
    providerSettlement: 'unverified'
  });
  expect(doc).toHaveBeenCalledOnce();
  const [db, ...path] = vi.mocked(doc).mock.calls[0];
  expect(db).toEqual({ kind: 'mocked-db' });
  expect(path).toEqual(['artifacts', 'reflect-8fdc8', 'users',
    'eric-uid', 'sessions', 'session-a']);
  expect(runTransaction).toHaveBeenCalledOnce();
  expect(tx.get).toHaveBeenCalledExactlyOnceWith({ path: 'synthetic-session-ref' });
  expect(tx.delete).toHaveBeenCalledExactlyOnceWith({ path: 'synthetic-session-ref' });
});

test.each([
 ���q�^