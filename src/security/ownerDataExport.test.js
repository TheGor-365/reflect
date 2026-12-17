import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Timestamp, GeoPoint, Bytes } from 'firebase/firestore';
import {
  buildOwnerExport, serializeOwnerField, OWNER_EXPORT_COLLECTIONS, LEGACY_OWNER_EXPORT_COLLECTIONS,
  PRIMARY_COPY_FORMAT, PRIMARY_COPY_SCHEMA_VERSION, ownerExportScope
} from './ownerDataExport';

const testState = vi.hoisted(() => ({
  db: {},
  auth: { currentUser: { uid: 'ownerA', isAnonymous: false, email: 'not-exported@example.test', accessToken: 'PRIVATE_TOKEN' } }
}));
vi.mock('../firebase/config', () => ({
  auth: testState.auth, db: testState.db, appId: 'reflect-8fdc8'
}));
vi.mock('firebase/firestore', async importOriginal => {
  const sdk = await importOriginal();
  return {
    ...sdk,
    doc: vi.fn((_db, ...parts) => ({ path: parts.join('/') })),
    collection: vi.fn((_db, ...parts) => ({ path: parts.join('/') })),
    getDocFromServer: vi.fn(),
    getDocsFromServer: vi.fn(),
    setDoc: vi.fn()
  };
});
import { collection, doc, getDocFromServer, getDocsFromServer, setDoc } from 'firebase/firestore';
vi.mock('../api/sessionDirectoryService', () => ({readSessionDirectory:vi.fn()}));
import {readSessionDirectory} from '../api/sessionDirectoryService';

const date = new Date('2026-11-06T12:00:00.000Z');
const profile = { name: 'Synthetic Owner', createdAt: Timestamp.fromDate(date) };
const freshMetadata = { fromCache: false, hasPendingWrites: false };
const markerSnapshot = (exists = false, metadata = freshMetadata) => ({
  exists: () => exists, metadata
});
const markerPath = ref => ref.path.includes('/memoryControl/');
let markerRead;
const notes = [{
  id: 'diary-1',
  data: () => ({ title: 'Private synthetic entry',
    entries: [{ text: 'Synthetic line one', createdAt: Timestamp.fromDate(date) }] })
}];

beforeEach(() => {
  vi.clearAllMocks();
  testState.auth.currentUser = {
    uid: 'ownerA', isAnonymous: false, email: 'not-exported@example.test',
    accessToken: 'PRIVATE_TOKEN'
  };
  markerRead = () => markerSnapshot();
  getDocFromServer.mockImplementation(async ref => markerPath(ref)
    ? markerRead(ref)
    : { id: 'userProfile', exists: () => true, data: () => profile });
  getDocsFromServer.mockImplementation(async ref => ({
    metadata: freshMetadata,
    docs: ref.path.endsWith('/diaryNotes') ? notes :
      ref.path.endsWith('/moods') ?
        [{ id: 'mood-1', data: () => ({ mood: 'neutral', intensity: 3 }) }] : []
  }));
});

