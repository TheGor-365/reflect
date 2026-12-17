import {
  collection, doc, getDocFromServer, getDocsFromServer, Timestamp, GeoPoint, Bytes, DocumentReference
} from 'firebase/firestore';
import { auth, db, appId } from '../firebase/config';
import {
  memoryErasureRef, memorySourceCleanupRef, requireMemoryErasureClear,
  assertMemoryErasureClear, assertMemoryServerSnapshot, readMemoryQuery
} from '../features/Memory/memoryErasureReadFence';

// User-initiated local copy: NOT an encrypted backup or a validated restore.
// Version 1 covered only four collections. Keep the exact legacy set for
// inspecting older local JSON without silently treating it as a complete R10 export.
export const LEGACY_OWNER_EXPORT_COLLECTIONS = Object.freeze([
  'sessions', 'goals', 'moods', 'diaryNotes'
]);
export const OWNER_EXPORT_COLLECTIONS = Object.freeze([
  ...LEGACY_OWNER_EXPORT_COLLECTIONS,
  'memoryTopics', 'memoryEvents', 'memoryProjections'
]);
export const OWNER_EXPORT_MAX_BYTES = 25 * 1024 * 1024;
export const OWNER_EXPORT_SCHEMA_VERSION = 2;
// Distinct inspection-only format. Never masquerade as a full v2 or legacy v1 restore.
export const PRIMARY_COPY_FORMAT = 'reflect-owner-primary-copy';
export const PRIMARY_COPY_SCHEMA_VERSION = 3;

// Build-time candidate only. This public flag is not a security boundary:
// the coordinated Rules candidate must independently deny all derived reads.
export function ownerExportScope() {
  return import.meta.env.VITE_REFLECT_PROTOTYPE_PRIMARY_COPY === 'true'
    ? 'prototype-primary-copy' : 'full';
}
function prototypeScopeAllowed() {
  const config = db?.app?.options;
  return ownerExportScope() === 'prototype-primary-copy' &&
    import.meta.env.VITE_USE_FIREBASE_EMULATORS === 'false' &&
    import.meta.env.VITE_ENABLE_STAGING_APP_CHECK === 'true' &&
    import.meta.env.VITE_AI_STAGING_PROJECT_ID === 'reflect-ai-staging' &&
    config?.projectId === 'reflect-ai-staging' &&
    config?.appId === '1:599679789981:web:d4d8743dbff0fe40af1d74' &&
    appId === 'reflect-8fdc8';
}

const isPlainObject = value => {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/**
 * Convert nested Firestore types explicitly. Unsupported fields fail closed:
 * never silently drop any part of a private journal.
 */
export function serializeOwnerField(value, seen = new WeakSet()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Timestamp) {
    return { __reflectFirestoreType: 'timestamp',
      seconds: value.seconds, nanoseconds: value.nanoseconds };
  }
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) throw new Error('Недопустимая дата в данных.');
    return { __reflectFirestoreType: 'date', iso: value.toISOString() };
  }
  if (value instanceof GeoPoint) {
    return { __reflectFirestoreType: 'geopoint',
      latitude: value.latitude, longitude: value.longitude };
  }
  if (value instanceof Bytes) {
    return { __reflectFirestoreType: 'bytes', base64: value.toBase64() };
  }
  if (value instanceof DocumentReference) {
    return { __reflectFirestoreType: 'reference', path: value.path };
  }
  if (!value || typeof value !== 'object') {
    throw new Error('В данных обнаружено неподдерживаемое поле.');
  }
  if (seen.has(value)) throw new Error('Циклические данные невозможно экспортировать.');
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map(item => serializeOwnerField(item, seen));
    if (!isPlainObject(value)) throw new Error('Неподдерживаемый тип поля Firestore.');
    const encoded = Object.create(null);
    for (const [key, item] of Object.entries(value)) {
      encoded[key] = serializeOwnerField(item, seen);
    }
    return encoded;
  } finally {
    seen.delete(value);
  }
}

function ownerNow() {
  const user = auth.currentUser;
  if (!user?.uid || !/^[A-Za-z0-9_-]{1,128}$/.test(user.uid)) {
    throw new Error('Экспорт доступен только после входа в собственный аккаунт.');
  }
  return user;
}

function ensureOwner(uid) {
  if (auth.currentUser?.uid !== uid) {
    throw new Error('Аккаунт изменился во время экспорта. Никакой файл не создан.');
  }
}

