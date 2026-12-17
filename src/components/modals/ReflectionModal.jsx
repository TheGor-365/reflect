import React, { useState, useRef, useEffect } from 'react';
import { Mic, MicOff } from 'lucide-react';
import ReflectDialog from './ReflectDialog';

const ReflectionModal = ({ entry, onSave, onCancel }) => {
  const [text, setText] = useState('');
  const [isRecording, setIsRecording] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const recognitionRef = useRef(null);
  const busyRef = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const recognition = recognitionRef.current;
      if (recognition) {
        recognition.onresult = null; recognition.onend = null; recognition.onerror = null;
        try { recognition.abort(); } catch { /* already stopped */ }
      }
    };
  }, []);
  const handleToggleRecording = () => {
    if (busyRef.current) return;
    if (isRecording) { recognitionRef.current?.stop(); return; }
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setError('Ваш браузер не поддерживает распознавание речи.');
      return;
    }
    const recognition = new SpeechRecognition();
    recognitionRef.current = recognition;
    recognition.lang = 'ru-RU';
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.onresult = event => {
      if (!mounted.current || busyRef.current || recognitionRef.current !== recognition) return;
      let transcript = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        if (event.results[i].isFinal) transcript += event.results[i][0].transcript;
      }
      setText(prev => prev + transcript);
    };
    recognition.onend = () => {
      if (mounted.current && recognitionRef.current === recognition) setIsRecording(false);
    };
    recognition.onerror = () => {
      if (mounted.current && recognitionRef.current === recognition) {
        setIsRecording(false); setError('Не удалось распознать речь. Текст сохранён в форме.');
      }
    };
    try { recognition.start(); setError(''); setIsRecording(true); }
    catch { setError('Не удалось начать запись речи.'); }
  };
  const save = async event => {
    event.preventDefault();
    if (busyRef.current || !text.trim() || isRecording) return;
    busyRef.current = true;
    setSaving(true); setError('');
    try { await onSave(text); }
    catch {
      if (mounted.current) setError('Сохранение не подтверждено. Текст остался в форме.');
    } finally {
      busyRef.current = false;
      if (mounted.current) setSaving(false);
    }
  };
  const title = entry?.data?.text || entry?.data?.title || 'Запись';
  return (
    <ReflectDialog title="Дополнить запись" onClose={onCancel} closeDisabled={saving}
      footer={<>
        <button type="button" className="reflect-dialog-button reflect-dialog-button--quiet"
          onClick={onCancel} disabled={saving}>Отмена</button>
        <button type="submit" form="reflect-reflection-form"
          className="reflect-dialog-button reflect-dialog-button--primary"
          disabled={saving || isRecording || !text.trim()}>{saving ? 'Сохраняется…' : 'Сохранить'}</button>
      </>}>
      <form id="reflect-reflection-form" className="reflect-goal-feedback-form" onSubmit={save}>
        <p>Запись: <strong>{title}</strong></p>
        <label className="reflect-goal-feedback-comment">
          Дополнение
          <textarea rows={8} value={text} disabled={saving}
            onChange={e=>setText(e.target.value)} placeholder="Опишите свои мысли и чувства..."/>
        </label>
        <button type="button" className="reflect-dialog-button reflect-dialog-button--quiet"
          disabled={saving} onClick={handleToggleRecording}>
          {isRecording ? <MicOff size={18} aria-hidden="true"/> : <Mic size={18} aria-hidden="true"/>}
          {isRecording ? 'Остановить' : 'Записать аудио'}
        </button>
        {error && <p className="reflect-dialog-error" role="alert">{error}</p>}
      </form>
    </ReflectDialog>
  );
};
export default ReflectionModal;