describe('owner-scoped Firestore JSON export', () => {
  it('reads every known collection and profile under the same authenticated UID', async () => {
    const result = await buildOwnerExport({ now: date });
    const output = JSON.parse(result.json);
    expect(output.schemaVersion).toBe(2);
    expect(output.format).toBe('reflect-owner-data-export');
    expect(output.source.uid).toBe('ownerA');
    expect(output.profile.id).toBe('userProfile');
    expect(output.collections.diaryNotes).toHaveLength(1);
    expect(output.collections.moods).toHaveLength(1);
    expect(output.collections.memoryTopics).toEqual([]);
    expect(output.collections.memoryEvents).toEqual([]);
    expect(output.collections.memoryProjections).toEqual([]);
    expect(Object.keys(output.collections)).toEqual(OWNER_EXPORT_COLLECTIONS);
    expect(output.collections.diaryNotes[0].fields.entries[0].createdAt)
      .toEqual({ __reflectFirestoreType: 'timestamp',
        seconds: Timestamp.fromDate(date).seconds, nanoseconds: 0 });
    expect(result.count).toBe(3);
    expect(doc).toHaveBeenCalledWith({}, 'artifacts/reflect-8fdc8/users/ownerA',
      'profiles', 'userProfile');
    for (const name of OWNER_EXPORT_COLLECTIONS) {
      expect(collection).toHaveBeenCalledWith({},
        'artifacts/reflect-8fdc8/users/ownerA', name);
    }
    expect(result.json).not.toContain('PRIVATE_TOKEN');
    expect(result.json).not.toContain('not-exported@example.test');
    expect(setDoc).not.toHaveBeenCalled();
  });

  it('fails closed if any collection is inaccessible rather than downloading a partial archive', async () => {
    getDocsFromServer.mockRejectedValueOnce({ code: 'permission-denied' });
    await expect(buildOwnerExport()).rejects.toEqual({ code: 'permission-denied' });
  });

  it('aborts if account changes during the reads', async () => {
    getDocsFromServer.mockImplementationOnce(async () => {
      testState.auth.currentUser = { uid: 'ownerB', isAnonymous: true };
      return { docs: [] };
    });
    await expect(buildOwnerExport()).rejects.toThrow('Аккаунт изменился');
  });

  it('rejects logged-out access and does not query Firestore', async () => {
    testState.auth.currentUser = null;
    await expect(buildOwnerExport()).rejects.toThrow('после входа');
    expect(getDocFromServer).not.toHaveBeenCalled();
  });

  it('permits a missing profile when the collection requests succeeded', async () => {
    getDocFromServer.mockImplementation(async ref => markerPath(ref)
      ? markerRead(ref) : { id: 'userProfile', exists: () => false });
    const output = JSON.parse((await buildOwnerExport()).json);
    expect(output.profile).toBeNull();
    expect(output.source.uid).toBe('ownerA');
  });

  it('encodes nested Firestore values with lossless type markers', () => {
    const original = {
      nested: [Timestamp.fromDate(date), new GeoPoint(40, 45),
        Bytes.fromUint8Array(new Uint8Array([1, 2, 3])), date, null]
    };
    expect(serializeOwnerField(original)).toEqual({
      nested: [
        { __reflectFirestoreType: 'timestamp',
          seconds: Timestamp.fromDate(date).seconds, nanoseconds: 0 },
        { __reflectFirestoreType: 'geopoint', latitude: 40, longitude: 45 },
        { __reflectFirestoreType: 'bytes', base64: 'AQID' },
        { __reflectFirestoreType: 'date', iso: date.toISOString() }, null
      ]
    });
  });

  it('refuses unsupported types and circular data instead of losing values', () => {
    const cycle = {}; cycle.self = cycle;
    expect(() => serializeOwnerField(cycle)).toThrow('Циклические');
    expect(() => serializeOwnerField({ missing: undefined })).toThrow('неподдерживаемое');
    expect(() => serializeOwnerField({ invalid: Infinity })).toThrow('неподдерживаемое');
  });

  it('rejects duplicate document ids rather than reporting a misleading complete export', async () => {
    getDocsFromServer.mockResolvedValue({ docs: [
      { id: 'dup', data: () => ({}) },
      { id: 'dup', data: () => ({}) }
    ] });
    await expect(buildOwnerExport()).rejects.toThrow('недопустимого ID');
  });
});


