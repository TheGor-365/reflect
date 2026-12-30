# MVP_PROGRESS — product acceptance dashboard

Baseline 2026-12-30, evidence snapshot `1e6b8d017ff55654bdfac413da0c783026022085`. **Read-only observation of the single CURRENT queue, not a second plan.** Update evidence-backed status with meaningful delivery/handoff; do not start separate progress work. COMMERCIAL_MVP + ACCEPTANCE + AGENTS control scope and gates. First paid web MVP = required C1, essential C2, C8 and C7 paid gates; extended C2, C3–C6/C9 not counted. Free/limited release requires separate applicable decision, not automatic permission.

## Counting contract (same for every model)
- One stable ID per independently observable product acceptance criterion. **A** = accepted in stated scope with evidence; **Q** = implementation/technical or partial qualification, not full criterion acceptance; **O** = open/no evidence; **B** = blocked, reason in evidence. A earns 1, all others 0. Do not claim missing implementation merely from Q/O. Scoped staging A is not production, physical erasure or paid settlement.
- Block % = A / all its required points × 100; overall paid MVP % = all A / all required points × 100, rounded to nearest integer only for display. Also show numerator/denominator. Core/free-candidate progress excludes P12; this is not free launch approval. Each point equal by design, not hours, cost, probability, code coverage or a release guarantee. Baseline proposed measurement decomposition, not new requirements; stable denominator/IDs, change only for explicit scope decision (record old/new and why). No artificial subdivision, double credit or dropping blockers.
- A persists across chats/models, docs-only changes and unchanged acceptance boundaries. Never re-run accepted checks solely to refresh progress. Only affected boundary change, concrete regression or mandated candidate gate justifies relevant verification; reopen only a genuinely invalidated criterion with rationale. Historical success remains in RELEASE_MATRIX. A requires evidence appropriate to criterion (actual product interaction where required, not green CI or HTTP alone). No averaging away P0: unresolved applicable safety, production or payment gates mean NO-GO regardless of score.
- Last column points to already recorded proof/scope or unmet gate. C = [CURRENT evidence snapshot][C]; Fxx = original [FEATURE_REGISTER evidence snapshot](https://github.com/TheGor-365/reflect/blob/1e6b8d017ff55654bdfac413da0c783026022085/docs/release_control/FEATURE_REGISTER.md) row indicated below. For new A use exact RELEASE_MATRIX entry/immutable commit link, acceptance scope and date. Do not copy full logs. Baseline conservative from recorded evidence, not a new test run/live audit. Prior detailed requirements remain binding.

## Product blocks
- P01 — Вход и личный аккаунт (C1)
- P02 — Личный дневник (C1)
- P03 — Эмоции и хронология (C1/C2)
- P04 — Содержательный AI-диалог (C1/C2)
- P05 — Пять режимов и происхождение ответа (C1/C2)
- P06 — История, библиотека и возврат (C1/C2)
- P07 — Добровольные цели и результаты (C1/C2)
- P08 — Приватная библиотека и удаление сессий (C1-S3)
- P09 — Надёжность AI, квота и расчёты (C1-S4)
- P10 — Удаление аккаунта и данных (C1-ACCOUNT)
- P11 — Интерфейс и доступность (C1-RC)
- P12 — Оплата и подписка (C7 paid)
- P13 — Готовность к запуску (C1-RC/C8)

## Acceptance points (canonical counting data)

| ID | Observable outcome | State | Evidence / residual |
|---|---|---|---|
| P01.1 | Войти и увидеть собственную сохранённую историю в обычном и независимом клиенте | A | C |
| P01.2 | Отрицательные границы owner/Auth/App Check и восстановление аккаунта в фактически разрешённом scope | Q | F01,F07; C1-ACCOUNT |
| P02.1 | Создать запись и получить подтверждение сохранения | A | F02; hosted 08 Dec |
| P02.2 | Редактировать запись и видеть сохранённую версию и историю | A | F02; hosted 08 Dec |
| P02.3 | Добавить продолжение, вернуться к нему и увидеть связанную сохранённую запись | A | F02; hosted 08 Dec, primary-copy v3 |
| P03.1 | Сохранить настроение и восстановить его в живом цикле | Q | F02; SDK scope only |
| P03.2 | Просмотреть календарный период и воспринимаемую владельцем сводку настроений | A | F02,F15; owner visual scope 15–17 Dec |
| P03.3 | Корректная автоматическая хронология значимых событий на реально сохранённых источниках | Q | F02,F03; scoped source coverage |
| P04.1 | Получить полезное личное первое отражение без клинического обещания | A | F04; real opening 12 Dec, role separate P05 |
| P04.2 | Сохранить мысль вручную при AI-off | A | F04; hosted 08 Dec |
| P04.3 | Уточнить/исправить предпосылку, продолжить контекст и вернуться к полезному ответу | Q | F04; partial 14 Dec |
| P04.4 | Безопасное прояснение, обратная связь и кризисная/support маршрутизация в применимом сценарии | Q | AGENTS/ACCEPTANCE; no complete live acceptance cited |
| P05.1 | Продолжить диалог в выбранном вручную Reflection | A | F04; scoped live 14 Dec |
| P05.2 | Выбирать уместный Auto/manual mode, не подменять выбор, показывать причину | Q | F11; source and tests, live semantic open |
| P05.3 | Действительная неизменяемая AI-идентичность в сохранённом ответе, recovery и связанных экранах | Q | F04,F11; current residual |
| P06.1 | Увидеть сгруппированные сохранённые сессии и открыть их | A | F04; owner 15–17 Dec |
| P06.2 | Редактировать название и наблюдать изменение в другом клиенте без reload | A | C |
| P06.3 | Вернуться из сохранённой истории к источнику в Diary | A | C |
| P06.4 | Архивировать и восстановить без нарушения связи и доступа | Q | F06; existing scoped implementation |
| P06.5 | Dashboard/Mindspace/Journey показывают верные фактические источники и ссылки | Q | F03,F06; hosted residual |
| P07.1 | Увидеть предложение цели и возможность отказаться/принять | A | F05; live 10–11 Dec, placement only |
| P07.2 | Создать связанную с сессией цель | A | F05; owner scoped acceptance 29ccf65 |
| P07.3 | Получить обоснованное AI-предложение и корректируемый результат | Q | F05; live instructor residual |
| P07.4 | Сохранить прогресс, вернуться к цели и проверить follow-up/source provenance | Q | F05; synthetic scope |
| P08.1 | Видеть согласованную собственную библиотеку в двух контекстах (без утверждения независимого reload) | A | C; Chrome/Incognito |
| P08.2 | Получить ограниченный JSON-экспорт своей сессии/первичной копии | A | C,F08 |
| P08.3 | Удалить известную synthetic сессию: исчезновение в обоих контекстах, обычный reload, root absent | A | C; scoped visible removal, not erasure |
| P08.4 | Довести исправленный writer/draft/error/delete disposition c1ac4c09 до точного staging и живого результата | Q | C; candidate CI/Cloud Shell PASS, cutover pending |
| P08.5 | Реально подтвердить source-bound отзыв consent и исключение неразрешённого доступа/egress | Q | C; scoped demo+backend publication only |
| P08.6 | Офлайн/reconnect, durable deletion status и отсутствие resurrection на затронутой границе | Q | C; actual hosted residual |
| P08.7 | Проверить bounded cleanup, unknown descendants, operator retry/compaction или согласованную fail-closed изоляцию | Q | C; not physical erasure proof |
| P09.1 | Видеть разрешённый free attempt-status/recovery для существующей записи | A | C,F14; free HTTP 200, not settlement |
| P09.2 | Реальный таймаут/unknown outcome и достоверный receipt/ledger/settlement | Q | C; R01/R02 settlement unverified |
| P09.3 | Безопасное восстановление/retry без дублирования вызова | Q | C,F09; synthetic proof scope |
| P09.4 | Бюджет, ограничение расходов и честное error/recovery UX на реально включённых маршрутах | Q | C,F09; C1-S4 |
| P10.1 | Явное авторизованное удаление и durable operation state без AI/entitlement/payment | Q | C,F08; demo SDK only |
| P10.2 | Завершение или честная ограниченная disposition всех обязательных данных и accounting/provider boundaries | Q | C,F08 |
| P10.3 | Reload/offline/multi-tab recovery без resurrection | Q | C; hosted residual |
| P11.1 | Базовая responsive dark/light, focus, reduced-motion и принятые scoped UI компоненты | A | F15; accepted scoped browser/owner proof |
| P11.2 | Затронутые двусторонняя motion, семантические заголовки/ссылки, inline rename и фактическая provenance | Q | C,F15; affected RC residual |
| P12.1 | Одобренный законный checkout/invoice и реальная оплаченная транзакция | O | F14; not established |
| P12.2 | Реальный коммерческий entitlement с истечением/отзывом и независимыми правами на данные | Q | F14; staging-only marker |
| P12.3 | Сверка оплаты, settlement, доступный payout и обязательные refund/support условия | O | F14; not established |
| P13.1 | Точный квалифицированный RC, совместимые конфигурация/Rules/runtime и полный применимый финальный регресс | Q | C; earlier candidates not final RC |
| P13.2 | Рабочие backup/restore для реальных данных, мониторинг, rollback/изоляция при отказе | Q | C; prototype waiver not real-user waiver |
| P13.3 | Явно разрешённый production scope и полный содержательный пользовательский цикл в нём | O | C; no production claim |

## Required three tables per delivery iteration (also on blocked/handoff)
Compute from this file at actual HEAD plus newly verified evidence persisted in same checkpoint. No separately maintained totals or duplicate plan.
1. **Готовые блоки**: ID, product, accepted/total, %. Include fully accepted blocks only; if none say so. Specific A points in unfinished blocks count in overall, not as ready blocks.
2. **Текущий продуктовый блок**: ID, each criterion, A/Q/O/B, concise evidence or residual; accepted/total and %. Map CURRENT NEXT to relevant P IDs; show only active block(s), not invent work.
3. **Осталось до MVP**: every unfinished block ID, accepted/total, % and next unresolved outcome (not scheduling); aggregate paid MVP and core progress, delta since previous persisted checkpoint (if known), explicit commercial GO/NO-GO with actual blockers. Keep rows compact. If no progress changed, say 0 delta; no artificial advancement or repetitive commits. 
No new testing or publication merely to produce tables. On docs-only checkpoint no runtime change. Carry exact evidence forward, report independently what is not verified.

[C]: https://github.com/TheGor-365/reflect/blob/1e6b8d017ff55654bdfac413da0c783026022085/docs/release_control/CURRENT.md
- [F01](https://github.com/TheGor-365/reflect/blob/1e6b8d017ff55654bdfac413da0c783026022085/docs/release_control/FEATURE_REGISTER.md#L7)
- [F02](https://github.com/TheGor-365/reflect/blob/1e6b8d017ff55654bdfac413da0c783026022085/docs/release_control/FEATURE_REGISTER.md#L8)
- [F03](https://github.com/TheGor-365/reflect/blob/1e6b8d017ff55654bdfac413da0c783026022085/docs/release_control/FEATURE_REGISTER.md#L9)
- [F04](https://github.com/TheGor-365/reflect/blob/1e6b8d017ff55654bdfac413da0c783026022085/docs/release_control/FEATURE_REGISTER.md#L10)
- [F05](https://github.com/TheGor-365/reflect/blob/1e6b8d017ff55654bdfac413da0c783026022085/docs/release_control/FEATURE_REGISTER.md#L11)
- [F06](https://github.com/TheGor-365/reflect/blob/1e6b8d017ff55654bdfac413da0c783026022085/docs/release_control/FEATURE_REGISTER.md#L12)
- [F07](https://github.com/TheGor-365/reflect/blob/1e6b8d017ff55654bdfac413da0c783026022085/docs/release_control/FEATURE_REGISTER.md#L13)
- [F08](https://github.com/TheGor-365/reflect/blob/1e6b8d017ff55654bdfac413da0c783026022085/docs/release_control/FEATURE_REGISTER.md#L14)
- [F09](https://github.com/TheGor-365/reflect/blob/1e6b8d017ff55654bdfac413da0c783026022085/docs/release_control/FEATURE_REGISTER.md#L15)
- [F10](https://github.com/TheGor-365/reflect/blob/1e6b8d017ff55654bdfac413da0c783026022085/docs/release_control/FEATURE_REGISTER.md#L16)
- [F11](https://github.com/TheGor-365/reflect/blob/1e6b8d017ff55654bdfac413da0c783026022085/docs/release_control/FEATURE_REGISTER.md#L17)
- [F12](https://github.com/TheGor-365/reflect/blob/1e6b8d017ff55654bdfac413da0c783026022085/docs/release_control/FEATURE_REGISTER.md#L18)
- [F13](https://github.com/TheGor-365/reflect/blob/1e6b8d017ff55654bdfac413da0c783026022085/docs/release_control/FEATURE_REGISTER.md#L19)
- [F14](https://github.com/TheGor-365/reflect/blob/1e6b8d017ff55654bdfac413da0c783026022085/docs/release_control/FEATURE_REGISTER.md#L20)
- [F15](https://github.com/TheGor-365/reflect/blob/1e6b8d017ff55654bdfac413da0c783026022085/docs/release_control/FEATURE_REGISTER.md#L21)
- [F16](https://github.com/TheGor-365/reflect/blob/1e6b8d017ff55654bdfac413da0c783026022085/docs/release_control/FEATURE_REGISTER.md#L22)
