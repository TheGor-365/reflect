import React, { useState, useRef, useEffect, useMemo } from 'react';
import { Timestamp } from 'firebase/firestore';
import { db, appId } from '../../firebase/config';
import { AI_SESSION_ENABLED, getAnalysisFromAI } from '../../api/reflectAssistantService';
import { railwayAiRecoveryEnabled } from '../../api/reflectRailwayService';
import ReplyRecoveryPanel from './ReplyRecoveryPanel';
import { AI_CAPACITY_EXPLANATIONS } from '../../api/aiCapacityErrors';
import SessionDeleteDialog from './SessionDeleteDialog';
import SessionDeletionOutcome from './SessionDeletionOutcome';
import { deleteOwnerSession } from './sessionDeletion';
import { createDurableSession, appendDurableTurn } from './sessionPersistence';
import SessionModePicker from './SessionModePicker';
import { manualModeSuggestion } from './manualModeSuggestion';
import SessionToolsMenu, { SessionToolPanel } from './SessionToolsMenu';
import ReflectContentIcon from '../../components/common/ReflectContentIcon';
import { ACCOUNT_MODE, AUTO_MODE, normalizedSessionMode, turnModeFields }
  from './sessionModeModel';
import ChatMessage from './ChatMessage';
import useSessionReplyIdentities from './useSessionReplyIdentities';
import { SessionLastReplyIdentity } from '../../components/common/AIReplyIdentity';
import SessionEvidenceLedger from './SessionEvidenceLedger';
import SessionReadinessPanel from './SessionReadinessPanel';
import SessionWorkProgress from './SessionWorkProgress';
import SessionMemoryReview from './SessionMemoryReview';
import { sessionMemoryReplyUiEnabled, sendSessionMemoryReply }
  from '../../api/sessionMemoryReplyService';
import { readOwnerSessionContext } from '../../api/ownerContextLevel';
import SessionLibrary from './SessionLibrary';
import { isArchivedRecord } from '../Archive/archiveSelectors';
import { sessionDisplayTitle } from '../Diary/diaryPresentation';
import SessionComposer from './SessionComposer';
import SessionPrivacyDisclosure from './SessionPrivacyDisclosure';
import SessionReturnCheckIn from './SessionReturnCheckIn';
import { buildGoalReviewRequest } from './goalReview';
import { applyRecommendationDecision } from './recommendationDecisions';
import { saveHypothesisReview } from './hypothesisReviews';
import { hypothesisReviewKey } from './hypothesisReviewModel';
import { newGoalId } from '../Goals/goalOperations';
import ProtectedDraftControls from '../../components/common/ProtectedDraftControls';
import InfoCard from '../../components/common/InfoCard';
import { useEntrySave } from '../../hooks/useEntrySave';
import { useOwnerDeletionScope } from '../../security/OwnerDeletionContext';
import { ownerMutationOpen, runOwnerMutation } from '../../security/ownerMutationAdmission';
import { BookOpen, BarChart2, MessageSquareText, ShieldCheck } from 'lucide-react';