describe('R10 owner memory export coverage', () => {
  it('exports the three new memory collections from the authenticated namespace', async () => {
    const samples = {
      memoryTopics: [{ id: 'topic1', data: () => ({ ownerId: 'ownerA', lastSequence: 1 }) }],
      memoryEvents: [{ id: 'event1', data: () => ({
        eventId: 'event1', ownerId: 'ownerA', kind: 'owner.correction',
        createdAt: Timestamp.fromDate(date)
      }) }],
      memoryProjections: [{ id: 'topic1', data: () => ({
        topicId: 'topic1', clientComputed: true, providerUseAllowed: false
      }) }]
    };
    getDocsFromServer.mockImplementation(async ref => ({
      metadata: freshMetadata,
      docs: samples[ref.path.split('/').at(-1)] || []
    }));
    const result = await buildOwnerExport({ now: date });
    const parsed = JSON.parse(result.json);
    expect(parsed.schemaVersion).toBe(2);
    expect(Object.keys(parsed.collections)).toEqual(OWNER_EXPORT_COLLECTIONS);
    expect(parsed.collections.memoryTopics[0].fields.lastSequence).toBe(1);
    expect(parsed.collections.memoryEvents[0].fields.createdAt.__reflectFirestoreType)
      .toBe('timestamp');
    expect(parsed.collections.memoryProjections[0].fields.providerUseAllowed).toBe(false);
    expect(result.count).toBe(4); // three memory records plus profile
    expect(result.json).not.toContain('PRIVATE_TOKEN');
    expect(setDoc).not.toHaveBeenCalled();
    for (const key of ['memoryTopics', 'memoryEvents', 'memoryProjections']) {
      expect(collection).toHaveBeenCalledWith({},
        'artifacts/reflect-8fdc8/users/ownerA', key);
    }
  });

  it('denies the entire download if a memory collection cannot be read', async () => {
    getDocsFromServer.mockImplementation(async ref => {
      if (ref.path.endsWith('/memoryEvents')) throw { code: 'permission-denied' };
      return { docs: [], metadata: freshMetadata };
    });
    await expect(buildOwnerExport()).rejects.toEqual({ code: 'permission-denied' });
  });

  it('fails when the UID changes during memory collection reads', async () => {
    getDocsFromServer.mockImplementation(async ref => {
      if (ref.path.endsWith('/memoryEvents')) {
        testState.auth.currentUser = { uid: 'ownerB', isAnonymous: false };
      }
      return { docs: [], metadata: freshMetadata };
    });
    await expect(buildOwnerExport()).rejects.toThrow('Аккаунт изменился');
  });

  it('rejects an invalid Firestore document ID instead of silently exporting it', async () => {
    getDocsFromServer.mockResolvedValue({ docs: [{
      id: 'malformed/id', data: () => ({ value: 1 })
    }] });
    await expect(buildOwnerExport()).rejects.toThrow('недопустимого ID');
  });
});

describe('C1 S3 owner export derived-memory egress fence', () => {
  it.each(['erasure', 'sourceCleanup'])('rejects existing %s before any collection read', async name => {
    markerRead = ref => markerSnapshot(ref.path.endsWith('/' + name));
    await expect(buildOwnerExport()).rejects.toThrow('очистка не подтверждена');
    expect(getDocsFromServer).not.toHaveBeenCalled();
  });

  it.each([
    { fromCache: true, hasPendingWrites: false },
    { fromCache: false, hasPendingWrites: true }
  ])('does not authorize export from an unconfirmed absent marker %j', async metadata => {
    markerRead = ref => markerSnapshot(false,
      ref.path.endsWith('/sourceCleanup') ? metadata : freshMetadata);
    await expect(buildOwnerExport()).rejects.toThrow('очистка не подтверждена');
    expect(getDocsFromServer).not.toHaveBeenCalled();
  });

  it.each([
    { fromCache: true, hasPendingWrites: false },
    { fromCache: false, hasPendingWrites: true }
  ])('rejects unconfirmed memory collection snapshot %j', async metadata => {
    getDocsFromServer.mockImplementation(async ref => ({
      docs: [{ id: 'synthetic', data: () => ({ synthetic: true }) }],
      metadata: ref.path.endsWith('/memoryEvents') ? metadata : freshMetadata
    }));
    await expect(buildOwnerExport()).rejects.toThrow('memory-unconfirmed-server-snapshot');
  });

  it.each(['erasure', 'sourceCleanup'])('rejects %s created during the last memory query', async name => {
    getDocsFromServer.mockImplementation(async ref => {
      if (ref.path.endsWith('/memoryProjections')) {
        markerRead = marker => markerSnapshot(marker.path.endsWith('/' + name));
      }
      return { docs: [{ id: 'synthetic', data: () => ({ synthetic: true }) }],
        metadata: freshMetadata };
    });
    await expect(buildOwnerExport()).rejects.toThrow('очистка не подтверждена');
    expect(getDocsFromServer).toHaveBeenCalledTimes(OWNER_EXPORT_COLLECTIONS.length);
  });

  it('rechecks authenticated owner after final marker reads', async () => {
    let reads = 0;
    markerRead = () => {
      if (++reads === 4) testState.auth.currentUser = { uid: 'ownerB' };
      return markerSnapshot();
    };
    await expect(buildOwnerExport()).rejects.toThrow('Аккаунт изменился');
  });

  it('checks both marker paths at entry and exit without exporting them', async () => {
    const result = await buildOwnerExport();
    const markers = getDocFromServer.mock.calls.map(([ref]) => ref.path)
      .filter(path => path.includes('/memoryControl/'));
    const root = 'artifacts/reflect-8fdc8/users/ownerA/memoryControl/';
    expect(markers).toEqual([root+'erasure',root+'sourceCleanup',
      root+'erasure',root+'sourceCleanup']);
    expect(result.json).not.toContain('memoryControl');
    expect(setDoc).not.toHaveBeenCalled();
  });
});

