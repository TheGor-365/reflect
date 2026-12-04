# Feature register — initial evidence map (2026-12-04)
Update rows on evidence, do not conflate source with running deployment. States: specification; local candidate; published source; scoped CI; integrated browser; owner accepted; deployed exact SHA; public; commercial; actual paid. Multiple dimensions may differ. Historical baseline source observations refer to b14b60a4 unless indicated; changed evidence below reconciled on 2026-12-04 to c252fe576. No percentages.
| ID | Capability | Current evidence and next acceptance |
|---|---|---|
| F01 | Auth/account/recovery | App/useAuth, AccountAccess and AD6.6 candidate; profile setDoc admission published in 4193f111; App18/18 scoped PASS, exact-head CI closed (18 success/1 skip, AD5 24/24). Actual lifecycle integration and identity race open C1. |
| F02 | Diary/moods/timeline | Existing CRUD, useFirestore, diaryNotes/moods. ProtectedDraftControls admission published c252fe576; local 25/25 across 2 suites, CI closed 18 success/1 skip. Explicit facade only; journal/mood admission published in 4193f111; corrected ea27961a Diary19/19, both regressions fixed, App18/18 retained, aggregate 37/37; CI closed. Note edit/append admission published (commit with parent 4adf8426), 57/57 aggregate scoped tests, CI pending; actual native/browser persistence open. Preserve search/filter/export. |
| F03 | Dashboard/Mindspace | imported by App; verify actual browser and no regression |
| F04 | Sessions/library/composer/modes | existing source; rename admission published (parent 4adf8426), title-only semantics, local tests PASS, CI pending; verify session save/recover and mode semantics with real provider separately |
| F05 | Recommendations/goals | App, Recommendations, Goals, GoalSuggestions; #138/#139 same-turn question/stale eligibility defect; C2 full cycle; goal reflection admission published (parent 4adf8426), local tests PASS, CI pending. |
| F06 | SessionSchema/JourneyMap/Archive | existing source/history; browser verification and source links |
| F07 | Consent/context/AI budget | providerSessionContext/contextLevels, scoped CI; actual writer/Rules/runtime closure C1 |
| F08 | Owner export/recovery/delete | AD6.5c.2 published and CI closed e3628677 (18 success/1 skip, AD5 24/24). AD6.5c.3a exact three replacements published c252fe576, local 25/25; exact-head CI closed 18 success/1 skip, AD5 47399565287 24/24. No native/browser/runtime proof; journal/mood/profile admission published 4193f111, corrected Diary19/19 + prior App18/18, CI closed 18 success/1 skip, AD5 24/24; transaction writer slice b7a9dd10 local57/57 and exact seven-file publication (parent 4adf8426), CI pending; broader writers, Auth identity exclusion, actual cleanup/recovery/AD7/AD8 open. |
| F09 | Railway Grok API | deployment SHA 1c4c121, green service not product E2E; align runtime with source |
| F10 | Durable memory | ownerEventCatalog pure offline transform; persistence/retrieval/revocation C3 not verified |
| F11 | L0–L4 and preset engine | specification/presets SC-291–310; source inventory/reuse, actual engine C4 |
| F12 | Specialist workspace | product scope C5; implementation not established |
| F13 | Turbo Chat | product scope C6; integration not established |
| F14 | Entitlements/billing | earlier staging entitlement source, no lawful actual payment verified; C7 |
| F15 | UI design system | Midnight Aurora source tokens and shared components; ReflectionModal published (parent 4adf8426), ReflectDialog and existing semantic classes, local 2/2 PASS; actual 390/1440 dark/light, keyboard/reduced motion QA pending C1 |
| F16 | Commercial launch/mobile | paid public release not established; C8/C9 |
Source evidence: src/App.jsx, src/index.css, src/components, server/ai/contextLevels.cjs, server/ai/providerSessionContext.cjs, server/memory/ownerEventCatalog.cjs; PR140 and historical master. Expand only as work touches affected rows: source path/commit, tests, browser scenario, running release ID, defects, next action. Record local candidate content equivalence before marking recovered. No claim that register exhaustively proves every historical function.
