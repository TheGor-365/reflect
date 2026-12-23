# Historical source recovery — scoped evidence, 2026-12-23

This is an evidence artifact, not another active backlog. Baseline `d2792ee64a06ac7ca1edd25a24ea9a5985898560` (tree `050b1484d0c72a259273ea5f76dead229865518a`). Previous owner private local backup and GitHub archival are in RELEASE_MATRIX; no repeat inventory. Actual remote analysis performed with GitHub connector: fetch branch tip + merge base + recursive Git trees at actual per-branch merge bases, tips and main; compare blob/mode at each changed path. 24 divergent tips, 559 branch/path delta entries (445 distinct paths). 17 exact same, 451 base-unchanged at main / tip-only, 91 independently changed across all categories (see exact JSON counts below; multiple branches can touch same path). **Path-level differences do NOT prove missing functions.** No branch merge, new development ref, deletion, force or runtime release.

## Exact structural comparison
Definitions: same = main equals tip at this path; base-unchanged = main equals common base (including absent), tip differed; different = all differ. Git compare may cap its file list, so this inventory used recursive Git tree objects, not a capped list. Git trees not truncated. Exact [machine-readable per-path blob/mode list](reflect-branch-delta-d2792ee.json).

| Branch (exact tip link) | Base | Ahead/behind | Paths | Same | Base-unchanged | Different | Non-exact runtime |
|---|---|---:|---:|---:|---:|---:|---:|
| [docs/reflect-live-roadmap-2026-11-21](https://github.com/TheGor-365/reflect/tree/9a3f1644726a6b955a736f12cf3ec0e8bae9fdd5) | 5bce3da0 | 1054/1327 | 324 | 0 | 319 | 5 | 2 |
| [docs/reflect-v1-execution-roadmap-2026-11-12](https://github.com/TheGor-365/reflect/tree/cb320b42b8b6c6bd547eac4a76f23f8bf45b5b53) | bef748fe | 1/1762 | 1 | 0 | 1 | 0 | 0 |
| [feat/reflect-m6a-goal-evidence-gate-2026-11-15](https://github.com/TheGor-365/reflect/tree/03503089729430822f670184fc5fb1712385545d) | 5bce3da0 | 8/1327 | 7 | 2 | 0 | 5 | 2 |
| [feat/reflect-m8a-diary-return-projections-2026-11-16](https://github.com/TheGor-365/reflect/tree/d0c799178186ddfb503021a02be1ae3fa564839f) | eaf66f70 | 5/1232 | 5 | 0 | 1 | 4 | 2 |
| [feat/reflect-product04-evidence-journey-map-2026-11-12](https://github.com/TheGor-365/reflect/tree/424eb7190b5ea1301cbdbb53d5ba5177bfc3a558) | 06a53d15 | 14/1718 | 12 | 0 | 2 | 10 | 9 |
| [feat/reflect-product05a-factual-dashboard-2026-11-12](https://github.com/TheGor-365/reflect/tree/e68579788ef0f574eb80919ad424407f041aa5ab) | 06a53d15 | 27/1718 | 22 | 0 | 3 | 19 | 15 |
| [feat/reflect-rc05-feedback-recommendations-mindspace-zones-2026-11-15](https://github.com/TheGor-365/reflect/tree/1b207a175ae3db8785be5c23781bacbd77b0dc01) | ea22eebe | 29/1470 | 19 | 0 | 4 | 15 | 12 |
| [feat/reflect-ux-r5-hypothesis-statistics-2026-11-16](https://github.com/TheGor-365/reflect/tree/ab8348f762ac0a1e5497fbecddfc972783836393) | ff3bb644 | 1/1207 | 1 | 1 | 0 | 0 | 0 |
| [feat/reflect-ux-r6-motion-copy-2026-11-16](https://github.com/TheGor-365/reflect/tree/dcd01c65e05e02a780d75c6dc2420353b7b02c19) | a6ca72d4 | 2/1192 | 2 | 0 | 0 | 2 | 0 |
| [fix/reflect-railway-r1-persona-complete-sentences-2026-11-17](https://github.com/TheGor-365/reflect/tree/6f8474ec19438d8ec7b07de4800bd55e0ad577cc) | 5bce3da0 | 4/1327 | 3 | 0 | 0 | 3 | 1 |
| [ops/reflect-r25-owner-hosting-script-2026-11-14](https://github.com/TheGor-365/reflect/tree/494973e99f659cacada025ec1b13d681fac572e2) | ea22eebe | 2/1470 | 1 | 0 | 1 | 0 | 0 |
| [release/reflect-ad6-5c-3-ui-2026-12-15](https://github.com/TheGor-365/reflect/tree/d2586a8f781de517ff6739bc09af20b698ef8f76) | 6f0c3719 | 5/134 | 24 | 10 | 6 | 8 | 5 |
| [release/reflect-railway-r1-staging-2026-11-17](https://github.com/TheGor-365/reflect/tree/81ceda1a92268317ed56c54c4912eacd8ffe57b5) | 5bce3da0 | 6/1327 | 5 | 0 | 2 | 3 | 1 |
| [release/reflect-railway-r2-recovery-staging-2026-11-17](https://github.com/TheGor-365/reflect/tree/1c4c121e0e449f1a9360e4fb4588dcf58352e699) | 5bce3da0 | 11/1327 | 9 | 0 | 4 | 5 | 2 |
| [release/reflect-session-privacy-motion-2026-12-14](https://github.com/TheGor-365/reflect/tree/b0a4b6218a5989ff50d0ea4a0b5479823f6c23bf) | 6f0c3719 | 2/134 | 11 | 4 | 4 | 3 | 2 |
| [test/reflect-ai01k-gate5-jack-fixture-prep-2026-11-12](https://github.com/TheGor-365/reflect/tree/9fdaca54ca050edb5c439b54145acf09fac31d06) | bef748fe | 12/1762 | 5 | 0 | 3 | 2 | 2 |
| [work/reflect-2-baseline-2026-11-04](https://github.com/TheGor-365/reflect/tree/d252d93bae16025fc354b893ed2479ed283af2d5) | b3a72c24 | 32/2545 | 4 | 0 | 4 | 0 | 0 |
| [work/reflect-ai01a-context-and-memory-contract-2026-11-10](https://github.com/TheGor-365/reflect/tree/31bab6bdcb9f2daa15ea927b843f9ccd5ff2edca) | fd45efab | 1/1916 | 1 | 0 | 1 | 0 | 0 |
| [work/reflect-ai01a-pure-context-gates-2026-11-10](https://github.com/TheGor-365/reflect/tree/06bd335e0a811da994702dd2b2828aa31ff6bc16) | fd45efab | 13/1916 | 11 | 0 | 10 | 1 | 5 |
| [work/reflect-ai01b-recommendation-readiness-2026-11-10](https://github.com/TheGor-365/reflect/tree/4332b1c73589ed8d48f288e04fd681079516152f) | fd45efab | 18/1916 | 14 | 0 | 13 | 1 | 6 |
| [work/reflect-ai01b2-server-settings-and-grants-2026-11-10](https://github.com/TheGor-365/reflect/tree/21852701bd616ad2f4b6d55336c28347eb8d4553) | fd45efab | 22/1916 | 17 | 0 | 16 | 1 | 8 |
| [work/reflect-ai01b3-consent-firestore-rules-2026-11-10](https://github.com/TheGor-365/reflect/tree/26d5ce87a865e4fa34fdab667abe1cfc17a9de35) | fd45efab | 26/1916 | 21 | 0 | 19 | 2 | 8 |
| [work/reflect-ai01b4-consented-evidence-2026-11-10](https://github.com/TheGor-365/reflect/tree/04c0d67ae98840589e32df46b1cf98e0529b8937) | fd45efab | 30/1916 | 24 | 0 | 22 | 2 | 9 |
| [work/reflect-readonly-backup-2026-11-04](https://github.com/TheGor-365/reflect/tree/c3ee6419b42afa565c3b2fceba144a85f20b463f) | b3a72c24 | 31/2545 | 16 | 0 | 16 | 0 | 0 |

Category/status totals: runtime 8 same, 41 base-unchanged, 50 different; tests 9 same, 45 base-unchanged, 34 different; docs 352 base-unchanged; CI 6 base-unchanged, 2 different; config/other 7 base-unchanged, 5 different. These are 91 non-exact runtime entries across 42 distinct paths: 13 base-unchanged and 29 independently changed paths.

## First semantic review — 13 base-unchanged runtime paths
Source reads at the most recent cumulative historical tip per path, compared with actual current implementations. Reviewed dispositions prohibit wholesale restoration, not a claim of complete functional equivalence or runtime acceptance. Preserve all source links, reuse guarded current code. Further optional feature design is not mandatory before first release.

| Historical source | Current evidence / disposition |
|---|---|
| `server/ai/aiSettingsPolicy.cjs` | Old pure v1 preferences parser explicitly not wired, permissions false; current `server/ai/interactionContract.cjs` normalizes versioned effective settings, `sessionMemory.cjs` reads scoped preferences, current AISettings UI. Superseded parser; do not restore narrower old fields or default policy. |
| `server/ai/contextGrantPolicy.cjs` | Old pure multi-kind scope allowlist, unused; current `server/privacy/contextConsent.cjs` server-owned active scoped grant and `sessionMemory.cjs` validates private grant/current-session distinction. Preserve existing strict current-session boundary; broader selected sources are later scoped C3/C4, not safe to restore now. |
| `server/ai/contextSelector.cjs` | Old multi-kind pure bounded selection; current `server/ai/sessionMemory.cjs` has bounded ordinary selection and digest, `contextLevels.cjs` versioned windows. Broad archive/diary/body selection not first-release requirement; defer to explicitly authorized C3, do not revive. |
| `server/ai/ownerContextAccess.cjs` | Old provisional private owner settings/grants loader; current `contextConsent.cjs` and `sessionMemory.cjs` private grant+current source/account recheck. Superseded for current scope, additional grants not proven equivalent; defer cross-source expansion. |
| `server/ai/ownerEvidenceReader.cjs` | Old multi-kind document read/materialization prototype; current `ownerEvidenceV2.cjs` validates owner-confirmed source turns; `sessionMemory.cjs` owner/source target. Broader read potential belongs to C3, not a missing first-release capability; no raw cross-source read. |
| `server/ai/preflightRouter.cjs` | Historical pure proposal, no Auth/App Check or quota implementation; has trivial one-word/no-history local clarification/machine-noise logic. Current `interactionContract.cjs` preflight, `policy.cjs` validation/footprint/quota, `hostedBudget.cjs` protected budget. Keep current semantics; no old duplicate router or filtering emotional expression. |
| `server/ai/recommendationReadiness.cjs` | Historical four-dimension coverage percentage, not runtime-wired; current `interactionEvidenceV2.cjs` four-slot owner-confirmed server readiness, `ownerEvidenceV2.cjs`, recommendation gate/decision surfaces. Old rigid 100% coverage is not correctness; superseded for current scope. |
| `server/ai/sourceReferenceValidator.cjs` | Old pure generic proposal whitelist, not live; current `interactionContract.cjs` recommendation eligibility and structured response validation, `interactionEvidenceV2.cjs` and scoped source refs. Keep current canonical proposal/receipt; C3 extension requires specific consent/checks. |
| `server/ai/tokenBudgetPlanner.cjs` | Old estimates only, using byte approximation+fixed instruction reserve; current `policy.cjs` assembled footprint and ordinary capacity, `sessionMemory.cjs` fitOrdinarySelection, `hostedBudget.cjs` durable monetary policy. Superseded; no older second budget planner. |
| `src/api/stagingGate5Fixture.js` | Old owner-only Gate5 synthetic fixture writer; no customer capability. Current stagingPreviewGate5Audit/qualified synthetic test profile. Historical diagnostic only; no fixture-writing runtime restoration. |
| `src/features/Diary/DiaryKindSwitcher.jsx` | Exact source comparison: same labels, keys and controls; Compass→Lightbulb icon only in current version. Equivalent capability, preserve current icon system. |
| `src/components/RecommendationMark.jsx` | Old static Compass+AI recommendation marker. Current diary filter uses Lightbulb; current shared semantic/provenance contract is binding. No old isolated marker restoration. Verify actual cross-view icon/text only in already scheduled affected C1-RC visual scope, not a new gate. |
| `src/features/SessionSchema/journeyGraph.js` | Historical buildJourneyGraph/filter/layout; current `journeyModel.js` projectJourney/filterJourney/journeyFacts/journeyCoverage/layoutJourney with existing JourneyMap. Superseded model architecture, do not add another graph engine. Verify valuable historical UX differences through 29-path review, not a claim of exact view equivalence. |

Source-reading limits: reviewed historical file contents and current counterpart declarations/contracts, no test or runtime execution; no new P0 acceptance. Different content/path status still requires semantic review of current vs historical behavior if material.

## Remaining bounded recovery inputs
These 29 existing paths diverged independently. Compare unique old blobs (not each repeated branch), prioritize backend and current-release UI; inspect changed related tests/config/CI only for useful deltas. Actual file/blobs and origins are in JSON. No wholesale copy. Scope evidence below, ordering only in CURRENT.
- `server/ai/interactionContract.cjs`
- `server/railway/index.cjs`
- `src/App.jsx`
- `src/components/layout/Header.jsx`
- `src/components/layout/MobileDock.jsx`
- `src/components/layout/Sidebar.jsx`
- `src/features/AISettings/StagingPreviewGate5AuditPanel.jsx`
- `src/features/Dashboard/Dashboard.jsx`
- `src/features/Dashboard/dashboardModel.js`
- `src/features/Diary/Diary.jsx`
- `src/features/Diary/DiaryNarrativeCard.jsx`
- `src/features/Diary/diaryTimeline.ts`
- `src/features/Goals/Goals.jsx`
- `src/features/Mindspace/Mindspace.jsx`
- `src/features/Mindspace/mindspace.css`
- `src/features/Mindspace/mindspaceModel.js`
- `src/features/Mindspace/mindspaceZones.js`
- `src/features/Recommendations/Recommendations.jsx`
- `src/features/SessionSchema/JourneyMap.jsx`
- `src/features/SessionSchema/SessionSchema.jsx`
- `src/features/Sessions/ChatMessage.jsx`
- `src/features/Sessions/InteractionResult.jsx`
- `src/features/Sessions/SessionLibrary.jsx`
- `src/features/Sessions/SessionModePicker.jsx`
- `src/features/Sessions/SessionReturnCheckIn.jsx`
- `src/features/Sessions/Sessions.jsx`
- `src/features/Sessions/recommendationDecisions.js`
- `src/index.css`
- `src/navigation/tabRoute.js`

Local owner evidence (earlier verified comparison against integration baseline, not this new main): `reflect-r10-railway-review` 108 absent/3 different/3 identical; `reflect-r9-2-workflow` 14 absent/59 different/40 identical. Preserve private archive; the remote mirror recovered all local ref objects, but dirty file contents not available remotely. Compare unresolved actual dirty source/test deltas only with current equivalents, no repeated full backup or filesystem listing; request sanitized exact narrowly scoped diff from owner only when unavoidable. Prior technical proof, full original documentation and archive verification retained in RELEASE_MATRIX and pinned previous CURRENT.

Railway connector readback: SUCCESS f48289ef-3acb-41a9-9d62-e998aa1341f5, source 30abb194995a9b4a7911bb494c5c1e5d3419879c; GitHub compare to baseline d2792ee64a06ac7ca1edd25a24ea9a5985898560 ahead, 43 paths changed, none under server, Functions, Railway, Firebase or Rules/config. Prior exact 94/94 non-dev dependency equivalence and Hosting deployment of frontend ba70791c already accepted. No new backend delta proven or deployed by this stage. Actual staging split remains as CURRENT records; production not approved. 

## Second semantic review — remaining 29 divergent runtime paths, 2026-12-23
Read 100 exact tip/base/main blobs for 39 distinct historical versions of these 29 paths; blob IDs verified by connector. Normalized added-line comparison was a triage aid, not proof of full semantic equivalence. Eight historical deltas' substantive added lines are already present verbatim; related current contracts inspected. See table below for dispositions. No restoration of superseded source/guards.

| Paths | Disposition |
| --- | --- |
| server/ai/interactionContract.cjs, server/railway/index.cjs | Historical complete-sentence contract lines already present; old separate recovery handler replaced by createRailwayReplyHandlers with shared ledger, account-fenced no-legacy-fallback, separate status/recovery routes, explicit unavailable on missing handler, final delivery admission and existing tests. No missing current backend feature identified; do not restore old composition. |
| Sessions/InteractionResult.jsx, recommendationDecisions.js | M6 goal evidence gate lines already present; RC05 review forms/grades, save errors, owner comment, approval and source context now integrated in current handler/model and more complete UI; no old second recommendation implementation. |
| Diary/DiaryNarrativeCard.jsx, diaryTimeline.ts | Current projection handles returnCheckIns, owner-authored history, next step, session provenance, goal review and semantic titles; preserve modern canonical timeline not older copied cards. |
| App.jsx, Goals/Goals.jsx, Sessions/ChatMessage.jsx, Sessions/SessionReturnCheckIn.jsx, Sessions/Sessions.jsx | Current owner-loaded navigation, stable turn/goal identity, focus and scoped owner return intent supersede index-based links; exact saved return observation previously linked only to session. Recovered via current stable return ID, unique owner-loaded check, guarded return panel focus, stale/legacy fallback without invented links. No write or AI call on navigation. |
| SessionSchema/SessionSchema.jsx, JourneyMap.jsx | Current projectJourney, filters, facts/coverage and source navigation replace historical graph. Adapt return source in current journeyModel, do not resurrect parallel journeyGraph or index links. |
| layout/Header.jsx, MobileDock.jsx, Sidebar.jsx, navigation/tabRoute.js | Dashboard route already present, canonical current label “Главная”, existing six-item dock, quick switcher, history and links; retain accepted design. |
| Dashboard/Dashboard.jsx, dashboardModel.js | Current factual UTC projection, archived-session/goal filtering, date windows, source links, recommendation state and all-time steps preserve prior feature architecture. Historical dated mood counts actually missing; recovered in existing snapshot, existing owner mood subscription, period chart and empty-state logic. Exclude missing/future/out-of-window/archived/empty/duplicate mood IDs. No new data access, writes, AI, psychological evaluation or score. Exact return links reused in Dashboard; existing session fallback preserved. |
| Diary/Diary.jsx | More complete current source/navigation and projection; Dec 15 delta already present. Historical empty-only recommendations text not restored; follow current source/decision contracts. |
| Mindspace/Mindspace.jsx, mindspace.css, mindspaceModel.js, mindspaceZones.js | Current owner-confirmable zones/artifact links/operations and present layout supersede earlier keyword-only sector inference; do not overwrite owner categories or restore obsolete styles. |
| Recommendations/Recommendations.jsx | Current source-linked inbox, review/decision and archive controls with actual identity; shared labels/icons instead of isolated historical Compass marker. |
| Sessions/SessionLibrary.jsx, SessionModePicker.jsx, index.css | Dec 14–15 release/privacy/motion deltas already present; earlier styles are for obsolete components, do not overwrite accepted design. Existing metric grid adapted to fit four factual metrics. |
| AISettings/StagingPreviewGate5AuditPanel.jsx | Historical fixture-write and entitlement test was staging-only. Current read-only audit checks exact existing fixture and owner-scoped grant; do not reintroduce fixture creation in customer runtime. |

**Committed local bases:** 1c4c121e0e449f1a9360e4fb4588dcf58352e699 equals audited release/reflect-railway-r2-recovery-staging tip; 6f20f8b31f91729b569f1c4d8a0465e865385811 is ancestor of main (ahead 0); d2586a8f and b0a4b621 exact audited release tips. Thus no separately missing *committed* local changes at these four tips. Actual uncommitted local files remain inaccessible to connector and not semantically cleared. Need narrowly scoped dirty-vs-own-HEAD, not old working tree vs newer main. Preserve original source and backups; no bulk upload.

**Config/CI/backup:** old R1/R2/manual Hosting and staging consent workflows tied to historical branch/old profiles, current path-filtered main and guarded staging/transport release replace them; package additions from old unused AI prototype not ported. Historical backup tooling under work/reflect-readonly-backup-2026-11-04 has valuable REST typed JSONL archive, identity reconciliation and strictly demo emulator restore/no overwrite preflight. It pins old project reflect-8fdc8 and old schema; no real credentials or archive read. Retain as source for existing C1-RC real-user backup/restore requirement; cannot treat old scope as current cloud backup, cannot run export/restore or activate obsolete emulator Rules blindly. All historical refs remain retained.

**Recovered candidate (not yet accepted/deployed):** Dashboard mood + stable return source links in existing App/Journey/Sessions, with affected model, UI and App tests. Local isolated Node 24 smoke on exact modified model + actual imported project module dependencies: DASHBOARD_MOOD_SOURCE_SMOKE=PASS (13 assertions); JOURNEY_RETURN_SOURCE_SMOKE=PASS (4 assertions). This is not full locked Node 22/Vitest/visual acceptance; exact main CI and current staging artifact qualification remain required. Server/Rules/dependencies unchanged; no Railway redeploy solely for frontend. No new production or real-data operation.


## Local dirty recovery — owner-supplied report, 2026-12-23

Actual report base `8521fff76e927655cb492d2a0bad77554dfc7e30` and the two known local heads 1c4c121e and 6f20f8b3. 187 dirty path/blob entries: 111/76 per worktree. 147 owner-supplied text sources verified byte-for-byte against Git blob SHA-1, with 7 duplicate blobs; the additional withheld CSS blob 5b493f76441920b2df13bd206174e2d93d19f3b8 recovered from GitHub and independently verified, making 148 actual source versions (141 distinct). 65 sources have a current main path; 83 are absent (76 distinct source blobs). Retrieved 129 exact main/own-HEAD/current counterpart files via connector, including source tests, with independent byte hash validation; three exact CSS blobs fetched separately. All 187 paths and hashes, category dispositions and exact report digest: [local inventory](reflect-local-delta-8521fff7.json). **39 documentation/emulator configuration paths are metadata-only**; remote exact blob retrieval did not yield content. Previous private archive remains the preservation source; do not upload unknown files, do not assert they were merged or semantically verified.

- Frontend: compared 62 main-present UI/source/test/Rules paths against own historical HEAD and current equivalent (including CSS); same/newer archive lifecycle, feedback transactions, owner mutation scopes, memory source server-read fences, recommendation/goal gates, source history and export/recovery guards retained. Local CSS added 181 lines; only 3 absent verbatim, all old session-library link/trigger geometry superseded by current design. No outdated UI restoration, no weakening of owner boundary. Line matching is triage, not proof of all interactions.
- Historical memory-attestation route and supporting quota/attestor tests: old /v1/privacy/memory-attest is separate default-off staging-only proof; *not* a current public endpoint, provider permission or finished durable memory. Existing current projection/source resolver/attestation contracts plus C3 persistent retrieval scope retained. No mounting old route. Old client-write memory Rules and smoke tests conflict with current server-only/no-derived-access boundaries; preserved as historical evidence only.
- Budget/receipt/admission copies and fake/emulator diagnostics: old PG04D* explicitly synthetic, offline, copied or default OFF; current hostedBudget, memoryReply, aiTurnRecovery, providerAdmission, accountDrainCoordinator and existing transactional protections supersede these prototypes for current scope. Their meaningful unknown settlement, joint admission/drain, legacy owner-index/reconciliation and provider/external disposition concerns belong to **existing** C1-S3/S4/ACCOUNT residuals; never claim those live outcomes solved by a file or fixture. Keep historical code private; no duplicate route/budget writer.
- Erasure/retention/coverage/SDK tests: old R10.3 scope erases only known derived collections, recognizes two permanent owner markers, retains consent/accounting tombstones, doesn't certify arbitrary descendants. Current memoryErasureWorker, provenanceRetention/Worker, ownerTreeAudit, legacy discovery and current deny-by-default Rules cover more of the canonical shape; existing C1-S3 hosted indirect writer, unknown descendant, shared-topic/cache and physical disposition remain open. Do not deploy old demo configs or re-enable client-derived writes.
- **Actual missing protection recovered:** local PG04B consent implementation & tests require both private legacy `memoryErasureFences/{uid}` and public `memoryControl/erasure` absence in the same grant/check/list transaction. Current account and individual source guards did not read those owner-memory markers. Adapted this isolated deny boundary into canonical contextConsent store, including partial/malformed markers, unavailable reads, no quota/write on denial, foreign owner isolation and continued idempotent revoke. Explicit external-source grants only; normal same-session context policy and actual account/source guards unchanged. No marker creation/deletion/repair, no old writer activation, no irreversible cleanup. Local Node 24 core suite 24/24 PASS including new test cases; exact locked CI and live staged proof not inferred.

Earlier frontend qualification since cced6c61: one archive expectation omitted the new mood count; fixed 8521fff7. Exact [foundation 51382172595](https://github.com/TheGor-365/reflect/actions/runs/51382172595) 159 files / 1480 tests / typecheck / Vite build and [isolated browser 51382172662](https://github.com/TheGor-365/reflect/actions/runs/51382172662) SUCCESS. This was not published. New source now has a backend delta, so do not reuse the earlier frontend-only release scope; qualify the coordinated staging candidate, not production. No further global inventory or blind branch merge.
