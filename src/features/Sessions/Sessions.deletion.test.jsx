import React, { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OwnerDeletionBoundary } from '../../security/OwnerDeletionContext';
import { createOwnerDeletionScope } from '../../security/accountDeletionOwnerScope';
import Sessions from './Sessions';

const mocks = vi.hoisted(() => ({
  ai: vi.fn(), deleted: vi.fn(), save: vi.fn(), feedback: vi.fn()
}));
vi.mock('../../firebase/config', () => ({ db: {}, appId: 'reflect-8fdc8' }));
vi.mock('../../api/reflectRailwayService', () => ({
  railwayAiRecoveryEnabled: false
}));
vi.mock('../../api/reflectAssistantService', () => ({
  AI_SESSION_ENABLED: true, getAnalysisFromAI: mocks.ai
}));
vi.mock('./sessionDeletion', () => ({
  deleteOwnerSession: mocks.deleted
}));
vi.mock('../../hooks/useEntrySave', () => ({
  useEntrySave: () => ({
    status: 'idle', save: mocks.save, clearFeedback: mocks.feedback
  })
}));
const EXISTING = {
  id: 'saved-eric-session', title: 'Нервничаю перед заказами',
  chatHistory: [{ id: 'user-1234567890123456', role: 'user',
    content: 'Боюсь начать заниматься фрилансом.' }],
  recommendations: [], exercises: []
};
function Harness({ libraryRequested = false, initial = EXISTING.id,
  goals = [], session = EXISTING }) {
  const [id, setId] = useState(initial);
  return <Sessions userId="eric-owner" profile={{ name: 'Eric' }}
    currentSessionId={id} setCurrentSessionId={setId}
    ses���q�^