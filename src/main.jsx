import React from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import AppErrorBoundary from './components/common/AppErrorBoundary';
import { createReflectEntry } from './reflectEntry';

const element = document.getElementById('root');
if (!element) {
  throw new Error('Missing #root container');
}

// Default browser boot deliberately supplies no deletion demo capability.
// The same entry factory is available for explicitly isolated emulator QA.
const { entry } = createReflectEntry({location:window.location,history:window.history});
createRoot(element).render(
  <React.StrictMode>
    <AppErrorBoundary>{entry}</AppErrorBoundary>
  </React.StrictMode>
);
