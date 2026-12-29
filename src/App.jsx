import React, { useState, useEffect, useMemo, useRef } from 'react';
import { doc, getDoc, setDoc, runTransaction, arrayUnion, Timestamp } from 'firebase/firestore';
import { db, appId, auth } from './firebase/config';
import { useAuth } from './hooks/useAuth';
import { useFirestore } from './hooks/useFirestore';
import { OwnerDeletionBoundary, useOwnerDeletionScope } from './security/OwnerDeletionContext';
import AccountDeletionAppHost from './security/AccountDeletionAppHost';
import { ownerMutationOpen, runOwnerMutation } from './security/ownerMutationAdmission';

import Sidebar from './components/layout/Sidebar';
import Header from './components/layout/Header';
import MobileDock from './components/layout/MobileDock';
import Diary from './features/Diary/Diary';
import Dashboard from './features/Dashboard/Dashboard';
import Mindspace from './features/Mindspace/Mindspace';
import AISettings from './features/AISettings/AISettings';
import { sessionMemoryReplyUiEnabled } from './api/sessionMemoryReplyService';
import { currentTabFromLocation, pushTabToHistory } from './navigation/tabRoute';
import Goals from './features/Goals/Goals';
import Sessions from './features/Sessions/Sessions';
import Recommendations from './features/Recommendations/Recommendations';
import { isArchivedRecord } from './features/Archive/archiveSelectors';
import { setOwnerDocumentArchived, setOwnerRecommendationArchived } from './features/Archive/archiveOperations';
import { newGoalId } from './features/Goals/goalOperations';
import { buildSessionLibrary } from './features/Sessions/sessionLibrary';
import SessionSchema from './features/SessionSchema/SessionSchema';
import Loader from './components/common/Loader';
import AppFailureView from './components/common/AppFailureView';
import ProfileModal from './components/modals/ProfileModal';
import AccountAccess from './components/modals/AccountAccess';
import ContentModal from './components/modals/ContentModal';
import ReflectionModal from './components/modals/ReflectionModal';
import ChecklistFeedbackModal from './components/modals/ChecklistFeedbackModal';
import { saveGoalCompletionFeedback } from './features/Goals/goalOperations';

// Keep the same Midnight Aurora error treatment for auth and Firestore faults.
function LoadErrorView({ message }) {
  return <AppFailureView code={503} message={message} />;
}

export default function App({ ownerDeletionScope, deletionRecovery, authAdmission, demoLifecycle, demoAuth } = {}) {
  if (demoLifecycle !== undefined || demoAuth !== undefined) {
    if (!demoLifecycle || !demoAuth || demoAuth !== auth || ownerDeletionScope !== undefined ||
        deletionRecovery !== undefined || authAdmission !== undefined) {
      return <LoadErrorView message="Демо-доступ недоступен."/>;
    }
    return <AccountDeletionAppHost lifecycle={demoLifecycle} auth={demoAuth} Workspace={AppWorkspace}/>;
  }
  return <LegacyApp ownerDeletionScope={ownerDeletionScope} deletionRecovery={deletionRecovery} authAdmission={authAdmission}/>;
}

function LegacyApp({ ownerDeletionScope, deletionRecovery, authAdmission }) {
  // Keep Auth alive outside the optional owner workspace. No production
  // caller passes this capability; AD6.6/6.7 own Auth and intake integration.
  const authState = useAuth({ deletionRecovery, ...(authAdmission === undefined ? {} : {authAdmission}) });
  if (authState.deletionRecoveryBlocked) return (
    <div role="status">Доступ приостановлен. Завершение удаления не подтверждено.</div>
  );
  if (ownerDeletionScope === undefined) return <AppWorkspace authState={authState}/>;
  return <OwnerDeletionBoundary scope={ownerDeletionScope} ownerUid={authState.user?.uid}>
    <AppWorkspace authState={authState}/>
  </OwnerDeletionBoundary>;
}

