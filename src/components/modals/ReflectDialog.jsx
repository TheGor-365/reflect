import React, { useEffect, useId } from 'react';
import { X } from 'lucide-react';

import useDialogFocus from './useDialogFocus';

/** Theme-aware, accessible modal shell for owner-facing Reflect dialogs. */
export default function ReflectDialog({
  title, children, footer = null, onClose, size = 'compact', closeDisabled = false
}) {
  const titleId = useId();
  const panelRef = useDialogFocus({onEscape: closeDisabled ? undefined : onClose});
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previousOverflow; };
  }, []);

  return (
    <div className="reflect-dialog-overlay">
      <section role="dialog" aria-modal="true" aria-labelledby={titleId}
        tabIndex={-1} ref={panelRef}
        className={`reflect-dialog reflect-dialog--${size}`}>
        <header className="reflect-dialog-header">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="reflect-dialog-close"
            onClick={onClose} disabled={closeDisabled} aria-label="Закрыть окно">
            <X size={19} aria-hidden="true" />
          </button>
        </header>
        <div className="reflect-dialog-body">{children}</div>
        {footer && <footer className="reflect-dialog-footer">{footer}</footer>}
      </section>
    </div>
  );
}
