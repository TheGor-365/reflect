import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { collection, doc, setDoc, serverTimestamp, Timestamp } from 'firebase/firestore';
import { db, appId } from '../firebase/config';
import { useOwnerDeletionScope } from '../security/OwnerDeletionContext';
import { ownerMutationOpen, runOwnerMutation } from '../security/ownerMutationAdmission';

/**
 * Create-only UI workflow for a new journal/mood document.
 *
 * One Firestore document ID is allocated for an attempted save and retained
 * across retries, including ambiguous network failures. This avoids a second
 * addDoc() creating a duplicate after a delayed acknowledgement. A retry may
 * update that same document; it never creates a second ID for the same attempt.
 *
 * Content is held in React memory only. This hook does NOT persist a sensitive
 * journal draft in localStorage, IndexedDB, or an external service.
 */
export const useEntrySave = (collectionName, userId, onConfirmed) => {
  const onConfirmedRef = useRef(onConfirmed);
  onConfirmedRef.current = onConfirmed;
  const [status, setStatus] = useState('idle');
  const pendingRef = useRef(null);
  const busyRef = useRef(null);
  const scope = useOwnerDeletionScope();
  const binding = useMemo(() => ({userId, collectionName, scope}), [userId, collectionName, scope]);
  const activeRef = useRef(binding);
  activeRef.current = binding;

  useEffect(() => {
    // Never allow a new owner, collection or scope to inherit a pending write.
    activeRef.current = binding;
    pendingRef.current = null;
    busyRef.current = null;
    setStatus('idle');
    return () => { if (activeRef.current === binding) activeRef.current = null; };
  }, [binding]);

  const save = useCallback(async (payload, finalizeConfirmed) => {
    const current = () => activeRef.current === binding && ownerMutationOpen(scope, userId);
    if (busyRef.current === binding) return false;
    if (!db || !current()) {
      if (activeRef.current === binding && (!scope || scope.isOpen(userId))) setStatus('error');
      return false;
    }
    busyRef.current = binding;
    setStatus('saving');
    try {
      const confirmed = await runOwnerMutation(scope, userId, async () => {
        // The lock can have been queued during an owner/scope switch.
        if (!current()) throw Error('account-admission-blocked');
        if (pendingRef.current?.binding !== binding) {
          const entryRef = doc(collection(db, `artifacts/${appId}/users/${userId}/${collectionName}`));
          pendingRef.current = { binding, ref: entryRef };
        }
        const entryRef = pendingRef.current.ref;
        // Retain the exact ID across uncertain acknowledgements. Hold the
        // outer shared lock until the actual SDK promise settles.
        await setDoc(entryRef, { ...payload, createdAt: serverTimestamp() }, { merge: true });
        if (!current()) return false;
        pendingRef.current = null;
        try {
          onConfirmedRef.current?.({ ...payload, id: entryRef.id, createdAt: Timestamp.now() });
        } catch { /* UI projection errors cannot undo a confirmed Firestore write. */ }
        return true;
      });
      if (confirmed !== true || !current()) return false;
      // The shared admission lock is released before finalizing the form.
      // Local encrypted-draft discard may itself request a shared lock:
      // never nest it behind a waiting exclusive deletion lock. Keep the
      // submission busy until finalization, then publish "saved" together
      // with the cleared form. A post-commit UI error cannot make an already
      // confirmed write retryable or allocate a second document.
      try {
        await finalizeConfirmed?.(current);
      } catch { /* The Firestore write has already been confirmed. */ }
      if (!current()) return false;
      setStatus('saved');
      return true;
    } catch (error) {
      console.error(`Firestore ${collectionName} write failed:`, error?.code || 'unknown');
      if (current()) setStatus('error');
      return false;
    } finally {
      if (busyRef.current === binding) busyRef.current = null;
    }
  }, [binding, collectionName, userId, scope]);

  const clearFeedback = useCallback(() => {
    // Editing the retained text must not allocate a second document ID.
    setStatus(current => current === 'saved' ? 'idle' : current);
  }, []);

  const discardAttempt = useCallback(() => {
    if (busyRef.current) return;
    pendingRef.current = null;
    setStatus('idle');
  }, []);

  return { status, save, clearFeedback, discardAttempt };
};