function AppWorkspace({ authState, deletionDemo, onOpenDeletion, deletionRequested = false }) {
  // --- Auth & Core Data ---
  const { user, isAuthReady, authError, signedOut, refreshUser, startGuestSession, runSignedOutAuth } = authState;
  const userId = user?.uid;
  const activeOwnerRef = useRef(userId);
  activeOwnerRef.current = userId;
  const ownerScope = useOwnerDeletionScope();
  const profileBinding = useMemo(() => ({userId, ownerScope}), [userId, ownerScope]);
  const activeProfileBinding = useRef(profileBinding);
  activeProfileBinding.current = profileBinding;
  const profileBusyRef = useRef(null);

  const { data: sessions, loading: sessionsLoading, error: sessionsError, directoryRefreshing } = useFirestore('sessions', userId);
  const { data: goals, loading: goalsLoading, error: goalsError } = useFirestore('goals', userId);
  const { data: moods, loading: moodsLoading, error: moodsError } = useFirestore('moods', userId);
  const { data: diaryNotes, loading: notesLoading, error: notesError } = useFirestore('diaryNotes', userId);

  // Profile load failures are distinct from a genuinely missing profile.
  // The UID is attached to state so previous users' profiles never flash.
  const [profileState, setProfileState] = useState({
    uid: null, status: 'idle', data: null, error: null
  });
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileSaveError, setProfileSaveError] = useState(null);
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [awaitingEmailStatusAcknowledgement, setAwaitingEmailStatusAcknowledgement] = useState(false);
  const [showAccountModal, setShowAccountModal] = useState(false);
  const [allowGuestProfile, setAllowGuestProfile] = useState(false);
  const profile = profileState.uid === userId ? profileState.data : null;
  useEffect(() => {
    activeProfileBinding.current = profileBinding;
    profileBusyRef.current = null;
    setProfileSaving(false);
    return () => {
      if (activeProfileBinding.current === profileBinding) activeProfileBinding.current = null;
    };
  }, [profileBinding]);

  useEffect(() => {
    // Never inherit account portal choices from the previous signed-in UID.
    setAllowGuestProfile(false);
    setShowAccountModal(false);
  }, [userId]);

  // --- UI State ---
  const [activeTab, setActiveTab] = useState(currentTabFromLocation);

  useEffect(() => {
    const restoreSection = () => {
      setActiveTab(currentTabFromLocation());
      setIsSidebarOpen(false);
    };
    window.addEventListener('popstate', restoreSection);
    return () => window.removeEventListener('popstate', restoreSection);
  }, []);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [theme, setTheme] = useState(() => {
    try { return window.localStorage.getItem('reflect-theme') === 'light' ? 'light' : 'dark'; }
    catch { return 'dark'; }
  });

  useEffect(() => {
    // Persist the theme and keep pre-React/loader/error screens in sync.
    document.documentElement.dataset.reflectTheme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute(
      'content', theme === 'light' ? '#f4f7fc' : '#0a1020'
    );
    try { window.localStorage.setItem('reflect-theme', theme); }
    catch { /* Browser storage is optional; never block journal access. */ }
  }, [theme]);

  useEffect(() => {
    if (!isSidebarOpen) return undefined;
    const onEscape = (event) => {
      if (event.key === 'Escape') setIsSidebarOpen(false);
    };
    window.addEventListener('keydown', onEscape);
    return () => window.removeEventListener('keydown', onEscape);
  }, [isSidebarOpen]);
  const [currentSessionId, setCurrentSessionId] = useState(null);
  // Private UI focus only. Never place session/goal IDs or message contents
  // in a shareable URL or a cross-account localStorage key.
  const [focusTurnId, setFocusTurnId] = useState(null);
  const [focusGoalId, setFocusGoalId] = useState(null);
  // Ephemeral, owner-scoped navigation intent only. Never add private IDs
  // to URL/localStorage, and never treat this state as authorization.
  const [returnGoalIntent, setReturnGoalIntent] = useState(null);
  const [focusDiaryNoteSource, setFocusDiaryNoteSource] = useState(null);
  useEffect(() => {
    setFocusTurnId(null);
    setFocusGoalId(null);
    setFocusDiaryNoteSource(null);
    setReturnGoalIntent(null);
  }, [userId]);
  const [sessionLibraryRequested, setSessionLibraryRequested] = useState(true);
  // Explicit library navigation wins over implicit latest-thread restoration.
  // Owner-scoped, ephemeral UI intent; never persisted or used as authorization.
  const [explicitLibraryOwner, setExplicitLibraryOwner] = useState(null);

  useEffect(() => {
    // A signed-in user must never inherit the previous owner's open thread.
    setCurrentSessionId(null);
    setSessionLibraryRequested(true);
    setExplicitLibraryOwner(null);
  }, [userId]);

  useEffect(() => {
    // Restore the newest genuinely saved thread after browser refresh.
    // Resolve only from the authenticated owner's Firestore subscription:
    // no private identifiers, transcripts or profile in URL/localStorage.
    if (!userId || explicitLibraryOwner === userId || currentSessionId !== null || activeTab !== 'sessions') return;
    const latest = buildSessionLibrary(sessions.filter(s => !isArchivedRecord(s)))[0];
    if (!latest) return;
    setCurrentSessionId(latest.id);
    setSessionLibraryRequested(false);
  }, [userId, explicitLibraryOwner, currentSessionId, activeTab, sessions]);

  // --- Modal State ---
  const [viewingContent, setViewingContent] = useState(null);
  const [reflectionGoal, setReflectionGoal] = useState(null);
  const [editingNote, setEditingNote] = useState(null);
  const [feedbackGoal, setFeedbackGoal] = useState(null);
  // A dialog opened by one UID must never survive an account switch.
  useEffect(() => {
    setFeedbackGoal(null);
    setReflectionGoal(null);
    setEditingNote(null);
    setViewingContent(null);
  }, [userId]);

  // --- Profile Fetching ---
  useEffect(() => {
    if (!isAuthReady || !userId) {
      setProfileState({ uid: null, status: 'idle', data: null, error: null });
      setShowProfileModal(false);
      return undefined;
    }

    let cancelled = false;
    setProfileState({ uid: userId, status: 'loading', data: null, error: null });
    setShowProfileModal(false);
    setProfileSaveError(null);

    const profileRef = doc(db, `artifacts/${appId}/users/${userId}/profiles`, 'userProfile');
    getDoc(profileRef)
      .then((snapshot) => {
        if (cancelled) return;
        if (snapshot.exists()) {
          setProfileState({ uid: userId, status: 'ready', data: snapshot.data(), error: null });
        } else {
          setProfileState({ uid: userId, status: 'missing', data: null, error: null });
          setShowProfileModal(true);
        }
      })
      .catch((error) => {
        if (cancelled) return;
        console.error('Profile read failed:', error?.code || 'unknown');
        setProfileState({
          uid: userId,
          status: 'error',
          data: null,
          error: 'Ошибка чтения профиля. Ваши данные не удалены. Проверьте соединение и повторите попытку.'
        });
        // NEVER ask a returning user to create a new profile after a read error.
        setShowProfileModal(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isAuthReady, userId]);

  // --- Handlers ---
  const handleSaveProfile = async (profileData) => {
    const current = () => activeProfileBinding.current === profileBinding &&
      ownerMutationOpen(ownerScope, userId);
    if (!db || !current() || profileBusyRef.current === profileBinding) return;
    profileBusyRef.current = profileBinding;
    setProfileSaving(true);
    setProfileSaveError(null);
    try {
      await runOwnerMutation(ownerScope, userId, async () => {
        if (!current()) throw Error('account-admission-blocked');
        const profileRef = doc(db, `artifacts/${appId}/users/${userId}/profiles`, 'userProfile');
        // Preserve any existing profile fields not handled by this modal.
        await setDoc(profileRef, profileData, { merge: true });
        if (!current()) return;
        setProfileState({
          uid: userId, status: 'ready',
          data: { ...(profile || {}), ...profileData }, error: null
        });
        setShowProfileModal(false);
      });
    } catch (error) {
      console.error('Profile save failed:', error?.code || 'unknown');
      if (current()) setProfileSaveError('Не удалось сохранить профиль. Проверьте соединение и повторите попытку.');
    } finally {
      if (profileBusyRef.current === profileBinding) {
        profileBusyRef.current = null;
        if (current()) setProfileSaving(false);
      }
    }
  };

  const currentWorkspace = () => activeProfileBinding.current === profileBinding &&
    ownerMutationOpen(ownerScope, userId);
  const assertWorkspace = () => {
    if (!currentWorkspace()) throw new Error('Контекст пользователя изменился. Запись не выполнена.');
  };
  // Archive/restore keeps the original operation and its return value.
  // Hold the outer admission through the complete transaction, including SDK
  // retries; an internal recheck never acquires another Web Lock.
  const archiveOwnerRecord = async (kind, recordId, archived) => {
    const result = await runOwnerMutation(ownerScope, userId, () => {
      assertWorkspace();
      return setOwnerDocumentArchived({userId, kind, recordId, archived, assertCurrent: assertWorkspace});
    });
    assertWorkspace();
    return result;
  };
  const archiveOwnerRecommendation = async (item, archived) => {
    const result = await runOwnerMutation(ownerScope, userId, () => {
      assertWorkspace();
      return setOwnerRecommendationArchived({
        userId, sessionId: item.sessionId, assistantMessageId: item.assistantMessageId,
        candidateIndex: item.index, archived, assertCurrent: assertWorkspace
      });
    });
    assertWorkspace();
    return result;
  };
  const handleSaveReflection = async (text) => {
    const targetEntry = reflectionGoal || editingNote;
    if (!targetEntry || !text.trim() || !db || !userId ||
        targetEntry.editOwnerUid !== userId || targetEntry.editBinding !== profileBinding) {
      throw new Error('Контекст пользователя изменился. Запись не выполнена.');
    }

    const isGoal = !!reflectionGoal;
    const collectionName = isGoal ? 'goals' : 'diaryNotes';
    const fieldToUpdate = isGoal ? 'reflections' : 'entries';
    
    const entryId = targetEntry.id || targetEntry.data?.id;
    if (!entryId) {
      throw new Error('Исходная запись не найдена.');
    }

    const owner = userId;
    await runOwnerMutation(ownerScope, owner, async () => {
      assertWorkspace();
      const entryRef = doc(db, `artifacts/${appId}/users/${owner}/${collectionName}`, entryId);
      const newSubEntry = { text, createdAt: Timestamp.now() };
      // A reflection does not complete a goal. Preserve the existing array update.
      const updatePayload = { [fieldToUpdate]: arrayUnion(newSubEntry) };
      await runTransaction(db, async tx => {
        assertWorkspace();
        const snapshot = await tx.get(entryRef);
        assertWorkspace();
        if (!snapshot.exists()) throw new Error('Исходная запись больше не существует.');
        if (isArchivedRecord(snapshot.data())) {
          throw new Error('Запись в архиве. Восстановите её перед дополнением.');
        }
        tx.update(entryRef, updatePayload);
      });
    });
    assertWorkspace();
    setReflectionGoal(current => current === targetEntry ? null : current);
    setEditingNote(current => current === targetEntry ? null : current);
  };
  
  const handleSaveFeedback = async feedback => {
    // UID-scoped on both sides: transaction reads live owner goal and checks
    // the last visible feedback before writing. Never save a stale modal.
    if (!userId || !feedbackGoal || feedbackGoal.feedbackOwnerUid !== userId || feedbackGoal.feedbackBinding !== profileBinding) {
      throw new Error('Контекст пользователя изменился. Итог не сохранён.');
    }
    const source = feedbackGoal.checklistFeedback;
    const expected = source && typeof source === 'object' ? {
      rating: Number.isInteger(source.rating) ? source.rating : 0,
      comment: typeof source.comment === 'string' ? source.comment : ''
    } : null;
    const target = feedbackGoal;
    await runOwnerMutation(ownerScope, userId, () => {
      assertWorkspace();
      return saveGoalCompletionFeedback(userId, target.id, feedback, expected, assertWorkspace);
    });
    assertWorkspace();
    setFeedbackGoal(current => current === target ? null : current);
  };

  const handleAppendToEntry = (entry) => {
    if (entry.type === 'goal') {
      setEditingNote(null);
      setReflectionGoal({ ...entry, editOwnerUid: userId, editBinding: profileBinding });
    } else if (entry.type === 'note') {
      setReflectionGoal(null);
      setEditingNote({ ...entry, editOwnerUid: userId, editBinding: profileBinding });
    }
  };

  const handleRenameSession = async (sessionId, title) => {
    const cleaned = typeof title === 'string' ? title.trim() : '';
    if (!db || !userId || !sessions.some(item => item.id === sessionId && !isArchivedRecord(item)) ||
        !/^[a-zA-Z0-9_-]{1,128}$/.test(sessionId) ||
        !cleaned || cleaned.length > 100 ||
        /[\u0000-\u001f\u007f]/.test(cleaned)) {
      throw new Error('invalid-session-title');
    }
    // Only the title field is updated; no transcript, event history or
    // user-authored journal content is modified.
    const owner = userId;
    await runOwnerMutation(ownerScope, owner, async () => {
      assertWorkspace();
      const ref = doc(db, `artifacts/${appId}/users/${owner}/sessions`, sessionId);
      await runTransaction(db, async tx => {
        assertWorkspace();
        const snapshot = await tx.get(ref);
        assertWorkspace();
        if (!snapshot.exists()) throw new Error('Сеанс больше не существует.');
        if (isArchivedRecord(snapshot.data())) {
          throw new Error('Сеанс в архиве. Восстановите его перед переименованием.');
        }
        tx.update(ref, { title: cleaned, titleSource: 'user' });
      });
    });
    assertWorkspace();
  };

  const navigateToTab = (tab) => {
    if (!pushTabToHistory(tab)) return;
    setActiveTab(tab);
    setIsSidebarOpen(false);
  };
  const changeTab = (tab) => {
    setReturnGoalIntent(null);
    if (tab === 'sessions') {
      setExplicitLibraryOwner(null);
      setSessionLibraryRequested(!currentSessionId);
    }
    if (tab === 'diary') setFocusDiaryNoteSource(null);
    navigateToTab(tab);
  };
  const openSessionLibrary = () => {
    setExplicitLibraryOwner(userId);
    setReturnGoalIntent(null);
    setFocusTurnId(null);
    setSessionLibraryRequested(true);
    navigateToTab('sessions');
  };
  const selectSession = (id, turnId = null) => {
    setExplicitLibraryOwner(null);
    setReturnGoalIntent(null);
    setFocusTurnId(turnId);
    setSessionLibraryRequested(false);
    setCurrentSessionId(id);
    navigateToTab('sessions');
  };
  const handleNewSession = () => {
    setExplicitLibraryOwner(null);
    setReturnGoalIntent(null);
    setFocusTurnId(null);
    setSessionLibraryRequested(false);
    setCurrentSessionId('new');
    navigateToTab('sessions');
  };
  const openGoalReturn = goalId => {
    const goal = goals.find(record => record.id === goalId);
    const session = goal && sessions.find(record => record.id === goal.sessionId);
    const decision = session?.recommendationDecisions?.[goal?.sourceRecommendationKey];
    if (!userId || !goal || !session || isArchivedRecord(goal) ||
        isArchivedRecord(session) ||
        goal.sourceType !== 'user-accepted-ai-recommendation' ||
        decision?.status !== 'accepted' || decision.goalRemovedAt ||
        decision.goalId !== goal.id ||
        decision.assistantMessageId !== goal.sourceAssistantMessageId) return;
    setFocusTurnId(null);
    setSessionLibraryRequested(false);
    setCurrentSessionId(session.id);
    setReturnGoalIntent(previous => ({
      userId, sessionId: session.id, goalId: goal.id,
      requestId: (previous?.requestId || 0) + 1
    }));
    navigateToTab('sessions');
  };

  const openJourneySource = (ref) => {
    const session = ref && sessions.find(record => record.id === ref.sessionId);
    if (!session) return;
    if (ref.kind === 'return') {
      const matches = Array.isArray(session.returnCheckIns)
        ? session.returnCheckIns.filter(entry => entry?.id === ref.returnId) : [];
      if (userId && typeof ref.returnId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(ref.returnId) &&
          matches.length === 1 && matches[0].author === 'user' &&
          matches[0].type === 'return-check-in' &&
          typeof matches[0].text === 'string' && matches[0].text.trim()) {
        setExplicitLibraryOwner(null);
        setFocusTurnId(null);
        setSessionLibraryRequested(false);
        setCurrentSessionId(session.id);
        setReturnGoalIntent(previous => ({
          userId, sessionId: session.id, returnId: ref.returnId,
          requestId: (previous?.requestId || 0) + 1
        }));
        navigateToTab('sessions');
      } else {
        // Stale/ambiguous source: open the owner-scoped session without
        // silently substituting a different observation.
        selectSession(session.id);
      }
      return;
    }
    if (ref.kind === 'goal') {
      // The selected owner-scoped goal must belong to the displayed session.
      if (!goals.some(goal => goal.id === ref.goalId &&
          goal.sessionId === ref.sessionId)) return;
      setFocusGoalId(ref.goalId);
      navigateToTab('goals');
      return;
    }
    // Legacy turns without immutable IDs link to the saved session rather
    // than claiming to focus an invented message.
    const turnId = ref.kind === 'turn' && typeof ref.turnId === 'string'
      ? ref.turnId : null;
    selectSession(ref.sessionId, turnId);
  };

  // --- Render Logic ---
  const profileIsLoading = profileState.uid !== userId || profileState.status === 'loading';
  const otherDataLoading = goalsLoading || moodsLoading || notesLoading || profileIsLoading;
  const isLoadingData = sessionsLoading || otherDataLoading;
  const readError = sessionsError || goalsError || moodsError || notesError || profileState.error;
  // Keep the owner-bound operation state alive only during an explicitly
  // identified directory revalidation, not an auth/permission/initial-load
  // failure. Render no private content or active controls until fresh.
  const pauseSessionWorkspace = directoryRefreshing === true && sessionsLoading &&
    !otherDataLoading && !readError && activeTab === 'sessions' &&
    !showProfileModal && profileState.status === 'ready';

  if (!isAuthReady) return <Loader />;

  if (signedOut && !userId) {
    return (
      <div className="reflect-app" data-theme={theme}>
        <AccountAccess user={null} signedOut onGuest={startGuestSession} runSignedOutAuth={runSignedOutAuth}
          onAccountChanged={account => refreshUser?.(account)} />
      </div>
    );
  }

  if (!userId) {
    return <LoadErrorView message={authError || 'Авторизация пока недоступна. Повторите попытку позже.'} />;
  }

  if (isLoadingData && !pauseSessionWorkspace) return <Loader />;

  if (readError) return <LoadErrorView message={readError} />;

  // A profile is not the same as authored diary/goal/session content.
  // Never silently abandon authored guest records. For a profile-only guest,
  // the sign-in dialog requires explicit acknowledgment that its profile
  // stays behind, rather than trapping the user behind a disabled button.
  const hasLocalData = sessions.length > 0 || goals.length > 0 ||
    moods.length > 0 || diaryNotes.length > 0;
  const guestProfileOnly = Boolean(user?.isAnonymous && profile && !hasLocalData);

  if (showProfileModal && !profile && !allowGuestProfile &&
      (user.isAnonymous || awaitingEmailStatusAcknowledgement)) {
    return (
      <div className="reflect-app" data-theme={theme}>
        <AccountAccess user={user} hasLocalData={hasLocalData} welcome
          onGuest={() => setAllowGuestProfile(true)}
          onContinue={() => {
            setAwaitingEmailStatusAcknowledgement(false);
            setAllowGuestProfile(true);
          }}
          onAccountChanged={account => {
            // A linked but unverified new identity must see the email status
            // before advancing. Existing verified returns need no extra gate.
            // This UI state does not change UID, Firestore or Auth credentials.
            if (!account?.isAnonymous && account?.email && !account?.emailVerified) {
              setAwaitingEmailStatusAcknowledgement(true);
            } else {
              setAllowGuestProfile(true);
            }
            refreshUser?.(account);
          }} />
      </div>
    );
  }

  if (showProfileModal) {
    return (
      <div className="reflect-app" data-theme={theme}>
      <ProfileModal
        onSave={handleSaveProfile}
        existingProfile={profile}
        saving={profileSaving}
        saveError={profileSaveError}
        onCancel={profile ? () => setShowProfileModal(false) : undefined}
      />
      </div>
    );
  }

  const openMindspaceSource = ref => {
    if (!ref) return;
    if (ref.kind === 'goal') {
      // Mindspace can contain goals not attached to any session.
      // Verify actual UID-scoped source snapshot before navigating.
      if (!goals.some(goal => goal.id === ref.goalId &&
        (!ref.sessionId || goal.sessionId === ref.sessionId))) return;
      setFocusGoalId(ref.goalId);
      navigateToTab('goals');
      return;
    }
    openJourneySource(ref);
  };

  const openDashboardDiaryNote = (sourceRef) => {
    if (sourceRef?.kind !== 'diaryNote' ||
        !diaryNotes.some(note => note.id === sourceRef.recordId &&
          Array.isArray(note.entries) &&
          note.entries[sourceRef.entryIndex] &&
          Number.isInteger(sourceRef.entryIndex) &&
          sourceRef.entryIndex >= 0)) return;
    setFocusDiaryNoteSource({
      recordId: sourceRef.recordId, entryIndex: sourceRef.entryIndex
    });
    navigateToTab('diary');
  };
  const openDashboardGoal = (goalId) => {
    if (!goals.some(goal => goal.id === goalId)) return;
    setFocusGoalId(goalId);
    navigateToTab('goals');
  };

  const renderActiveTab = () => {
    switch (activeTab) {
      case 'mindspace':
        return <Mindspace
          sessions={sessions} goals={goals} userId={userId} replyIdentityEnabled={sessionMemoryReplyUiEnabled}
          onOpenSource={openMindspaceSource}
          onOpenJourney={() => navigateToTab('sessionSchema')}
        />;
      case 'dashboard':
        return <Dashboard sessions={sessions} goals={goals} userId={userId} replyIdentityEnabled={sessionMemoryReplyUiEnabled}
          diaryNotes={diaryNotes} moods={moods}
          onOpenGoal={openDashboardGoal}
          onOpenSession={selectSession} onOpenReturn={openJourneySource}
          onOpenJourney={id => {
            if (id && sessions.some(session => session.id === id)) setCurrentSessionId(id);
            navigateToTab('sessionSchema');
          }}
          onOpenMindspace={() => navigateToTab('mindspace')}
          onOpenRecommendations={() => navigateToTab('recommendations')}
          onOpenDiary={() => {
            setFocusDiaryNoteSource(null);
            navigateToTab('diary');
          }}
          onOpenDiaryNote={openDashboardDiaryNote}
          onNewSession={handleNewSession}/>;
      case 'diary':
          return <Diary
              key={userId}
              sessions={sessions} 
              goals={goals} 
              moods={moods} 
              diaryNotes={diaryNotes} 
              userId={userId}
              onAppend={handleAppendToEntry}
              onRenameSession={handleRenameSession}
              focusNoteSource={focusDiaryNoteSource}
              replyIdentityEnabled={sessionMemoryReplyUiEnabled}
              onOpenSession={selectSession}
              onOpenJourney={id => { setCurrentSessionId(id); navigateToTab('sessionSchema'); }}
              isLoading={isLoadingData}
          />;
      case 'recommendations':
        return <Recommendations key={userId} sessions={sessions} userId={userId} replyIdentityEnabled={sessionMemoryReplyUiEnabled}
          onNewGoalId={() => newGoalId(userId)}
          onSetArchived={archiveOwnerRecommendation}
          onOpenSession={selectSession}
          onOpenGoals={() => navigateToTab('goals')} />;
      case 'aiSettings':
        return <AISettings key={userId} userId={userId} sessions={sessions} autoAvailable={sessionMemoryReplyUiEnabled}/>;
      case 'goals':
        return <Goals key={userId} replyIdentityEnabled={sessionMemoryReplyUiEnabled}
            goals={goals}
            sessions={sessions}
            userId={userId}
            onAppend={handleAppendToEntry}
            onFeedback={goal => setFeedbackGoal({ ...goal, feedbackOwnerUid: userId, feedbackBinding: profileBinding })}
            onSetArchived={(recordId, archived) => archiveOwnerRecord('goals', recordId, archived)}
            onOpenSession={selectSession}
            onOpenGoalReturn={openGoalReturn}
            focusGoalId={focusGoalId}
            onOpenGoals={goalId => setFocusGoalId(goalId || null)}
          />;
      case 'sessionSchema':
        return <SessionSchema userId={userId} replyIdentityEnabled={sessionMemoryReplyUiEnabled}
          sessions={sessions} 
          goals={goals} 
          onViewContent={setViewingContent}
          selectedSessionId={currentSessionId}
          onOpenSource={openJourneySource}
        />;
      case 'sessions':
        return <Sessions
          key={userId}
          directoryRefreshing={pauseSessionWorkspace}
          sessions={sessions} 
          goals={goals}
          profile={profile}
          userId={userId}
          currentSessionId={currentSessionId}
          setCurrentSessionId={setCurrentSessionId}
          focusTurnId={focusTurnId}
          returnGoalIntent={returnGoalIntent}
          onStartNewSession={handleNewSession}
          onOpenGoals={goalId => {
            setFocusGoalId(goalId && goals.some(goal => goal.id === goalId) ? goalId : null);
            navigateToTab('goals');
          }}
          onOpenRecommendations={() => navigateToTab('recommendations')}
          onSetArchived={(recordId, archived) => archiveOwnerRecord('sessions', recordId, archived)}
          libraryRequested={sessionLibraryRequested}
          onCloseLibrary={() => setSessionLibraryRequested(false)}
          onOpenLibrary={() => setSessionLibraryRequested(true)}
          onOpenJourney={id => { setCurrentSessionId(id); navigateToTab('sessionSchema'); }}
        />;
      default:
          return <Diary />;
    }
  };

  return (
    <div className="reflect-app min-h-screen font-sans" data-theme={theme}>
      {pauseSessionWorkspace && <Loader />}
      {!pauseSessionWorkspace && showAccountModal && !deletionRequested && (
        <AccountAccess user={user} hasLocalData={hasLocalData}
          guestProfileOnly={guestProfileOnly}
          deletionDemo={deletionDemo} onOpenDeletion={onOpenDeletion}
          onClose={() => setShowAccountModal(false)}
          onAccountChanged={account => refreshUser?.(account)} />
      )}
      {!pauseSessionWorkspace && <a className="reflect-skip-link" href="#reflect-main">Перейти к содержимому</a>}

      {!pauseSessionWorkspace && feedbackGoal?.feedbackBinding === profileBinding && <ChecklistFeedbackModal goal={feedbackGoal} onSave={handleSaveFeedback} onCancel={() => setFeedbackGoal(null)} />}
      {!pauseSessionWorkspace && (reflectionGoal || editingNote)?.editBinding === profileBinding && <ReflectionModal entry={reflectionGoal || editingNote} onSave={handleSaveReflection} onCancel={() => {setReflectionGoal(null); setEditingNote(null);}} />}
      {!pauseSessionWorkspace && viewingContent && <ContentModal content={viewingContent} onClose={() => setViewingContent(null)} />}

      {!pauseSessionWorkspace && <Sidebar
        isOpen={isSidebarOpen}
        onClose={() => setIsSidebarOpen(false)}
        activeTab={activeTab}
        changeTab={changeTab}
        sessions={sessions}
        goals={goals}
        currentSessionId={currentSessionId}
        selectSession={selectSession}
        onOpenSessionLibrary={openSessionLibrary}
        handleNewSession={handleNewSession}
        profile={profile}
        userId={userId}
        onProfileClick={() => { setProfileSaveError(null); setShowProfileModal(true); }}
        onAccountClick={() => { setIsSidebarOpen(false); setShowAccountModal(true); }}
        accountLabel={user.isAnonymous ? 'Гостевой доступ' : 'Email подключён'}
      />}

      <div className="reflect-layout" hidden={pauseSessionWorkspace}
        style={pauseSessionWorkspace ? {display:"none"} : undefined}>
        {!pauseSessionWorkspace && <Header
          activeTab={activeTab}
          onMenuClick={() => setIsSidebarOpen(true)}
          theme={theme}
          onToggleTheme={() => setTheme(current => current === 'dark' ? 'light' : 'dark')}
          onOpenAiSettings={() => changeTab('aiSettings')}
        />}
        <main className={`reflect-main reflect-workspace ${activeTab === 'sessions' ? 'reflect-main--sessions' : ''}`} id="reflect-main" tabIndex={-1}>
          {renderActiveTab()}
        </main>
      </div>

      {!pauseSessionWorkspace && <MobileDock
        activeTab={activeTab}
        currentSessionId={currentSessionId}
        changeTab={changeTab}
        handleNewSession={handleNewSession}
      />}
    </div>
  );
}
