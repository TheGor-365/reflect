import React from 'react';
import SmoothDisclosure from '../../components/common/SmoothDisclosure';

// Preserve the composer's description target and privacy copy.
export default function SessionPrivacyDisclosure({contextEnabled=false}){
  return <SmoothDisclosure label="Приватность и сохранение" iconKind="privacy"
    triggerId="reflect-session-send-privacy" className="reflect-privacy-disclosure">
    <div className="reflect-privacy-disclosure-body">
      <p><strong>Передача в Grok</strong></p>
      <ul>
        <li>Отправляется текст поля ввода после вашего нажатия.</li>
        <li>{contextEnabled
          ? 'При продолжении добавляются выдержки текущего сеанса. Контекст можно отключить в настройках AI.'
          : 'Обычная отправка использует только новое сообщение, если контекст выключен. Настройки проверяются перед отправкой.'}</li>
        <li>Другие сеансы, профиль и дневник не добавляются автоматически.</li>
        <li>Вручную вставленные выдержки истории становятся частью сообщения.</li>
        <li>xAI может хранить API-запрос и ответ до 30 дней.</li>
      </ul>
      <p><strong>Сохранение</strong></p>
      <ul>
        <li>Диалог сохраняется автоматически.</li>
        <li>При ошибке записи повторный вызов Grok не выполняется.</li>
      </ul>
    </div>
  </SmoothDisclosure>;
}
