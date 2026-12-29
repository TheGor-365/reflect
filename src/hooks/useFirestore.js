import { useEffect, useState } from 'react';
import { collection, query, onSnapshot } from 'firebase/firestore';
import { db, appId } from '../firebase/config';
import { useOwnerDeletionScope } from '../security/OwnerDeletionContext';

// Scope every snapshot to the active UID; never show cached records from another user.
export const useFirestore = (collectionName, userId) => {
  const scope = useOwnerDeletionScope();
  const [state, setState] = useState({
    userId: null,
    data: [],
    loading: false,
    error: null
  });

  useEffect(() => {
    if (!userId || (scope && !scope.isOpen(userId))) {
      setState({ userId: null, data: [], loading: false, error: null });
      return undefined;
    }

    let active = true;
    setState({ userId, data: [], loading: true, error: null });

    const path = `artifacts/${appId}/users/${userId}/${collectionName}`;
    if (collectionName === 'sessions' && import.meta.env.VITE_ENABLE_REFLECT_SESSION_DIRECTORY === 'true') {
      // Dynamic candidate import preserves the existing release path. Never
      // fall back to the raw collection on a protected-path failure.
      let detach;
      const controller = new AbortController();
      const current = () => active && (!scope || scope.isOpen(userId));
      const stop = (quarantined = false) => {
        if (!active) return;
        active = false;
        controller.abort();
        detach?.();
        if (quarantined) setState({ userId: null, data: [], loading: false, error: null });
      };
      import('./sessionDirectorySubscription').then(({subscribeSessionDirectory}) => {
        if (!current()) return;
        detach = subscribeSessionDirectory(userId, {
          signal: controller.signal,
          assertCurrent: () => { if (!current()) throw Error('owner-scope-closed'); },
          onState: next => { if (current()) setState({ userId, ...next }); }
        });
      }).catch(() => {
        if (current()) setState({ userId, data: [], loading: false,
          error: 'Не удалось загрузить данные. Проверьте соединение и права доступа.' });
      });
      if (scope) return scope.registerDetach(userId, stop);
      return () => stop();
    }
    const q = query(collection(db, path));

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        if (!active || (scope && !scope.isOpen(userId))) return;
        setState({
          userId,
          data: snapshot.docs.map((document) => ({ id: document.id, ...document.data() })),
          loading: false,
          error: null
        });
      },
      (error) => {
        if (!active || (scope && !scope.isOpen(userId))) return;
        console.error(`Firestore ${collectionName} read failed:`, error?.code || 'unknown');
        setState({
          userId,
          data: [],
          loading: false,
          error: 'Не удалось загрузить данные. Проверьте соединение и права доступа.'
        });
      }
    );

    const stop = (quarantined = false) => {
      if (!active) return;
      active = false;
      try { unsubscribe(); }
      finally {
        if (quarantined) setState({ userId: null, data: [], loading: false, error: null });
      }
    };
    if (scope) return scope.registerDetach(userId, stop);
    return () => stop();
  }, [collectionName, userId, scope]);

  if (scope && !scope.isOpen(userId)) {
    return { data: [], loading: false, error: null };
  }
  if (state.userId !== userId) {
    return { data: [], loading: Boolean(userId), error: null };
  }

  return { data: state.data, loading: state.loading, error: state.error,
    ...(state.directoryRefreshing === true ? { directoryRefreshing: true } : {}) };
};