const Sessions = ({ sessions = [], goals = [], profile, userId, currentSessionId, setCurrentSessionId, onStartNewSession, onOpenJourney, onOpenGoals, onOpenRecommendations, focusTurnId, returnGoalIntent = null,
  libraryRequested = false, onCloseLibrary, onOpenLibrary, onSetArchived, directoryRefreshing = false }) => {
  const [userInput, setUserInput] = useState('');
  const [composerFocusRequest, setComposerFocusRequest] = useState(0);
  const [contextPreference, setContextPreference] = useState(null);
  const ownerContext = contextPreference?.userId === userId &&
    contextPreference?.sessionId === currentSessionId ? contextPreference.value : null;
  const ownerContextLevel = ownerContext?.contextLevel ?? null;
  const [newSessionMode, setNewSessionMode] = useState(ACCOUNT_MODE);
  const [sessionModeEcho, setSessionModeEcho] = useState(null);
  const [modeDraftScope, setModeDraftScope] = useState(null);
  const [activeToolPanel, setActiveToolPanel] = useState(null);
  const [showLibrary, setShowLibrary] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const deletionPending = useRef(null);
  const [deleteError, setDeleteError] = useState('');
  const [deletionOutcome, setDeletionOutcome] = useState(null);
  const [navigationWarning, setNavigationWarning] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [sendError, setSendError] = useState('');
  const [savingSession, setSavingSession] = useState(false);
  const [sessionSaveError, setSessionSaveError] = useState('');
  const sendLock = useRef(false);
  const pendingRecommendationGoalIds = useRef({});
  const [decisionEcho, setDecisionEcho] = useState({});
  const [hypothesisReviewEcho, setHypothesisReviewEcho] = useState({});
  const noteSave = useEntrySave('diaryNotes', userId);
  const sessionDraftRef = useRef(null);
  const [isUserRecording, setIsUserRecording] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [currentlySpeakingId, setCurrentlySpeakingId] = useState(null);
  
  // --- ИСПРАВЛЕНИЕ: Локальное состояние для мгновенного отображения сообщений в новом сеансе ---
  // Only an unconfirmed assistant write is kept in memory. Normal turns
  // are immediately written to Firestore; a reload reads the owner history.
  const [localMessages, setLocalMessages] = useState([]);
  const [localMessageScope, setLocalMessageScope] = useState(null);
  const [openingSession, setOpeningSession] = useState(null);
  const ownerRef = useRef(userId);
  ownerRef.current = userId;
  const ownerScope = useOwnerDeletionScope();
  const writerBinding = useMemo(() => ({userId, ownerScope}), [userId, ownerScope]);
  const activeWriterBinding = useRef(writerBinding);
  activeWriterBinding.current = writerBinding;
  // Legacy runtime retains its persistence flow. Protected directory and
  // explicit owner admission reject an obsolete/unmounted writer binding.
  const protectedDirectory = import.meta.env.VITE_ENABLE_REFLECT_SESSION_DIRECTORY === 'true';
  const currentWriter = () => ownerRef.current === userId &&
    ((ownerScope === undefined && !protectedDirectory) || activeWriterBinding.current === writerBinding) &&
    ownerMutationOpen(ownerScope, userId);
  const assertWriter = () => {
    if (!currentWriter()) throw Error('account-admission-blocked');
  };
  const runSessionEffect = (operation, check = assertWriter) =>
    runOwnerMutation(ownerScope, userId, () => {
      assertWriter();
      check();
      return operation();
    });
  const sameSession = sessionId => activeScopeRef.current.userId === userId &&
    activeScopeRef.current.currentSessionId === sessionId;
  const requireSession = sessionId => {
    if (!sameSession(sessionId)) throw Error('account-admission-blocked');
  };
  const activeScopeRef = useRef({ userId, currentSessionId });
  activeScopeRef.current = { userId, currentSessionId };

  useEffect(() => {
    setNewSessionMode(ACCOUNT_MODE);
    setSessionModeEcho(null);
    pendingRecommendationGoalIds.current = {};
    setDecisionEcho({});
    setHypothesisReviewEcho({});
    setOpeningSession(null);
    setLocalMessages([]);
    setLocalMessageScope(null);
    setSessionSaveError('');
    setDeleteTarget(null);
    setDeleteError('');
    setDeletionOutcome(null);
    deletionPending.current = null;
    setIsDeleting(false);
    sendLock.current = false;
    setIsLoading(false);setSavingSession(false);
    activeWriterBinding.current = writerBinding;
    return () => {
      if (activeWriterBinding.current === writerBinding) activeWriterBinding.current = null;
    };
  }, [writerBinding]);

  useEffect(() => {
    let active = true;
    setContextPreference(null);
    if (userId && sessionMemoryReplyUiEnabled) {
      readOwnerSessionContext(userId)
        .then(value => { if (active) setContextPreference({userId, sessionId:currentSessionId, value}); })
        .catch(() => { if (active) setContextPreference(null); });
    }
    return () => { active = false; };
  }, [userId, currentSessionId]);

  // A newly entered session starts with account defaults, and an optimistic
  // server-confirmed override must never leak into a different session.
  useEffect(() => {
    setSessionModeEcho(null);
    setNewSessionMode(ACCOUNT_MODE);
    setActiveToolPanel(null);
  }, [userId, currentSessionId]);

  const recognitionRef = useRef(null);
  const utteranceRef = useRef(null);
  const messagePaneRef = useRef(null);

  const isNewSessionView = currentSessionId === 'new';
  const savedSession = !isNewSessionView && !directoryRefreshing
    ? sessions.find(session => session.id === currentSessionId) : null;
  // Bridge the short subscription delay after the first confirmed write.
  const activeSession = savedSession || (!protectedDirectory &&
    openingSession?.userId === userId && openingSession?.id === currentSessionId
      ? openingSession.session : null
  );
  // A navigation intent is not a write nor AI request. It opens the owner
  // session's return tool only after that saved session is loaded.
  useEffect(() => {
    if (!returnGoalIntent || returnGoalIntent.userId !== userId ||
        returnGoalIntent.sessionId !== currentSessionId ||
        !activeSession?.id || activeSession.id !== returnGoalIntent.sessionId) return;
    setActiveToolPanel('return');
  }, [returnGoalIntent?.requestId, returnGoalIntent?.sessionId,
    returnGoalIntent?.userId, userId, currentSessionId, activeSession?.id]);
  // A server-confirmed mode for this session overrides the account default.
  // The echo exists only after a readback, so it never presents unsaved
  // preferences as active. Account fallback never grants history access.
  const modeChangePending = modeDraftScope?.userId === userId &&
    modeDraftScope?.sessionId === currentSessionId &&
    modeDraftScope?.dirty === true;
  const storedMode = normalizedSessionMode(activeSession?.interactionMode);
  const effectiveSessionMode = isNewSessionView ? newSessionMode :
    (sessionModeEcho?.userId === userId &&
     sessionModeEcho?.sessionId === currentSessionId
      ? sessionModeEcho.mode : storedMode);

  const scopedLocalMessages = localMessageScope?.userId === userId &&
    localMessageScope?.sessionId === currentSessionId ? localMessages : [];

  // Retire optimistic replies only when the authenticated live subscription
  // actually contains the same immutable turn IDs. No destructive overwrite.
  useEffect(() => {
    if (!savedSession || !scopedLocalMessages.length) return;
    const ids = new Set((savedSession.chatHistory || []).map(turn => turn.id));
    if (scopedLocalMessages.every(turn => ids.has(turn.id))) {
      setLocalMessages([]);
      setLocalMessageScope(null);
      setSessionSaveError('');
    }
  }, [savedSession?.chatHistory, currentSessionId, userId, scopedLocalMessages.length]);

  useEffect(() => {
    if (!focusTurnId || !activeSession) return;
    // Find only this saved session's actual authored turn. A legacy message
    // with no stable turn ID can only be opened at session level.
    const matched = [...document.querySelectorAll('[data-reflect-turn-id]')]
      .find(element => element.getAttribute('data-reflect-turn-id') === focusTurnId);
    matched?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  }, [focusTurnId, activeSession?.id, activeSession?.chatHistory]);

  const autoAvailable=Boolean(railwayAiRecoveryEnabled);
  const modeSuggestion=autoAvailable&&!modeChangePending&&!isLoading&&!isArchivedRecord(activeSession)
    ? manualModeSuggestion(userInput,effectiveSessionMode,ownerContext?.interactionMode):null;
  const handleSendMessage = async (e, review = null, suggestedMode = null) => {
    e?.preventDefault?.();
    if (directoryRefreshing) return;
    if (isArchivedRecord(activeSession)) {
      setSendError('Сеанс находится в архиве. Восстановите его перед отправкой.');
      return;
    }
    const message = review ? review.message : userInput.trim();
    if (modeChangePending) {
      setSendError('Сначала сохраните выбранный режим сеанса. Grok не вызывался.');
      return;
    }
    if (effectiveSessionMode === null) {
      setSendError('Недопустимый режим сеанса. Проверьте настройки и повторите.');
      return;
    }
    // Recheck against the current draft; alternative applies to this turn.
    if(suggestedMode!==null&&(review||!modeSuggestion||suggestedMode!==modeSuggestion.method))return;
    let turnMode = suggestedMode??effectiveSessionMode;
    if(turnMode===AUTO_MODE&&!autoAvailable){
      setSendError('Авто недоступен в этом подключении. Выберите ручной режим. Сообщение не отправлено.');
      return;
    }
    if (!AI_SESSION_ENABLED || !message || isLoading || sendLock.current ||
        !db || !userId || (!isNewSessionView && !activeSession) || !currentWriter()) return;
    if (localMessages.length && sessionSaveError) {
      setSendError('Сначала восстановите сохранение предыдущего ответа Reflect.');
      return;
    }
    if (message.length > 1400 || new TextEncoder().encode(message).length > 2000) {
      setSendError('Сообщение превышает ограничение тестового AI-сервера (2000 байт).');
      return;
    }
    sendLock.current = true;
    setIsLoading(true);
    setSendError('');
    setSessionSaveError('');
    const owner = userId;
    // New request ID only on a deliberate send. NEVER retry a paid call
    // after a timeout, including if saving its response fails.
    const requestId = crypto.randomUUID();
    const priorTurns = !isNewSessionView && Array.isArray(activeSession?.chatHistory) && activeSession.chatHistory.length > 0;
    let ordinaryContext = null;
    // Fresh server preferences before committing the intent; a stale screen
    // must not silently switch a contextual send to the one-message route.
    if (sessionMemoryReplyUiEnabled && (priorTurns || (autoAvailable&&turnMode===ACCOUNT_MODE))) {
      try {
        const policySessionId=isNewSessionView?'new':activeSession.id;
        const policy = await runSessionEffect(() => readOwnerSessionContext(owner), () => requireSession(policySessionId));
        assertWriter(); requireSession(policySessionId);
        if (priorTurns && policy.sessionContextEnabled && activeSession.sessionContextEnabled !== false)
          ordinaryContext = policy.contextLevel;
        if(turnMode===ACCOUNT_MODE&&policy.interactionMode===AUTO_MODE)turnMode=AUTO_MODE;
        setContextPreference({userId:owner,sessionId:policySessionId,value:policy});
      } catch {
        if (currentWriter()) setSendError('Не удалось подтвердить настройки контекста. Текст сохранён в поле ввода; запрос к Grok не отправлен.');
        if (activeWriterBinding.current === writerBinding) {sendLock.current=false; if(currentWriter()) setIsLoading(false);}
        return;
      }
    }
    if (review && !ordinaryContext) {
      setSendError('AI-анализ цели требует разрешённого контекста текущего сеанса. Запрос не отправлен.');
      sendLock.current = false;
      if (currentWriter()) setIsLoading(false);
      return;
    }
    const userTurn = {
      role: 'user', content: message,
      ...(review ? {goalReview: review.goalReview} : {}),
      id: 'user-' + requestId, timestamp: Timestamp.now(),
      ...(ordinaryContext ? {contextMode:'current-session'} : {}),
      ...turnModeFields(turnMode)
    };
    let durableSessionId = isNewSessionView ? null : activeSession.id;
    try {
      // A user turn MUST be committed before invoking Grok. A failure here
      // leaves the text in the composer; there is no paid provider call.
      try {
        if (!durableSessionId) {
          const created = await runSessionEffect(() => suggestedMode===null&&turnMode===effectiveSessionMode
            ? createDurableSession(owner,userTurn)
            : createDurableSession(owner,userTurn,effectiveSessionMode),
            () => requireSession('new'));
          durableSessionId = created.id;
          if (currentWriter()) {
            if (!protectedDirectory) setOpeningSession({
              userId: owner, id: durableSessionId,
              session: {
                id: durableSessionId, title: created.title,
                ...turnModeFields(effectiveSessionMode),
                chatHistory: [userTurn], recommendations: [], exercises: []
              }
            });
            if (!protectedDirectory) setCurrentSessionId(durableSessionId);
          }
        } else {
          await runSessionEffect(() => appendDurableTurn(owner, durableSessionId, userTurn),
            () => requireSession(durableSessionId));
        }
      } catch {
        if (currentWriter()) {
          setSendError('Не удалось подтвердить сохранение сообщения в Firebase. Grok не вызывался, текст остался в поле ввода.');
        }
        return;
      }
      if (currentWriter()) {
        if (review) setActiveToolPanel(null);
        else {
          setUserInput('');
          await sessionDraftRef.current?.clearAfterCommit();
        }
      }

      // No nested lock around draft discard. Re-admit each external
      // effect after that await; a sealed workspace must not start Grok.
      if (!currentWriter()) return;
      if (protectedDirectory && isNewSessionView) {
        // The acknowledged first turn belongs to the previous draft surface.
        // Select the saved ID only AFTER cleanup of that surface has settled;
        // changing the surface earlier invalidates its encrypted controller.
        if (!sameSession('new')) return;
        setCurrentSessionId(durableSessionId);
      }
      const assertDispatch = () => {
        assertWriter();
        // A new session's ID is set by this very send, possibly batched
        // by React. An existing session must still be the selected one.
        if (!isNewSessionView) requireSession(durableSessionId);
      };
      const dispatchOptions = {expectedOwner:owner, assertCurrent:assertDispatch};
      const aiResponse = await runSessionEffect(() => ordinaryContext
        ? sendSessionMemoryReply({sessionId:durableSessionId, requestId, message,
          contextLevel:ordinaryContext, currentSessionContext:true}, dispatchOptions)
        : getAnalysisFromAI(message, requestId, railwayAiRecoveryEnabled ? {
          sessionId: durableSessionId, sourceTurnId: userTurn.id
        } : null, dispatchOptions), assertDispatch);
      if (!currentWriter()) return;
      const assistantTurn = {
        role: 'assistant', content: aiResponse.response,
        ...(aiResponse.goalInstructorVersion==='reflect.goal-instructor.v1'?{goalInstructorVersion:aiResponse.goalInstructorVersion}:{}),
        ...(ordinaryContext && aiResponse.contextCoverage ? {
          contextCoverage: aiResponse.contextCoverage, sourceTurnId: userTurn.id
        } : {}),
        ...(aiResponse.interaction ? { interaction: aiResponse.interaction } : {}),
        id: 'assistant-' + requestId, timestamp: Timestamp.now()
      };
      // Immediate display while Firestore confirms the automatic write.
      if (currentWriter()) {
        setLocalMessageScope({ userId: owner, sessionId: durableSessionId });
        setLocalMessages([assistantTurn]);
      }
      try {
        // In recovery mode the server already atomically persisted the answer
        // with the receipt. Never append a second client-side copy.
        if (!railwayAiRecoveryEnabled) {
          await runSessionEffect(() => appendDurableTurn(owner, durableSessionId, assistantTurn));
        }
      } catch {
        // No AI retry. Keep the exact received answer in memory for a
        // save-only retry; never destroy it with a transcript overwrite.
        if (currentWriter()) {
          setSessionSaveError('Ответ Grok получен, но сохранение в Firebase не подтверждено. Повторите только сохранение ответа, не запрос к Grok.');
        }
      }
    } catch (error) {
      // The user turn is already committed. Provider failures are ambiguous
      // and may be billed. Never silently resubmit the same message.
      if (!currentWriter()) return;
      const code = error?.message;
      if (Object.hasOwn(AI_CAPACITY_EXPLANATIONS, code)) {
        setSendError(AI_CAPACITY_EXPLANATIONS[code] + ' Сообщение сохранено; новый запрос автоматически не отправляется.');
        return;
      }
      if (code === 'context-capacity-exceeded') {
        setSendError('Контекст не помещается в лимит Reflect. Сообщение сохранено, запрос к Grok не отправлен. Проверьте статус ответа; глубину контекста можно уменьшить в настройках AI.');
        return;
      }
      if (ordinaryContext && code === 'permission-denied') {
        setSendError('Контекстный ответ не подтверждён. Сообщение сохранено. Проверьте статус ответа перед новой отправкой.');
        return;
      }
      const authErrors = {
        'resource-exhausted': 'Сработало ограничение Reflect. Сообщение сохранено; проверьте статус ответа перед повторной отправкой.',
        'xai-invalid-request': 'xAI отклонил формат запроса (HTTP 400/422). Ошибка серверной интеграции, не вашего текста.',
        'xai-unauthorized': 'xAI отклонил API-ключ (HTTP 401). Проверьте права ключа Reflect-dev.',
        'xai-forbidden': 'xAI запретил генерацию (HTTP 403). Проверьте разрешение Chat и команды для Reflect-dev.',
        'xai-endpoint-not-found': 'xAI не нашёл запрошенную модель или API endpoint (HTTP 404).',
        'xai-rate-limited': 'xAI ограничил частоту запросов (HTTP 429). Не повторяйте отправку сразу.',
        'xai-upstream-error': 'Сервис xAI ответил ошибкой 5xx. Повтор может быть тарифицирован.',
        'xai-upstream-timeout': 'xAI не завершил запрос вовремя. Повтор может быть тарифицирован.',
        'xai-request-too-large': 'xAI отклонил размер запроса. Сократите текст сообщения.',
        'xai-unavailable': 'xAI вернул отказ. Код ошибки сохранён без раскрытия личного текста.',
        'invalid-provider-response': 'Grok ответил, но структура или полнота результата не прошла проверку сервера. Повторный запрос может быть оплачен: не отправляйте его автоматически.',
        'reauthentication-required': 'Firebase отклонил прежнюю сессию после смены данных входа. Войдите заново в существующий аккаунт. Сообщение не было отправлено Grok.',
        'unauthenticated': 'Firebase не подтвердил вход. Повторно войдите в существующий аккаунт. Сообщение не было отправлено Grok.',
        'auth-permission-missing': 'Серверу не хватает прав чтения Firebase Authentication. Проверьте доступ service account в staging. Grok не вызывался.',
        'auth-verification-unavailable': 'Сервер не смог проверить Firebase Authentication. Grok не вызывался.',
        'attestation-unavailable': 'Проверка Firebase App Check недоступна. Grok не вызывался.',
        'permission-denied': 'Аккаунт не имеет действующего приватного доступа к Grok. Запрос не дошёл до модели.'
      };
      setSendError(Object.hasOwn(authErrors, code)
        ? authErrors[code]
        : 'Grok не вернул подтверждённый ответ. Ваше сообщение сохранено в сеансе. Не повторяйте запрос автоматически: он мог быть оплачен.');
    } finally {
      if (activeWriterBinding.current === writerBinding) {
        sendLock.current = false;
        if (currentWriter()) setIsLoading(false);
      }
    }
  };

  const analyzeLinkedGoal = (goalId, comment) => {
    if (isLoading || sendLock.current || !currentWriter() || !activeSession?.id) return;
    try {
      const review = buildGoalReviewRequest(activeSession, goals, goalId, comment);
      void handleSendMessage(null, review);
    } catch (failure) {
      setSendError(failure?.message || 'Не удалось подготовить данные цели.');
    }
  };

  /**
   * M3d.3: separately confirmed, history-assisted send. The preview's
   * requestId survives unchanged through Firestore commit and ONE paid API
   * attempt. The ordinary composer still sends a single message only.
   *
   * Never retry after any network/server ambiguity. The owner can inspect
   * the previously saved turn through the free status endpoint instead.
   */
  const handleHistorySend = async approval => {
    if (isArchivedRecord(activeSession)) {
      setSendError('Архивный сеанс нельзя использовать для платного ответа. Восстановите его.');
      return false;
    }
    const message = userInput.trim();
    const owner = userId, sessionId = activeSession?.id;
    const suggestedMode = approval?.suggestedMode ?? null;
    let turnMode = suggestedMode ?? effectiveSessionMode;
    const requestId = approval?.requestId;
    if (!sessionMemoryReplyUiEnabled || !railwayAiRecoveryEnabled ||
        !AI_SESSION_ENABLED || !db || !owner || !sessionId || !currentWriter() ||
        isNewSessionView || !savedSession || isLoading || sendLock.current ||
        sessionSaveError || scopedLocalMessages.length ||
        modeChangePending || effectiveSessionMode === null ||
        (suggestedMode !== null && (!modeSuggestion || suggestedMode !== modeSuggestion.method)) ||
        approval?.confirmed !== true ||
        !ownerContextLevel || approval?.contextLevel !== ownerContextLevel ||
        approval?.sourceId !== sessionId ||
        approval?.message !== message ||
        typeof requestId !== 'string' ||
        !/^[A-Za-z0-9_-]{12,80}$/.test(requestId) ||
        typeof approval.grantId !== 'string' ||
        !/^[A-Za-z0-9_-]{16,80}$/.test(approval.grantId) ||
        typeof approval.approvedDigest !== 'string' ||
        !/^[a-f0-9]{64}$/.test(approval.approvedDigest) ||
        !message || message.length > 1400 ||
        new TextEncoder().encode(message).length > 2000 ||
        savedHistory.some(turn => turn?.id === 'user-' + requestId)) {
      setSendError('Контекст или вопрос изменён. Проверьте разрешение и просмотр заново.');
      return false;
    }

    sendLock.current = true;
    setIsLoading(true); setSendError(''); setSessionSaveError('');
    let committed = false;
    try {
      // Refresh account selection without changing the already approved
      // history/message digest. Never silently downgrade a displayed Auto.
      if(effectiveSessionMode===ACCOUNT_MODE){
        const policy=await runSessionEffect(()=>readOwnerSessionContext(owner),()=>requireSession(sessionId));
        assertWriter();requireSession(sessionId);
        if(policy.contextLevel!==ownerContextLevel)throw Error('context-level-unavailable');
        if(suggestedMode!==null){
          const fresh=manualModeSuggestion(message,ACCOUNT_MODE,policy.interactionMode);
          if(fresh?.method!==suggestedMode||fresh.configuredMode!==modeSuggestion.configuredMode)throw Error('mode-suggestion-stale');
        }else if(policy.interactionMode===AUTO_MODE)turnMode=AUTO_MODE;
      }
      // Adds EXACTLY one owner-authored turn before any provider contact.
      const userTurn = {
        id: 'user-' + requestId, role: 'user', content: message,
        contextMode: 'consented-session', timestamp: Timestamp.now(),
        ...turnModeFields(turnMode)
      };
      await runSessionEffect(() => appendDurableTurn(owner, sessionId, userTurn), () => requireSession(sessionId));
      committed = true;
      if (!currentWriter() || !sameSession(sessionId)) return false;
      if (currentWriter()) {
        setUserInput('');
        try { await sessionDraftRef.current?.clearAfterCommit(); }
        catch { /* The owner turn is already committed; never auto-repeat. */ }
      }
      // The owner can switch accounts or sessions while Firestore saves.
      // Never send the old owner's question under a newly signed account.
      if (!currentWriter() || !sameSession(sessionId)) return false;
      const reply = await runSessionEffect(() => sendSessionMemoryReply({
        sessionId, requestId, message, grantId: approval.grantId,
        approvedDigest: approval.approvedDigest, confirmed: true,
        contextLevel: ownerContextLevel
      }, {expectedOwner:owner, assertCurrent:() => {
        assertWriter(); requireSession(sessionId);
      }}), () => requireSession(sessionId));
      if (!currentWriter()) return false;
      if (currentWriter()) {
        setLocalMessageScope({ userId: owner, sessionId });
        setLocalMessages([{
          id: 'assistant-' + requestId, role: 'assistant',
          sourceTurnId: userTurn.id, content: reply.response,
          ...(reply.interaction ? { interaction: reply.interaction } : {}),
          timestamp: Timestamp.now()
        }]);
      }
      // Server has atomically saved reply + receipt. Do NOT client append.
      return true;
    } catch {
      if (currentWriter()) {
        setSendError(committed
          ? 'Сообщение сохранено. Результат вызова Grok не подтверждён и ' +
            'мог быть оплачен. Проверьте квитанцию бесплатно ниже; ' +
            'не отправляйте его повторно.'
          : 'Сообщение не удалось сохранить в Firebase. Grok не вызывался. ' +
            'Проверьте соединение и заново запросите предварительный просмотр.');
      }
      return false;
    } finally {
      if (activeWriterBinding.current === writerBinding) {
        sendLock.current = false;
        if (currentWriter()) setIsLoading(false);
      }
    }
  };

  // Explicit, owner-confirmed NEW paid attempt for an existing saved user
  // turn. No duplicate user turn, no silent retry or context downgrade.
  const handleRetrySavedTurn = async turn => {
    if (isArchivedRecord(activeSession)) throw new Error('recovery-unavailable');
    const contextual = turn?.contextMode === 'current-session';
    if (!railwayAiRecoveryEnabled || turn?.contextMode === 'consented-session' ||
        (contextual && (!sessionMemoryReplyUiEnabled || activeSession?.sessionContextEnabled === false)) ||
        sendLock.current || isLoading ||
        !db || !userId || !activeSession || !currentWriter() ||
        !Array.isArray(activeSession.chatHistory) ||
        activeSession.chatHistory.at(-1)?.id !== turn?.id ||
        !activeSession.chatHistory.some(t =>
          t.id === turn?.id && t.role === 'user' && t.content === turn.content && t.contextMode === turn.contextMode)) {
      throw new Error('recovery-unavailable');
    }
    const owner = userId, sessionId = activeSession.id;
    const requestId = crypto.randomUUID();
    sendLock.current = true;
    setIsLoading(true);
    setSendError('');
    try {
      const assertDispatch=()=>{assertWriter();requireSession(sessionId);};
      let contextLevel;
      if(contextual){
        const policy=await runSessionEffect(()=>readOwnerSessionContext(owner),assertDispatch);
        assertDispatch();
        if(!policy.sessionContextEnabled||!policy.contextLevel)throw new Error('recovery-unavailable');
        contextLevel=policy.contextLevel;
      }
      const options={expectedOwner:owner,assertCurrent:assertDispatch};
      const value=await runSessionEffect(()=>contextual
        ? sendSessionMemoryReply({sessionId,requestId,message:turn.content,sourceTurnId:turn.id,
          retryConfirmed:true,currentSessionContext:true,contextLevel},options)
        : getAnalysisFromAI(turn.content,requestId,{sessionId,sourceTurnId:turn.id,retryConfirmed:true},options),
        assertDispatch);
      assertWriter();
      if (currentWriter()) {
        const assistantTurn = {
          id: 'assistant-' + requestId, role: 'assistant',
          sourceTurnId: turn.id, content: value.response,
          ...(value.goalInstructorVersion==='reflect.goal-instructor.v1'?{goalInstructorVersion:value.goalInstructorVersion}:{}),
          ...(contextual&&value.contextCoverage?{contextCoverage:value.contextCoverage}:{}),
          ...(value.interaction ? { interaction: value.interaction } : {}),
          timestamp: Timestamp.now()
        };
        setLocalMessageScope({ userId: owner, sessionId });
        setLocalMessages([assistantTurn]);
      }
      // The server has already committed; onSnapshot replaces optimistic UI.
      return true;
    } catch {
      if (currentWriter()) {
        setSendError('Новая попытка не подтвердилась. Не повторяйте отправку без бесплатной проверки статуса.');
      }
      throw new Error('recovery-outcome-unknown');
    } finally {
      if (activeWriterBinding.current === writerBinding) {
        sendLock.current = false;
        if (currentWriter()) setIsLoading(false);
      }
    }
  };

  const unansweredTurn = (turn, index, all) => {
    if (turn?.role !== 'user' || typeof turn.id !== 'string' ||
        !/^user-[A-Za-z0-9_-]{12,80}$/.test(turn.id)) return false;
    if (all.some(next => next?.role === 'assistant' &&
        next?.sourceTurnId === turn.id)) return false;
    for (let i = index + 1; i < all.length; i++) {
      if (all[i]?.role === 'user') break;
      if (all[i]?.role === 'assistant') return false;
    }
    return true;
  };

  // Recovery only. Successful AI turns are saved without any button click.
  const handleSaveSession = async () => {
    if (!db || !userId || !scopedLocalMessages.length || !sessionSaveError ||
        isLoading || savingSession || !activeSession || !currentWriter()) return;
    const sessionId = activeSession.id;
    setSavingSession(true);
    try {
      for (const turn of scopedLocalMessages) {
        await runSessionEffect(() => appendDurableTurn(userId, sessionId, turn), () => requireSession(sessionId));
      }
      if (currentWriter() && sameSession(sessionId)) setSessionSaveError('');
      // Retain the local copy until owner-scoped onSnapshot confirms it.
    } catch {
      if (currentWriter() && sameSession(sessionId))
        setSessionSaveError('Сохранение ответа пока не подтверждено. Ответ остаётся на экране; проверьте соединение.');
    } finally {
      if (currentWriter()) setSavingSession(false);
    }
  };

  const handleSaveToDiary = async () => {
    const text = userInput.trim();
    if (!text || isLoading) return;
    const saved = await noteSave.save({
      title: `Запись из размышления · ${new Date().toLocaleDateString('ru-RU')}`,
      entries: [{ text, createdAt: Timestamp.now() }]
    });
    if (saved) {
      await sessionDraftRef.current?.clearAfterCommit();
      setUserInput('');
    }
  };

  const handlePlayAudio = (id, text) => {
    if (isSpeaking && currentlySpeakingId === id) {
      window.speechSynthesis.cancel();
      setIsSpeaking(false);
      setCurrentlySpeakingId(null);
      return;
    }

    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    const voices = window.speechSynthesis.getVoices();
    const russianVoice = voices.find(voice => voice.lang === 'ru-RU');
    if (russianVoice) utterance.voice = russianVoice;
    
    utterance.onend = () => {
      setIsSpeaking(false);
      setCurrentlySpeakingId(null);
    };
    utteranceRef.current = utterance;
    setCurrentlySpeakingId(id);
    setIsSpeaking(true);
    window.speechSynthesis.speak(utterance);
  };

  const handleToggleUserRecording = () => {
    if (isUserRecording) {
      recognitionRef.current?.stop();
      return;
    }
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) { console.error("Распознавание речи не поддерживается."); return; }
    
    recognitionRef.current = new SpeechRecognition();
    recognitionRef.current.lang = 'ru-RU';
    recognitionRef.current.continuous = true;
    recognitionRef.current.interimResults = true;
    recognitionRef.current.onresult = (event) => {
      let finalTranscript = '';
      for (let i = event.resultIndex; i < event.results.length; ++i) {
        if (event.results[i].isFinal) {
          finalTranscript += event.results[i][0].transcript;
        }
      }
      setUserInput(prev => prev + finalTranscript);
    };
    recognitionRef.current.onend = () => setIsUserRecording(false);
    recognitionRef.current.start();
    setIsUserRecording(true);
  };
  
  // --- ИСПРАВЛЕНИЕ: Выбираем, какой массив сообщений отображать ---
  const savedHistory = Array.isArray(activeSession?.chatHistory)
    ? activeSession.chatHistory : [];
  const storedIds = new Set(savedHistory.map(turn => turn.id));
  const messagesToDisplay = [
    ...savedHistory,
    ...scopedLocalMessages.filter(turn => !storedIds.has(turn.id))
  ];
  const savedMessageCount = savedHistory.length;
  const replyIdentities=useSessionReplyIdentities({userId,sessionId:savedSession?.id,history:savedHistory,ownerScope,
    enabled:Boolean(railwayAiRecoveryEnabled&&savedSession&&!showLibrary&&!libraryRequested)});
  const lastReplyIdentity=replyIdentities.forReply(replyIdentities.latest?.id);

  // Scroll ONLY the message pane when changing threads or appending a turn.
  // Firestore metadata updates (e.g. a hypothesis review) must not move the
  // document, the composer or a reader who is inspecting an earlier reply.
  const scrollScopeRef = useRef({ scope: null, count: -1, loading: false });
  useEffect(() => {
    const scope = `${userId}:${currentSessionId}`;
    const previous = scrollScopeRef.current;
    const shouldScroll = previous.scope !== scope ||
      messagesToDisplay.length > previous.count ||
      (isLoading && !previous.loading);
    scrollScopeRef.current = {
      scope, count: messagesToDisplay.length, loading: isLoading
    };
    if (focusTurnId || !shouldScroll) return;
    const pane = messagePaneRef.current;
    if (pane) pane.scrollTop = pane.scrollHeight;
  }, [userId, currentSessionId, messagesToDisplay.length, isLoading, focusTurnId]);
  const savedDecisions = activeSession?.recommendationDecisions || {};
  const scopedDecisionPrefix = `${userId}:${activeSession?.id}:`;
  // The Firestore subscription is authoritative, including changes from a
  // second browser. Optimistic transaction acknowledgements only fill gaps
  // while owner-scoped readback has not arrived.
  const decisions = {};
  Object.entries(decisionEcho).forEach(([key, value]) => {
    if (key.startsWith(scopedDecisionPrefix)) decisions[key.slice(scopedDecisionPrefix.length)] = value;
  });
  Object.assign(decisions, savedDecisions);
  const reviews = {};
  Object.entries(hypothesisReviewEcho).forEach(([key, value]) => {
    if (key.startsWith(scopedDecisionPrefix)) {
      reviews[key.slice(scopedDecisionPrefix.length)] = value;
    }
  });
  Object.assign(reviews, activeSession?.hypothesisReviews || {});
  const handleHypothesisReview = async (assistantMessageId, index, grade, comment) => {
    if (!userId || !activeSession || !activeSession.chatHistory?.some(
      message => message.id === assistantMessageId && message.role === 'assistant'
    )) throw new Error('Сначала сохраните ответ Reflect в сеансе.');
    const savedOwner = userId;
    const sessionId = activeSession.id;
    const assertReview = () => { assertWriter(); requireSession(sessionId); };
    assertReview();
    const args = {
      userId: savedOwner, sessionId, assistantMessageId, hypothesisIndex: index,
      grade, comment
    };
    const result = await runSessionEffect(() => saveHypothesisReview(
      ownerScope === undefined ? args : {...args, assertCurrent: assertReview}
    ), assertReview);
    assertReview();
    const key = hypothesisReviewKey(assistantMessageId, index);
    setHypothesisReviewEcho(prev => ({
      ...prev, [`${savedOwner}:${sessionId}:${key}`]: result
    }));
    return result;
  };
  const handleRecommendationDecision = async (assistantMessageId, candidateIndex, action, draft) => {
    if (!userId || !activeSession || !activeSession.chatHistory?.some(
      message => message.id === assistantMessageId && message.role === 'assistant'
    )) {
      throw new Error('Сначала сохраните ответ Reflect в сеансе.');
    }
    const sessionId = activeSession.id;
    const assertDecision = () => { assertWriter(); requireSession(sessionId); };
    assertDecision();
    const echoKey = `${userId}:${sessionId}:r-${assistantMessageId}-${candidateIndex}`;
    let goalId;
    if (action === 'goal') {
      pendingRecommendationGoalIds.current[echoKey] ||= newGoalId(userId);
      goalId = pendingRecommendationGoalIds.current[echoKey];
    }
    const args = {
      userId, sessionId, assistantMessageId, candidateIndex,
      action, goalId, goalTitle: draft?.title, goalPurpose: draft?.purpose || '',
      goalStep: draft?.step || '', goalDueDay: draft?.dueDay || '',
      goalCriteria: draft?.criteria || ''
    };
    const result = await runSessionEffect(() => applyRecommendationDecision(
      ownerScope === undefined ? args : {...args, assertCurrent: assertDecision}
    ), assertDecision);
    assertDecision();
    setDecisionEcho(current => ({ ...current, [echoKey]: result }));
    delete pendingRecommendationGoalIds.current[echoKey];
    return result;
  };
  const realRecommendations = activeSession?.recommendations || [];
  const realExercises = activeSession?.exercises || [];
  const hasContext = Boolean(activeSession && (realRecommendations.length || realExercises.length));

  // Switching threads must not silently discard an unsaved paid response or typed draft.
  const canLeaveConversation = () => {
    if (isLoading || sendLock.current || userInput.trim() ||
        (scopedLocalMessages.length && sessionSaveError)) {
      setNavigationWarning('Есть неотправленный текст или ответ с ошибкой сохранения. Сохраните данные перед переходом.');
      return false;
    }
    setNavigationWarning('');
    return true;
  };
  // Delete never starts during a pending AI call, unsaved paid reply or draft.
  // A failed response does not prove that a remote deletion did not commit.
  const requestSessionDeletion = id => {
    const target = sessions.find(item => item.id === id);
    if (!currentWriter() || !target || isArchivedRecord(target) || isDeleting ||
        deletionPending.current === writerBinding) return;
    if (!canLeaveConversation()) {
      setSendError('Сначала отправьте или очистите черновик и завершите сохранение ответа. Сеанс не удалён.');
      return;
    }
    setDeleteTarget({ ...target, ownerId: userId });
    setDeleteError('');
  };
  const confirmSessionDeletion = async () => {
    if (!currentWriter() || !deleteTarget || isDeleting ||
        deletionPending.current === writerBinding || deleteTarget.ownerId !== userId ||
        sendLock.current || isLoading || !canLeaveConversation()) return;
    const targetId = deleteTarget.id;
    // Subscription state can change after the confirmation dialog opened.
    const latest = sessions.find(session => session.id === targetId);
    if (!latest || isArchivedRecord(latest)) {
      setDeleteError('Сеанс перемещён в архив или недоступен. Удаление отменено.');
      return;
    }
    const owner = userId;
    deletionPending.current = writerBinding;
    setIsDeleting(true);
    setDeleteError('');
    try {
      const outcome = await runSessionEffect(() => ownerScope === undefined
        ? deleteOwnerSession(owner, targetId)
        : deleteOwnerSession(owner, targetId, assertWriter));
      if (!currentWriter()) return;
      setDeletionOutcome(outcome);
      if (sameSession(targetId)) {
        setCurrentSessionId('new');
        setOpeningSession(null);
        setLocalMessages([]);
        setLocalMessageScope(null);
        setActiveToolPanel(null);
      }
      setDeleteTarget(null);
      setNavigationWarning('');
    } catch (error) {
      if (currentWriter()) {
        const rejected = {
          'invalid-argument': 'Запрос удаления отклонён. Проверьте выбранный сеанс.',
          'unauthenticated': 'Запрос отклонён. Проверьте вход в аккаунт.',
          'permission-denied': 'Нет разрешения на удаление сеанса.',
          'session-not-found': 'Сеанс не найден. Проверьте список сеансов.',
          'archived-session': 'Сеанс в архиве. Сначала восстановите его.',
          'resource-exhausted': 'Лимит запросов удаления исчерпан. Повторите позже.'
        };
        const message = error?.outcome === 'not-sent'
          ? 'Запрос удаления не отправлен. Проверьте соединение и вход в аккаунт.'
          : error?.outcome === 'rejected' && Object.hasOwn(rejected, error.code)
            ? rejected[error.code]
            : 'Не удалось подтвердить результат удаления. Проверьте список сеансов. Если сеанс ещё доступен, повторите удаление вручную.';
        setDeleteError(message);
      }
    } finally {
      if (deletionPending.current === writerBinding) deletionPending.current = null;
      if (currentWriter()) setIsDeleting(false);
    }
  };
  const deletionDialog = deleteTarget?.ownerId === userId &&
    (!protectedDirectory || sessions.some(session => session.id === deleteTarget.id)) ? (
    <SessionDeleteDialog
      session={deleteTarget}
      linkedGoalCount={goals.filter(goal => goal.sessionId === deleteTarget.id).length}
      busy={isDeleting} error={deleteError}
      onCancel={() => { if (!isDeleting) { setDeleteTarget(null); setDeleteError(''); } }}
      onConfirm={confirmSessionDeletion}/>
  ) : null;
  const setSessionArchive = async (id, archived) => {
    if (!onSetArchived || !userId || !sessions.some(s => s.id === id) ||
        typeof archived !== 'boolean') {
      throw new Error('Архивирование недоступно для этого сеанса.');
    }
    if (isLoading || sendLock.current || savingSession || isDeleting || modeChangePending ||
        (archived && !canLeaveConversation())) {
      throw new Error('Сначала завершите отправку AI и сохраните черновик. Сеанс не архивирован.');
    }
    return onSetArchived(id, archived);
  };
  const selectFromLibrary = id => {
    if (id !== currentSessionId && !canLeaveConversation()) return;
    setCurrentSessionId(id);
    setNavigationWarning('');
    setShowLibrary(false);
    onCloseLibrary?.();
  };
  const startFromLibrary = () => {
    if (!canLeaveConversation()) return;
    setShowLibrary(false);
    setNavigationWarning('');
    onCloseLibrary?.();
    onStartNewSession?.();
  };
  const journeyFromLibrary = id => {
    if (!canLeaveConversation()) return;
    setNavigationWarning('');
    onOpenJourney?.(id);
  };

  // Sidebar selection changes the active ID externally. Respect that navigation.
  useEffect(() => {
    setShowLibrary(false);
    setNavigationWarning('');
  }, [currentSessionId]);

  if (!directoryRefreshing && ((!activeSession && !isNewSessionView) || showLibrary || libraryRequested)) {
    return (
      <>
      <SessionDeletionOutcome outcome={deletionOutcome}/>
      <SessionLibrary sessions={sessions} activeSessionId={currentSessionId}
        userId={userId} replyIdentityEnabled={railwayAiRecoveryEnabled}
        warning={navigationWarning}
        onSelectSession={selectFromLibrary} onNewSession={startFromLibrary}
        onDeleteSession={requestSessionDeletion}
        onSetArchived={onSetArchived ? setSessionArchive : undefined}
        onViewJourney={onOpenJourney ? journeyFromLibrary : undefined}
        onBackToConversation={(activeSession || isNewSessionView) ? () => {
          setShowLibrary(false); setNavigationWarning(''); onCloseLibrary?.();
        } : undefined}/>
      {deletionDialog}
      </>
    );
  }

  return (
    <section className={`reflect-session-screen ${hasContext ? 'reflect-session-screen--context' : ''}`} aria-label="Рабочее пространство сеанса">
      {!directoryRefreshing && <SessionDeletionOutcome outcome={deletionOutcome}/>}
      <div className="reflect-session-chat">
        {!directoryRefreshing && <>
        <div className="reflect-session-conversation-bar">
          <div className="reflect-session-heading">
            <h2>{isNewSessionView ? 'Новый сеанс' : sessionDisplayTitle(activeSession)}</h2>
            {AI_SESSION_ENABLED&&<SessionLastReplyIdentity latest={replyIdentities.latest} verification={lastReplyIdentity}/>} 
          </div>
          {isArchivedRecord(activeSession) && <span role="status"
            className="reflect-session-archive-label">В архиве · отправка AI отключена</span>}
          <div className="reflect-session-conversation-actions">
            {AI_SESSION_ENABLED && (
              <SessionModePicker key={userId + ':' + currentSessionId}
                userId={userId}
                sessionId={isNewSessionView ? null : activeSession?.id}
                value={effectiveSessionMode}
                accountMode={ownerContext?.interactionMode}
                autoAvailable={autoAvailable}
                disabled={isLoading || savingSession || sendLock.current}
                onNewSessionMode={setNewSessionMode}
                onDirtyChange={dirty => {
                  setModeDraftScope({userId, sessionId: currentSessionId, dirty});
                }}
                onSaved={mode => {
                  if (activeScopeRef.current.userId === userId &&
                      activeScopeRef.current.currentSessionId === currentSessionId) {
                    setSessionModeEcho({userId, sessionId: currentSessionId, mode});
                  }
                }}/>
            )}
            {sessions.length > 0 && (
              <button type="button" className="reflect-session-library-toggle"
                onClick={() => { setShowLibrary(true); setNavigationWarning(''); onOpenLibrary?.(); }}
                aria-label="Показать все сеансы" title="Все сеансы">
                <BookOpen size={17} aria-hidden="true"/>
              </button>
            )}
            <SessionToolsMenu activePanel={activeToolPanel}
              archived={isArchivedRecord(activeSession)}
              onDeleteRequest={activeSession?.id && !isArchivedRecord(activeSession)
                ? () => requestSessionDeletion(activeSession.id) : undefined}
              onChange={setActiveToolPanel}
              hasSavedSession={Boolean(activeSession?.id)}
              contextAvailable={Boolean(AI_SESSION_ENABLED &&
                ownerContextLevel && sessionMemoryReplyUiEnabled)}/>
          </div>
        </div>

        {activeSession?.id && (
          <SessionWorkProgress key={activeSession.id}
            session={{...activeSession, hypothesisReviews: reviews}}
            goals={goals}/>
        )}

        {activeToolPanel && activeSession && (
          <SessionToolPanel id={activeToolPanel}
            onClose={() => setActiveToolPanel(null)}>
            {activeToolPanel === 'return' && (
              <SessionReturnCheckIn key={activeSession.id}
                session={activeSession} userId={userId} goals={goals}
                requestedGoalId={returnGoalIntent?.sessionId === activeSession.id &&
                  returnGoalIntent?.userId === userId ? returnGoalIntent.goalId : null}
                requestedReturnId={returnGoalIntent?.sessionId === activeSession.id &&
                  returnGoalIntent?.userId === userId ? returnGoalIntent.returnId : null}
                requestId={returnGoalIntent?.requestId || null}
                onAnalyzeGoal={AI_SESSION_ENABLED && sessionMemoryReplyUiEnabled && railwayAiRecoveryEnabled ? analyzeLinkedGoal : undefined}
                analysisDisabled={isLoading || modeChangePending || effectiveSessionMode === null || !ownerContext?.sessionContextEnabled || activeSession.sessionContextEnabled === false}
                expanded/>
            )}
            {activeToolPanel === 'evidence' && (
              <SessionEvidenceLedger key={activeSession.id}
                session={{...activeSession, hypothesisReviews: reviews}}
                expanded
                onCompose={text => {
                  setUserInput(previous => previous.trim()
                    ? previous + '\n\n' + text : text);
                  setSendError('');
                  setActiveToolPanel(null);
                }}
                onFocusTurn={turnId => {
                  const match = [...document.querySelectorAll('[data-reflect-turn-id]')]
                    .find(node => node.getAttribute('data-reflect-turn-id') === turnId);
                  setActiveToolPanel(null);
                  match?.scrollIntoView?.({behavior:'smooth',block:'center'});
                }}/>
            )}
            {activeToolPanel === 'facts' && (
              <SessionReadinessPanel key={userId + ':' + activeSession.id}
                userId={userId} session={activeSession} expanded
                mode={effectiveSessionMode} currentDraft={userInput}
                onFocusTurn={turnId => {
                  const match = [...document.querySelectorAll('[data-reflect-turn-id]')]
                    .find(node => node.getAttribute('data-reflect-turn-id') === turnId);
                  setActiveToolPanel(null);
                  match?.scrollIntoView?.({behavior:'smooth',block:'center'});
                }}/>
            )}
            {activeToolPanel === 'context' && AI_SESSION_ENABLED &&
              ownerContextLevel && (
                <SessionMemoryReview key={userId + ':' + activeSession.id}
                  userId={userId} sessionId={activeSession.id}
                  draftMessage={userInput} disabled={isLoading || modeChangePending}
                  contextLevel={ownerContextLevel}
                  ordinaryContextEnabled={ownerContext?.sessionContextEnabled === true && activeSession.sessionContextEnabled !== false}
                  modeSuggestion={modeSuggestion}
                  onConfirmHistory={handleHistorySend} expanded/>
              )}
          </SessionToolPanel>
        )}
        <div className="reflect-session-messages" ref={messagePaneRef} role="log" aria-label="История сообщений" aria-live="polite">
          <div className="reflect-session-messages-inner">
            {isNewSessionView && messagesToDisplay.length === 0 && (
              <p className="reflect-session-welcome">
                {AI_SESSION_ENABLED
                  ? 'Напишите, что вас беспокоит. Grok поможет разобраться в мысли или ситуации.'
                  : 'Начните с мысли или ситуации. Пока ИИ недоступен, запись можно сохранить в дневник.'}
              </p>
            )}

            {messagesToDisplay.map((msg, index) => (
              <React.Fragment key={msg.id || index}>
              <ChatMessage message={msg}
                identityVerification={replyIdentities.forReply(msg.id)}
                onVerifyIdentity={()=>replyIdentities.request(msg.id)}
                goalReviewSource={msg.role === 'assistant' ? messagesToDisplay.find(turn => turn.id === msg.sourceTurnId && turn.role === 'user')?.goalReview : null}
                contextExpected={msg.role === 'assistant' && savedHistory.some(turn =>
                  turn.id === msg.sourceTurnId && turn.role === 'user' && turn.contextMode === 'current-session')}
                focused={Boolean(activeSession && msg.id && msg.id === focusTurnId)}
                onPlayAudio={handlePlayAudio} isSpeaking={isSpeaking}
                onCompose={text => {
                  if (isLoading || sendLock.current || noteSave.status === 'saving' ||
                      isArchivedRecord(activeSession)) return;
                  if (text) setUserInput(previous => previous.trim()
                    ? previous + '\n\n' + text : text);
                  setSendError('');
                  setComposerFocusRequest(n => n + 1);
                }}
                isSaved={Boolean(activeSession && index < savedMessageCount)}
                decisions={decisions} reviews={reviews}
                onHypothesisReview={(index, grade, comment) =>
                  handleHypothesisReview(msg.id, index, grade, comment)}
                onDecision={(candidateIndex, action, draft) =>
                  handleRecommendationDecision(msg.id, candidateIndex, action, draft)}
                onOpenGoals={onOpenGoals}
                onOpenRecommendations={onOpenRecommendations}
                onFocusTurn={turnId => {
                  const match = [...document.querySelectorAll('[data-reflect-turn-id]')]
                    .find(node => node.getAttribute('data-reflect-turn-id') === turnId);
                  match?.scrollIntoView?.({behavior:'smooth',block:'center'});
                }}
                currentlySpeakingId={currentlySpeakingId} />
              {railwayAiRecoveryEnabled && !isLoading && activeSession &&
                savedHistory.some(t => t.id === msg.id) &&
                unansweredTurn(msg, index, messagesToDisplay) && (
                  <ReplyRecoveryPanel
                    key={userId + ':' + activeSession.id + ':' + msg.id}
                    userId={userId} sessionId={activeSession.id} turn={msg}
                    onRetry={handleRetrySavedTurn} disabled={isLoading}
                    allowRetry={!isArchivedRecord(activeSession) &&
                      savedHistory.at(-1)?.id===msg.id && msg.contextMode!=='consented-session' &&
                      (msg.contextMode!=='current-session'||(sessionMemoryReplyUiEnabled&&
                        ownerContext?.sessionContextEnabled===true&&activeSession.sessionContextEnabled!==false))}/>
                )}
              </React.Fragment>
            ))}

            {isLoading && <div className="reflect-session-typing" role="status">Сеанс обрабатывается…</div>}
            <div />
          </div>
        </div>

        </>}
        <div className="reflect-session-compose-dock">
          {!directoryRefreshing && modeChangePending && (
            <p className="reflect-mode-save-notice" role="status">
              <ReflectContentIcon kind="privacy" size={15}/>
              Применяю выбранный режим. Отправка возобновится после сохранения.
            </p>
          )}
          {!directoryRefreshing && AI_SESSION_ENABLED && (
            <div className="reflect-ai-send-consent">
              <SessionPrivacyDisclosure contextEnabled={Boolean(sessionMemoryReplyUiEnabled &&
                ownerContext?.sessionContextEnabled && activeSession?.sessionContextEnabled !== false)}/>
              {scopedLocalMessages.length > 0 && sessionSaveError && (
                <div className="reflect-ai-session-unsaved">
                  <span role="alert">{sessionSaveError}</span>
                  <button type="button" onClick={handleSaveSession}
                    disabled={savingSession || isLoading}>
                    {savingSession ? 'Сохранение…' : 'Повторить только сохранение'}
                  </button>
                </div>
              )}
            </div>
          )}
          <SessionComposer
            suspended={directoryRefreshing}
            value={userInput}
            focusRequest={composerFocusRequest}
            onChange={(value) => { noteSave.clearFeedback(); setSendError(''); setUserInput(value); }}
            onSubmit={handleSendMessage}
             modeSuggestion={modeSuggestion}
             onSuggestedSend={mode=>handleSendMessage(null,null,mode)}
            sendDisabled={isArchivedRecord(activeSession) || modeChangePending || effectiveSessionMode === null ||
               (effectiveSessionMode===AUTO_MODE&&!autoAvailable)}
            onToggleRecording={handleToggleUserRecording}
            onSaveToDiary={handleSaveToDiary}
            diarySaveStatus={noteSave.status}
            isLoading={isLoading}
            isRecording={isUserRecording}
            aiAvailable={AI_SESSION_ENABLED}
            privacyNoticeId={AI_SESSION_ENABLED ? 'reflect-session-send-privacy' : undefined}
            error={sendError}
            draftControls={
              <ProtectedDraftControls compact suspended={directoryRefreshing} ref={sessionDraftRef} userId={userId}
                surface={currentSessionId ? `session-${currentSessionId}` : 'session-new'}
                value={{ text: userInput }} onRestore={draft => setUserInput(draft.text)} />
            }
          />
        </div>
      </div>

      {!directoryRefreshing && hasContext && (
        <aside className="reflect-session-context" aria-label="Результаты сеанса">
          {realRecommendations.length > 0 && (
            <InfoCard title="Рекомендации" content={realRecommendations}
              icon={<BookOpen className="text-teal-500" />} />
          )}
          {realExercises.map((ex, index) => (
            <InfoCard key={ex.id || index} title={ex.title} content={ex.description}
              icon={<BarChart2 className="text-violet-500" />} />
          ))}
        </aside>
      )}
      {!directoryRefreshing && deletionDialog}
    </section>
  );
};

export default Sessions;