describe('C1 S3 explicit primary-copy candidate', () => {
  const sourceFence = {schemaVersion: 1, ownerId: 'ownerA', state: 'source-cleanup-unverified'};
  const primary = () => buildOwnerExport({scope: 'primary-copy', now: date});
  beforeEach(() => {
    markerRead = ref => ref.path.endsWith('/sourceCleanup')
      ? {...markerSnapshot(true), data: () => sourceFence} : markerSnapshot();
    getDocFromServer.mockImplementation(async ref => markerPath(ref)
      ? markerRead(ref)
      : {id: 'userProfile', exists: () => true, data: () => profile, metadata: freshMetadata});
  });

  it('explicitly copies only primary collections under an exact fresh source fence, not a full or restorable archive', async () => {
    const result = await primary();
    const output = JSON.parse(result.json);
    expect(output.format).toBe(PRIMARY_COPY_FORMAT);
    expect(output.schemaVersion).toBe(PRIMARY_COPY_SCHEMA_VERSION);
    expect(Object.keys(output.collections)).toEqual(LEGACY_OWNER_EXPORT_COLLECTIONS);
    expect(output.collections.diaryNotes).toHaveLength(1);
    expect(output.source.uid).toBe('ownerA');
    expect(result.count).toBe(3);
    expect(getDocsFromServer.mock.calls.map(([ref]) => ref.path.split('/').at(-1)))
      .toEqual(LEGACY_OWNER_EXPORT_COLLECTIONS);
    expect(result.json).not.toContain('source-cleanup-unverified');
    expect(result.json).not.toContain('PRIVATE_TOKEN');
    expect(setDoc).not.toHaveBeenCalled();
    await expect(buildOwnerExport()).rejects.toThrow('очистка не подтверждена');
  });

  it.each(['absent', 'malformed', 'foreign', 'cached', 'pending', 'erasure'])(
    'refuses invalid or unconfirmed isolation scope: %s', async variant => {
      markerRead = ref => {
        if (ref.path.endsWith('/erasure')) return markerSnapshot(variant === 'erasure');
        const value = variant === 'foreign' ? {...sourceFence, ownerId: 'ownerB'}
          : variant === 'malformed' ? {} : sourceFence;
        return {...markerSnapshot(variant !== 'absent', {
          fromCache: variant === 'cached', hasPendingWrites: variant === 'pending'
        }), data: () => value};
      };
      await expect(primary()).rejects.toThrow();
      expect(getDocsFromServer).not.toHaveBeenCalled();
    });

  it.each(['profile', 'collection'])('rejects unconfirmed primary %s snapshots', async kind => {
    if (kind === 'profile') getDocFromServer.mockImplementation(async ref => markerPath(ref)
      ? markerRead(ref) : {id: 'userProfile', exists: () => false, metadata: {fromCache:true,hasPendingWrites:false}});
    else getDocsFromServer.mockResolvedValue({docs: [], metadata: {fromCache:false,hasPendingWrites:true}});
    await expect(primary()).rejects.toThrow('memory-unconfirmed-server-snapshot');
  });

  it('rejects whole-owner erasure appearing during the copy', async () => {
    getDocsFromServer.mockImplementation(async ref => {
      if (ref.path.endsWith('/diaryNotes')) markerRead = () => markerSnapshot(true);
      return {docs: [], metadata: freshMetadata};
    });
    await expect(primary()).rejects.toThrow('memory-erasure-fenced');
  });

  it('rejects owner or admission changes before delivery', async () => {
    getDocsFromServer.mockImplementationOnce(async () => {
      testState.auth.currentUser = {uid:'ownerB'};
      return {docs:[], metadata:freshMetadata};
    });
    await expect(primary()).rejects.toThrow('Аккаунт изменился');
    testState.auth.currentUser = {uid:'ownerA'};
    let open = true;
    getDocsFromServer.mockImplementationOnce(async () => {
      open = false;
      return {docs:[], metadata:freshMetadata};
    });
    await expect(buildOwnerExport({scope:'primary-copy', assertCurrent: () => {
      if (!open) throw Error('account-admission-blocked');
    }})).rejects.toThrow('account-admission-blocked');
  });

  it('rejects unsupported export mode rather than treating it as full or primary', async () => {
    await expect(buildOwnerExport({scope:'unknown'})).rejects.toThrow('Недопустимый режим');
    expect(getDocFromServer).not.toHaveBeenCalled();
  });
});