/**
 * Client-accessible, direct owner-namespace export. NOT a comprehensive
 * account erasure/export: server-private consent, receipts, provider budgets,
 * nested subcollections and external processor copies require a separate
 * authenticated server-side privacy workflow.
 *
 * Fail closed if even one list fails; never label four old collections as
 * covering the new R10 memory documents. No provider calls or writes.
 */
export async function buildOwnerExport({ now = new Date(), scope = 'full', assertCurrent = () => {} } = {}) {
  if (!['full', 'primary-copy', 'prototype-primary-copy'].includes(scope) || typeof assertCurrent !== 'function') {
    throw new Error('Недопустимый режим экспорта.');
  }
  const prototype = scope === 'prototype-primary-copy';
  if ((prototype || ownerExportScope() === 'prototype-primary-copy') &&
      (!prototype || !prototypeScopeAllowed())) {
    throw new Error('Ограниченный режим экспорта не подтверждён. Файл не создан.');
  }
  const guardedSessions = import.meta.env.VITE_ENABLE_REFLECT_SESSION_DIRECTORY === 'true';
  // The migration candidate is restricted to the explicit prototype copy.
  // Never downgrade to a raw collection read on a transport failure.
  if (guardedSessions && !prototype) throw new Error('Защищённый режим экспорта не подтверждён.');
  const primaryOnly = scope !== 'full';
  assertCurrent();
  const current = ownerNow();
  const uid = current.uid;
  if (!Number.isFinite(now.getTime())) throw new Error('Неверная дата экспорта.');
  if (!db || !appId) throw new Error('Соединение с Firestore не настроено.');
  const root = 'artifacts/' + appId + '/users/' + uid;
  const erasureRef = memoryErasureRef(db, appId, uid);
  const sourceCleanupRef = memorySourceCleanupRef(db, appId, uid);
  // This format promises all three memory collections. A fenced or
  // unconfirmed memory scope must fail the entire archive, not silently
  // become a primary-only export.
  const requireExportMemoryClear = async () => {
    try {
      await requireMemoryErasureClear(erasureRef, sourceCleanupRef);
    } catch (error) {
      if (error?.message === 'memory-erasure-fenced') {
        throw new Error('Экспорт памяти недоступен: очистка не подтверждена. Файл не создан.');
      }
      throw error;
    }
    ensureOwner(uid);
  };
  // Explicit candidate only; no automatic downgrade of a rejected full export.
  // Primary collections may contain historical source links or copied text:
  // exclusion of derived COLLECTIONS is not proof of content sanitization.
  const requirePrimaryCopyScope = async () => {
    assertCurrent();
    assertMemoryErasureClear(await getDocFromServer(erasureRef));
    const marker = assertMemoryServerSnapshot(await getDocFromServer(sourceCleanupRef));
    const present = marker.exists();
    const state = present === true ? marker.data() : null;
    // Only the exact prototype build permits confirmed marker absence.
    // The original primary-copy mode still requires the existing fence.
    if (!(prototype && present === false) &&
        (!state || state.schemaVersion !== 1 || state.ownerId !== uid ||
        state.state !== 'source-cleanup-unverified')) {
      throw new Error('Ограниченная копия недоступна: состояние очистки не подтверждено.');
    }
    ensureOwner(uid);
    assertCurrent();
  };
  const requireScope = primaryOnly ? requirePrimaryCopyScope : requireExportMemoryClear;
  await requireScope();
  assertCurrent();
  const profileSnapshot = await getDocFromServer(doc(db, root, 'profiles', 'userProfile'));
  if (primaryOnly) assertMemoryServerSnapshot(profileSnapshot);
  ensureOwner(uid);
  assertCurrent();

  const collections = Object.create(null);
  let sessionIds = null;
  let readDirectory;
  const requireSameOwner = () => {
    assertCurrent();
    if (auth.currentUser !== current || auth.currentUser?.uid !== uid)
      throw new Error('Аккаунт изменился во время экспорта. Никакой файл не создан.');
  };
  for (const name of primaryOnly ? LEGACY_OWNER_EXPORT_COLLECTIONS : OWNER_EXPORT_COLLECTIONS) {
    assertCurrent();
    let snapshot;
    if (guardedSessions && name === 'sessions') {
      ({ readSessionDirectory: readDirectory } = await import('../api/sessionDirectoryService'));
      requireSameOwner();
      sessionIds = await readDirectory(uid, { assertCurrent: requireSameOwner });
      const docs = [];
      // Bounded parallelism; no direct collection list or cached data.
      for (let i = 0; i < sessionIds.length; i += 8) {
        requireSameOwner();
        const batch = await Promise.all(sessionIds.slice(i, i + 8).map(async id => {
          const row = assertMemoryServerSnapshot(await getDocFromServer(doc(db, root, name, id)));
          requireSameOwner();
          if (row.id !== id || row.exists() !== true) throw new Error('Каталог сеансов изменился. Файл не создан.');
          const fields = row.data();
          if (!fields || (fields.uid != null && fields.uid !== uid) ||
              (fields.ownerUid != null && fields.ownerUid !== uid))
            throw new Error('Недопустимый владелец сеанса. Файл не создан.');
          return row;
        }));
        docs.push(...batch);
      }
      snapshot = { docs, metadata: { fromCache: false, hasPendingWrites: false } };
    } else {
      const ref = collection(db, root, name);
      snapshot = LEGACY_OWNER_EXPORT_COLLECTIONS.includes(name)
        ? await getDocsFromServer(ref)
        : await readMemoryQuery(ref);
    }
    if (primaryOnly) assertMemoryServerSnapshot(snapshot);
    ensureOwner(uid);
    assertCurrent();
    const ids = new Set();
    collections[name] = snapshot.docs.map(document => {
      if (typeof document.id !== 'string' ||
          !document.id || document.id === '.' || document.id === '..' ||
          document.id.includes('/') || document.id.length > 1500 ||
          ids.has(document.id)) {
        throw new Error('Экспорт остановлен из-за недопустимого ID документа.');
      }
      ids.add(document.id);
      return { id: document.id, fields: serializeOwnerField(document.data()) };
    });
  }

  const envelope = {
    format: primaryOnly ? PRIMARY_COPY_FORMAT : 'reflect-owner-data-export',
    schemaVersion: primaryOnly ? PRIMARY_COPY_SCHEMA_VERSION : OWNER_EXPORT_SCHEMA_VERSION,
    exportedAt: now.toISOString(),
    source: {
      appId,
      uid,
      isAnonymous: Boolean(current.isAnonymous)
    },
    profile: profileSnapshot.exists()
      ? { id: profileSnapshot.id, fields: serializeOwnerField(profileSnapshot.data()) }
      : null,
    collections
  };
  // A marker may have appeared after a successful earlier query. Never
  // deliver those accumulated derived rows after observing that fence.
  // This is a final server readback, not an atomic download/remote lock.
  if (guardedSessions) {
    // A second signed discovery detects observed membership changes across
    // export reads. This is not an atomic remote snapshot or a download lock.
    requireSameOwner();
    const finalIds = await readDirectory(uid, { assertCurrent: requireSameOwner });
    if (finalIds.length !== sessionIds.length || finalIds.some((id,i)=>id!==sessionIds[i]))
      throw new Error('Каталог сеансов изменился. Файл не создан.');
    requireSameOwner();
  }
  await requireScope();
  if (guardedSessions) requireSameOwner();
  assertCurrent();
  const json = JSON.stringify(envelope, null, 2);
  const sizeBytes = new TextEncoder().encode(json).byteLength;
  if (sizeBytes > OWNER_EXPORT_MAX_BYTES) {
    throw new Error('Экспорт превышает 25 МБ. Нужна постраничная защищённая выгрузка.');
  }
  return {
    json,
    count: Object.values(collections).reduce((sum, rows) => sum + rows.length, 0) +
      (envelope.profile ? 1 : 0),
    sizeBytes
  };
}

/** No upload, no localStorage writes: user explicitly selects the download. */
export function downloadOwnerExport(json, { documentObject = document, urlApi = URL } = {}) {
  if (typeof json !== 'string' || !json.startsWith('{\n')) {
    throw new Error('Нет проверенных данных для скачивания.');
  }
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const href = urlApi.createObjectURL(blob);
  const link = documentObject.createElement('a');
  link.href = href;
  link.download = 'reflect-my-data-' + new Date().toISOString().slice(0, 10) + '.json';
  link.style.display = 'none';
  documentObject.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => urlApi.revokeObjectURL(href), 1500);
  }
}
