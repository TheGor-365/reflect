import {
  collection, doc, setDoc, updateDoc, arrayUnion, serverTimestamp, writeBatch, increment
} from 'firebase/firestore';
import { db, appId } from '../../firebase/config';
import { deriveSessionTitle } from './sessionTitle';
import { turnModeFields } from './sessionModeModel';

// The dialogue is saved before making a potentially billable AI request.
// This is an authenticated, owner-scoped user-data write; it does NOT grant
// permission for the model to read previous sessions or to create goals.
const idOk = x => typeof x === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(x);
const turnOk = value => value && typeof value === 'object' &&
  ['user', 'assistant'].includes(value.role) &&
  idOk(value.id) && typeof value.content === 'string' &&
  value.content.trim().length > 0 && value.content.length <= 2400;

const pathFor = userId => {
  if (!db || !idOk(userId) || !idOk(appId)) throw new Error('unsafe-session-owner');
  return collection(db, 'artifacts', appId, 'users', userId, 'sessions');
};

/** Returns only after Firestore confirms the initial user turn. */
export async function createDurableSession(userId, turn, configuredMode = turn?.interactionMode) {
  if (!turnOk(turn) || turn.role !== 'user') throw new Error('invalid-session-turn');
  const ref = doc(pathFor(userId));
  const title = deriveSessionTitle(turn.content);
  const fields = {
    title, titleSource: 'auto', chatHistory: [turn], recommendations: [], exercises: [],
    ...turnModeFields(configuredMode),
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  };
  if (import.meta.env.VITE_ENABLE_REFLECT_SESSION_DIRECTORY === 'true') {
    // The coordinated candidate Rules must require this exact paired write.
    // No transcript or session ID in the owner-only change signal.
    const revision = doc(db, 'artifacts', appId, 'users', userId, 'sessionDirectoryControl', 'revision');
    const batch = writeBatch(db);
    batch.set(ref, fields);
    batch.set(revision, { version: increment(1) });
    await batch.commit();
  } else {
    await setDoc(ref, fields);
  }
  return { id: ref.id, title };
}

/** Atomic append; never read, replace or truncate another browser's turns. */
export async function appendDurableTurn(userId, sessionId, turn) {
  if (!idOk(sessionId) || !turnOk(turn)) throw new Error('invalid-session-turn');
  const ref = doc(pathFor(userId), sessionId);
  await updateDoc(ref, {
    chatHistory: arrayUnion(turn),
    updatedAt: serverTimestamp()
  });
  return sessionId;
}