describe('C1 S3 prototype primary export admission', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_REFLECT_PROTOTYPE_PRIMARY_COPY', 'true');
    vi.stubEnv('VITE_USE_FIREBASE_EMULATORS', 'false');
    vi.stubEnv('VITE_ENABLE_STAGING_APP_CHECK', 'true');
    vi.stubEnv('VITE_AI_STAGING_PROJECT_ID', 'reflect-ai-staging');
    testState.db.app = {options:{projectId:'reflect-ai-staging',appId:'1:599679789981:web:d4d8743dbff0fe40af1d74'}};
    getDocFromServer.mockImplementation(async ref => markerPath(ref)
      ? markerRead(ref)
      : {id:'userProfile',exists:()=>true,data:()=>profile,metadata:freshMetadata});
  });
  afterEach(() => { vi.unstubAllEnvs(); delete testState.db.app; });
  const copy=()=>buildOwnerExport({scope:'prototype-primary-copy',now:date});
  it('explicit v3 copies primary collections with fresh absent marker, never queries derived collections', async () => {
    expect(ownerExportScope()).toBe('prototype-primary-copy');
    const out=JSON.parse((await copy()).json);
    expect(out.format).toBe(PRIMARY_COPY_FORMAT);
    expect(out.schemaVersion).toBe(3);
    expect(Object.keys(out.collections)).toEqual(LEGACY_OWNER_EXPORT_COLLECTIONS);
    expect(getDocsFromServer.mock.calls.map(([ref])=>ref.path.split('/').at(-1))).toEqual(LEGACY_OWNER_EXPORT_COLLECTIONS);
    expect(setDoc).not.toHaveBeenCalled();
    await expect(buildOwnerExport()).rejects.toThrow('Ограниченный режим');
    await expect(buildOwnerExport({scope:'primary-copy'})).rejects.toThrow('Ограниченный режим');
  });
  it.each(['off','foreign-project','foreign-app','emulator','no-attestation'])('rejects incorrect prototype scope: %s', async variant => {
    if(variant==='off')vi.stubEnv('VITE_REFLECT_PROTOTYPE_PRIMARY_COPY','false');
    if(variant==='foreign-project')testState.db.app.options.projectId='other';
    if(variant==='foreign-app')testState.db.app.options.appId='other';
    if(variant==='emulator')vi.stubEnv('VITE_USE_FIREBASE_EMULATORS','true');
    if(variant==='no-attestation')vi.stubEnv('VITE_ENABLE_STAGING_APP_CHECK','false');
    await expect(copy()).rejects.toThrow('Ограниченный режим');
    expect(getDocFromServer).not.toHaveBeenCalled();
  });
  it.each(['malformed','foreign','cache','pending','erasure'])('rejects uncertain marker: %s',async variant=>{
    markerRead=ref=>{
      if(ref.path.endsWith('/erasure'))return markerSnapshot(variant==='erasure');
      const state=variant==='foreign'?{schemaVersion:1,ownerId:'other',state:'source-cleanup-unverified'}:{};
      return {...markerSnapshot(['malformed','foreign'].includes(variant),{fromCache:variant==='cache',hasPendingWrites:variant==='pending'}),data:()=>state};
    };
    await expect(copy()).rejects.toThrow();
    expect(getDocsFromServer).not.toHaveBeenCalled();
  });
  it('accepts a valid existing source fence but rejects whole-owner erasure appearing during collection reads',async()=>{
    markerRead=ref=>ref.path.endsWith('/sourceCleanup')
      ? {...markerSnapshot(true),data:()=>({schemaVersion:1,ownerId:'ownerA',state:'source-cleanup-unverified'})}:markerSnapshot();
    await expect(copy()).resolves.toMatchObject({count:3});
    getDocsFromServer.mockImplementation(async ref=>{
      if(ref.path.endsWith('/diaryNotes'))markerRead=()=>markerSnapshot(true);
      return {docs:[],metadata:freshMetadata};
    });
    await expect(copy()).rejects.toThrow('memory-erasure-fenced');
  });
});

