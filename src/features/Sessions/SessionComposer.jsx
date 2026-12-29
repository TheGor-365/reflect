import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUp, BookOpenCheck, LockKeyhole, Mic, MicOff } from 'lucide-react';
import SaveFeedback from '../../components/common/SaveFeedback';
import AnimatedRegion from '../../components/common/AnimatedRegion';
import ReflectContentIcon, { MODE_CAPTIONS } from '../../components/common/ReflectContentIcon';

/**
 * A bottom-of-chat multiline composer. All content remains controlled by the
 * parent; no hidden browser storage, external AI call, or Firestore write.
 */
const SessionComposer = ({
  value,
  focusRequest = 0,
  onChange,
  onSubmit,
  onToggleRecording,
  onSaveToDiary,
  diarySaveStatus = 'idle',
  isLoading = false,
  isRecording = false,
  error = '',
  aiAvailable = false,
  sendDisabled = false,
  privacyNoticeId,
  draftControls = null,
  modeSuggestion = null,
  onSuggestedSend,
  suspended = false
}) => {
  const textareaRef = useRef(null);
  const sendButtonRef = useRef(null);
  const [replyAttention, setReplyAttention] = useState(false);
  const supportsSpeech = typeof window !== 'undefined' && Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  const canSend = !suspended && aiAvailable && !isLoading && !sendDisabled &&
    diarySaveStatus !== 'saving' && Boolean(value.trim());
  const visibleSuggestion=canSend&&modeSuggestion&&onSuggestedSend?modeSuggestion:null;
  const lastSuggestion=useRef(null);
  if(visibleSuggestion)lastSuggestion.current=visibleSuggestion;
  const suggestion=lastSuggestion.current;
  const canSave = Boolean(onSaveToDiary) && Boolean(value.trim()) && diarySaveStatus !== 'saving' && !isLoading;

  // Reply is visibly actionable: focus and a brief non-blocking highlight.
  // No prompt copying, automatic send, or draft replacement.
  useEffect(() => {
    if (suspended || focusRequest <= 0 || isLoading || diarySaveStatus === 'saving') return;
    const field = textareaRef.current;
    // Focusing the fixed composer must not scroll an overflow:hidden chat
    // parent. scrollIntoView also scrolls ancestors, hiding the transcript.
    field?.focus({ preventScroll: true });
    setReplyAttention(true);
    const timer = window.setTimeout(() => setReplyAttention(false), 850);
    return () => window.clearTimeout(timer);
  }, [focusRequest, isLoading, diarySaveStatus, suspended]);

  useLayoutEffect(() => {
    const field = textareaRef.current;
    if (!field) return;
    field.style.height = 'auto';
    const contentHeight = field.scrollHeight;
    field.style.height = `${Math.min(248, Math.max(44, contentHeight))}px`;
    field.style.overflowY = contentHeight > 248 ? 'auto' : 'hidden';
  }, [value, suspended]);

  const handleKeyDown = (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      if (canSend) sendButtonRef.current?.click();
    }
  };

  return (
    <section className={`reflect-session-composer${replyAttention ? ' reflect-session-composer--reply-focus' : ''}`}
      aria-label="Поле ввода для сеанса">
      {!suspended && error && <p className="reflect-session-error" role="alert">{error}</p>}
      {!suspended && <SaveFeedback status={diarySaveStatus} />}
      <form className="reflect-session-composer-form" onSubmit={suspended ? event => event.preventDefault() : onSubmit}>
        {!suspended && <>
        <label className="sr-only" htmlFor="reflect-session-message">Сообщение для сеанса</label>
        <textarea
          id="reflect-session-message"
          ref={textareaRef}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={handleKeyDown}
          aria-describedby={privacyNoticeId
            ? `reflect-session-message-hint ${privacyNoticeId}`
            : 'reflect-session-message-hint'}
          placeholder="Опишите ситуацию, мысль или чувство…"
          rows={1}
          className="reflect-session-textarea"
          spellCheck={true}
          disabled={isLoading || diarySaveStatus === 'saving'}
        />
        <span id="reflect-session-message-hint" className="sr-only">
          {aiAvailable
            ? 'Enter — новая строка. Ctrl+Enter — отправить.'
            : 'ИИ пока недоступен. Отправка отключена; сохранить запись можно кнопкой В дневник.'}
        </span>
        <AnimatedRegion open={Boolean(visibleSuggestion)} className="reflect-mode-suggestion-region">
          {suggestion&&<div className="reflect-mode-suggestion">
            <ReflectContentIcon kind={suggestion.method} size={17}/>
            <div className="reflect-mode-suggestion-content">
              <p>{suggestion.reason} Возможно, лучше подойдёт «{MODE_CAPTIONS[suggestion.method]}».</p>
              <div className="reflect-mode-suggestion-actions">
                <button type="button" className="reflect-detail-source-link" disabled={!visibleSuggestion}
                  onClick={()=>visibleSuggestion&&onSuggestedSend(suggestion.method)}>
                  <ReflectContentIcon kind={suggestion.method} size={16}/><span>Сменить для ответа и отправить</span>
                </button>
                <button type="submit" className="reflect-detail-source-link" disabled={!visibleSuggestion}>
                  <ReflectContentIcon kind={suggestion.configuredMode} size={16}/><span>Оставить режим и отправить</span>
                </button>
              </div>
            </div>
          </div>}
        </AnimatedRegion>
        </>}
        <div className="reflect-session-composer-footer">
          <div className="reflect-session-composer-controls">
            {draftControls && (
              <details className="reflect-session-draft-settings">
                {!suspended && <summary title="Настройки защищённого черновика"
                  aria-label="Настройки защищённого черновика">
                  <LockKeyhole size={18} aria-hidden="true" />
                </summary>}
                <div className="reflect-session-draft-popover">{draftControls}</div>
              </details>
            )}
            {!suspended && onSaveToDiary && (
              <button type="button" onClick={onSaveToDiary} disabled={!canSave}
                className="reflect-session-save-note"
                aria-label="Сохранить текст в дневник"
                title="Сохранить текст в дневник">
                <BookOpenCheck size={18} aria-hidden="true" />
                <span>{diarySaveStatus === 'saving' ? 'Сохраняется…' : 'В дневник'}</span>
              </button>
            )}
            {!suspended && supportsSpeech && (
              <button type="button" onClick={onToggleRecording}
                className={`reflect-session-control reflect-session-record ${isRecording ? 'reflect-session-record--on' : ''}`}
                aria-label={isRecording ? 'Остановить диктовку' : 'Начать диктовку'}
                title={isRecording ? 'Остановить диктовку' : 'Начать диктовку'}
                disabled={diarySaveStatus === 'saving'}>
                {isRecording ? <MicOff size={20} aria-hidden="true" /> : <Mic size={20} aria-hidden="true" />}
              </button>
            )}
            {!suspended && <button type="submit" ref={sendButtonRef} disabled={!canSend}
              className="reflect-session-control reflect-session-send"
              aria-label="Отправить сообщение" title={aiAvailable ? 'Отправить сообщение' : 'ИИ пока недоступен'}>
              <ArrowUp size={22} aria-hidden="true" />
            </button>}
          </div>
        </div>
      </form>
    </section>
  );
};

export default SessionComposer;
