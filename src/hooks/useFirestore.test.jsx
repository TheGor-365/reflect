import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { collection, query, onSnapshot } from 'firebase/firestore';
import { useFirestore } from './useFirestore';
import { OwnerDeletionBoundary } from '../security/OwnerDeletionContext';
import { createOwnerDeletionScope } from '../security/accountDeletionOwnerScope';

vi.mock('../firebase/config', () => ({ db: {}, appId: 'reflect-8fdc8' }));
vi.mock('firebase/firestore', () => ({
  collection: vi.fn(),
  query: vi.fn(),
  onSnapshot: vi.fn()
}));

const guarded = vi.hoisted(() => ({ subscribe: vi.fn() }));
vi.mock('./sessionDirectorySubscription', () => ({ subscribeSessionDirectory: guarded.subscribe }));
let handlers;
let unsubscribe;
function FirestoreHarness({ userId, collectionName = 'diaryNotes' }) {
  const { data, loading, error, directoryRefreshing } = useFirestore(collectionName, userId);
  return (
    <div>
      <span data-testid="records">{data.map((record) => record.title).join(',')}</span>
      <span data-testid="loading">{loading ? 'yes' : 'no'}</span>
      <span data-testid="refreshing">{directoryRefreshing ? 'yes' : 'no'}</span>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  collection.mockReturnValue({});
  query.mockReturnValue({});
  handlers = [];
  unsubscribe = vi.fn();
  onSnapshot.mockImplementation((_q, onNext, onError) => {
    handlers.push({ onNext, onError });
    return unsubscribe;
  });
});

test('changing user ID never displays records from previous account', () => {
  const view = render(<FirestoreHarness userId="first" />);
  act(() => {
    handlers[0].onNext({ docs: [{ id: 'n1', data: () => ({ title: 'old-test-record' }) }] });
  });
  expect(screen.getByTestId('records').textContent).toBe('old-test-record');
  view.rerender(<FirestoreHarness userId="second" />);
  expect(screen.getByTestId('records').textContent).toBe('');
  expect(screen.getByTestId('loading').textContent).toBe('yes');
  act(() => handlers[0].onNext({ docs: [{ id: 'n2', data: () => ({ title: 'stale-test-record' }) }] }));
  expect(screen.getByTestId('records').textContent).toBe('');
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});

test('Firestore read failure is surfaced, not presented as empty content', () => {
  render(<FirestoreHarness userId="first" />);
  act(() => handlers[0].onError({ code: 'permission-denied' }));
  expect(screen.getByRole('alert').textContent).toMatch(/Не удалось загрузить/);
  expect(screen.getByTestId('loading').textContent).toBe('no');
});

test('AD6.5b.2 scope detaches actual hook once and ignores stale snapshot/error callbacks', async () => {
  const scope = createOwnerDeletionScope('first');
  render(<OwnerDeletionBoundary scope={scope} ownerUid="first"><FirestoreHarness userId="first"/></OwnerDeletionBoundary>);
  act(() => handlers[0].onNext({ docs: [{ id: 'n1', data: () => ({ title: 'synthetic-record' }) }] }));
  expect(screen.getByTestId('records')).toHaveTextContent('synthetic-record');
  await act(async () => {
    const done = scope.sealAndDrain('first');
    expect(unsubscribe).toHaveBeenCalledOnce();
    handlers[0].onNext({ docs: [{ id: 'late', data: () => { throw Error('must not read'); } }] });
    handlers[0].onError({ code: 'permission-denied' });
    expect(await done).toEqual({ status: 'draft-drained-listeners-detached' });
  });
  expect(screen.queryByTestId('records')).toBeNull();
  expect(screen.getByRole('status')).toBeInTheDocument();
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(onSnapshot).toHaveBeenCalledOnce();
});
test('AD6.5b.2 sealed scope never creates a new subscription after remount', async () => {
  const scope = createOwnerDeletionScope('first');
  await scope.sealAndDrain('first');
  render(<OwnerDeletionBoundary scope={scope} ownerUid="first"><FirestoreHarness userId="first"/></OwnerDeletionBoundary>);
  expect(onSnapshot).not.toHaveBeenCalled();
  expect(screen.getByRole('status')).toBeInTheDocument();
});

test('guarded sessions use only protected subscription and detach at scope closure', async () => {
  vi.stubEnv('VITE_ENABLE_REFLECT_SESSION_DIRECTORY','true');
  const scope=createOwnerDeletionScope('first'),detach=vi.fn();
  guarded.subscribe.mockReturnValue(detach);
  try {
    render(<OwnerDeletionBoundary scope={scope} ownerUid="first"><FirestoreHarness userId="first" collectionName="sessions"/></OwnerDeletionBoundary>);
    await act(async()=>{await vi.dynamicImportSettled();});
    expect(guarded.subscribe).toHaveBeenCalledOnce();
    expect(onSnapshot).not.toHaveBeenCalled();
    const options=guarded.subscribe.mock.calls[0][1];
    act(()=>options.onState({data:[{title:'guarded'}],loading:false,error:null}));
    expect(screen.getByTestId('records')).toHaveTextContent('guarded');
    act(()=>options.onState({data:[],loading:true,error:null,directoryRefreshing:true}));
    expect(screen.getByTestId('records')).toBeEmptyDOMElement();
    expect(screen.getByTestId('refreshing')).toHaveTextContent('yes');
    await act(async()=>{await scope.sealAndDrain('first');});
    expect(detach).toHaveBeenCalledOnce();
    expect(options.signal.aborted).toBe(true);
    act(()=>options.onState({data:[{title:'late'}],loading:false,error:null}));
    expect(screen.queryByTestId('records')).toBeNull();
  } finally {vi.unstubAllEnvs();}
});