describe('C1 S3 guarded prototype session export candidate',()=>{
  beforeEach(()=>{
    vi.stubEnv('VITE_REFLECT_PROTOTYPE_PRIMARY_COPY','true');
    vi.stubEnv('VITE_ENABLE_REFLECT_SESSION_DIRECTORY','true');
    vi.stubEnv('VITE_USE_FIREBASE_EMULATORS','false');
    vi.stubEnv('VITE_ENABLE_STAGING_APP_CHECK','true');
    vi.stubEnv('VITE_AI_STAGING_PROJECT_ID','reflect-ai-staging');
    testState.db.app={options:{projectId:'reflect-ai-staging',appId:'1:599679789981:web:d4d8743dbff0fe40af1d74'}};
    readSessionDirectory.mockReset().mockResolvedValue(['s1','s2']);
    getDocFromServer.mockImplementation(async ref=>markerPath(ref)?markerRead(ref):
      ref.path.includes('/sessions/')?{id:ref.path.split('/').at(-1),exists:()=>true,
        metadata:freshMetadata,data:()=>({ownerUid:'ownerA',createdAt:Timestamp.fromDate(date)})}:
        {id:'userProfile',exists:()=>true,data:()=>profile,metadata:freshMetadata});
  });
  afterEach(()=>{vi.unstubAllEnvs();delete testState.db.app;});
  const copy=()=>buildOwnerExport({scope:'prototype-primary-copy',now:date});
  it('uses signed discovery twice and individual fresh snapshots, never raw sessions list',async()=>{
    const result=JSON.parse((await copy()).json);
    expect(result.collections.sessions.map(row=>row.id)).toEqual(['s1','s2']);
    expect(result.collections.sessions[0].fields.createdAt.__reflectFirestoreType).toBe('timestamp');
    expect(readSessionDirectory).toHaveBeenCalledTimes(2);
    expect(readSessionDirectory.mock.calls.every(([uid])=>uid==='ownerA')).toBe(true);
    expect(getDocsFromServer.mock.calls.map(([ref])=>ref.path.split('/').at(-1))).toEqual(['goals','moods','diaryNotes']);
    expect(setDoc).not.toHaveBeenCalled();
  });
  it('rejects an unavailable directory without a raw fallback',async()=>{
    readSessionDirectory.mockRejectedValueOnce(Error('session-directory-unavailable'));
    await expect(copy()).rejects.toThrow('session-directory-unavailable');
    expect(getDocsFromServer).not.toHaveBeenCalled();
  });
  it('rejects a revoked or changed directory before export delivery',async()=>{
    readSessionDirectory.mockResolvedValueOnce(['s1','s2']).mockResolvedValueOnce(['s2']);
    await expect(copy()).rejects.toThrow('Каталог сеансов изменился');
    expect(getDocsFromServer.mock.calls.every(([ref])=>!ref.path.endsWith('/sessions'))).toBe(true);
  });
  it.each(['missing','cache','pending','foreign','denied'])('rejects invalid individual snapshot: %s',async variant=>{
    const prior=getDocFromServer.getMockImplementation();
    getDocFromServer.mockImplementation(async ref=>{
      if(!ref.path.endsWith('/sessions/s1'))return prior(ref);
      if(variant==='denied')throw Error('permission-denied');
      return {id:'s1',exists:()=>variant!=='missing',metadata:{fromCache:variant==='cache',hasPendingWrites:variant==='pending'},
        data:()=>({ownerUid:variant==='foreign'?'other':'ownerA'})};
    });
    await expect(copy()).rejects.toThrow();
    expect(getDocsFromServer).not.toHaveBeenCalled();
  });
});
