import React, { useEffect, useRef } from 'react';
import { AlertTriangle, Trash2, X } from 'lucide-react';

/**
 * Owner confirmation before deleting the session document. Related goals and
 * diary notes are deliberately NOT deleted; no third-party AI calls happen.
 * Keyboard focus stays within the dialog. Design follows Reflect colors.
 */
export default function SessionDeleteDialog({
  session, linkedGoalCount = 0, busy = false, error = '',
  onCancel, onConfirm
}) {
  const cancelRef = useRef(null);
  const dialogRef = useRef(null);
  const previouslyFocused = useRef(null);
  const id = session?.id;
  useEffect(() => {
    if (!id) return undefined;
    previouslyFocused.current = document.activeElement;
    cancelRef.current?.focus();
    const onKeyDown = event => {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault();
        onCancel?.();
      }
      if (event.key !== 'Tab') return;
      const focusables = [...(dialogRef.current?.querySelectorAll(
        'button:not([disabled])'
      ) || [])];
      if (!focusables.length) {
        event.preventDefault();
        return;
      }
      if (event.shiftKey && document.activeElement === focusables[0]) {
        event.preventDefault(); focusables[focusables.length - 1].focus();
      } else if (!event.shiftKey &&
        document.activeElement === focusables[focusables.length - 1]) {
        event.preventDefault(); focusables[0].focus();
      }
    };
    document.addEventListener('keydown',¶»§q«^