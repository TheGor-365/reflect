import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
const state = vi.hoisted(() => ({
  user: { uid: 'alice', getIdToken: vi.fn() },
  auth: { app: { options: { projectId: 'reflect-ai-staging',
    appId: '1:599679789981:web:d4d8743dbff0fe40af1d74' } }, currentUser: null },
  token: vi.fn(), transaction: vi.fn()
}));
vi.mock('firebase/app-check', () => ({ getLimitedUseToken: state.token }));
vi.mock('firebase/firestore', () => ({ doc: vi.fn(), runTransaction: state.transaction }));
vi.mock('../firebase/config', () => ({
  auth: state.auth, appCheckClient: {}, stagingAppCheckEnabled: true,
  hostedAiEnabled: false, appId: 'reflect-8fdc8', db: {}
}));
const fetchMock = vi.fn();
beforeEach(() => {
  vi.resetModules(); vi.clearAllMocks();
  vi.stubEnv('VITE_ENABLE_REFLECT_SESSION_DELETION', 'true');
  vi.stubEnv('VITE_REFLECT_RAILWAY_AI_ORIGIN', 'https://reflect-ai-api-staging.up.railway.app');
  vi.stubEnv('VITE_USE_FIREBASE_EMULATORS', 'false');
  state.auth.currentUser = state.user;
  state.user.getIdToken.mockResolvedValue('synthetic-id');
  state.token.mockResolvedValue({ token: 'synthetic-app' });
  fetchMock.mockResolvedValue({ status: 200, json: async () => ({
    status: 'revoked', retentionStatus: 'pending',
    derivedDataStatus: 'fenced-unverified', providerSettlement: 'unverified'
  }) });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
describe('secure session deletion', () => {
  it('se¶»§q«^