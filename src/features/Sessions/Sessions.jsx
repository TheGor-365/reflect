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
import SessionMemoryReview from './Sessio¶»§q«^