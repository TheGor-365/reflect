# A4 — Account data inventory (server baseline, partial)
Source baseline: 73a3bb38cc7d2db89be93c0f3d67728a6c52a22f. 2026-11-29.
This is a source inventory, not live database discovery or authorization to delete. Dispositions below are proposed, pending policy review and worker tests. P = _reflectAiPrivate/reflect-8fdc8; U = artifacts/reflect-8fdc8/users/{uid}.

| Exact path relative to P or U | Source inspected | Proposed disposition / constraint |
|---|---|---|
| U/sessions/{sid} | aiTurnRecovery, provenanceRetention | Delete owner data including embedded history, reviews and decisions; enumerate descendants even if parent missing |
| U/goals/{id} | goalAcceptanceService | Delete owner goals and descendants |
| U/aiSettings/preferences | hostedHandler | Delete preferences; enumerate other docs only after client audit |
| P/attemptOwners/{uid}/sessions/{sid} | aiTurnRecovery, provenanceRetention | Delete/scrub personal guard after coordinating session retention worker; preserve necessary anti-recreation fence separately |
| P/attemptOwners/{uid}/sessions/{sid}/turns/{turnId} | aiTurnRecovery, provenanceRetention | Scrub signed provenance and owner identifiers; accounting retention policy unresolved |
| P/attemptOwners/{uid}/sessions/{sid}/acceptances/{goalId} | goalAcceptanceService, provenanceRetention | Delete private acceptance events |
| P/contextGrants/{uid}/grants/{grantId} | contextConsent | Delete grants including missing parent descendants |
| P/contextConsentQuotas/{uid} | contextConsent | Delete owner quota after fence |
| P/contextPreviewQuotas/{uid} | contextPreviewQuota | Delete owner quota after fence |
| P/goalAcceptanceQuotas/{uid} | goalAcceptanceRuntime | Delete owner quota after fence |
| P/sessionDeletionQuotas/{uid} | provenanceRetentionDeletionRuntime | Delete owner quota after fence |
| P/entitlements/{uid} | stagingEntitlement | Revoke/delete owner entitlement |
| P/retentionJobs/{sha256(JSON.stringify([uid,sid]))} | provenanceRetention | Owner-linked jobs: coordinate worker, enumerate by validated uid; do not depend on existing session parents |
| P/accountRevocations/{uid} | accountRevocationFence | Retain minimal anti-recreation marker; retention/legal policy open |
| P/providerAdmissions/{uid} | providerAdmission | Retain until proven drained; no timeout-based release; delete empty registry only under explicit worker contract |
| P/accountDeletionJobs/{uid} | accountDrainCoordinator | Proposed job schema, not live creation; retain minimal status until approved retention policy |
| P/ownerDays/{sha256("owner\\0"+uid+"\\0"+day)} | hostedBudget | Owner-derived accounting; no direct uid field for enumeration; policy and discovery unresolved |
| P/requestLedger/{sha256("request\\0"+uid+"\\0"+requestId)} | hostedBudget | Immutable accounting/idempotency; no direct uid field; cannot enumerate from known owner alone; no refund or blind deletion |
| P/globalDays/{day} | hostedBudget | Shared accounting; never delete as owner data |
| P/runtimeFlags/{ai,goalAcceptance,sessionDeletion} | hostedBudget, goalAcceptanceRuntime, provenanceRetention | Shared configuration; never delete as owner data |
| P/appCheckReplayTokens/{fingerprint} | appCheckReplayGuard | Shared token fingerprint/expiry; retain existing expiry sweep; no owner-based deletion |
| P/retentionScheduler/sweep | provenanceRetentionSweepFence, Scheduler | Shared scheduler state; never delete as owner data |

## Open inventory gates
- Client source tree and deployed/candidate Firestore rules not yet exhaustively inspected. Root firestore.rules and firebase.json fetch returned 404; do not infer absence of rules. Locate exact paths using local tracked tree.
- Verify moods, diaryNotes, profiles, noteVersions, memoryTopics/events/projections/control, source links, client caches/listeners/drafts, Auth account and any other persistence. Names in master are search targets, not verified paths.
- Hashed accounting is not automatically anonymous. Historical owner/request mappings may be unrecoverable; design minimization and retention policy before claiming deletion coverage.
- Provider/backup retention and actual deployed configuration unknown. A3 ambiguous admission reconciliation liveness remains release blocker.
- A4 remains open until source census, classification and rules cross-check. No worker, destructive action, deployment or provider request authorized.

## A4 client/rules census — 2026-11-29
Owner local source census at exact 73a3bb38 passed, clean worktree, no cloud calls. Exact source files then inspected via GitHub at same SHA.

| Additional surface | Source | Proposed treatment |
|---|---|---|
| U/moods/{id} | App.jsx, useFirestore, ownerDataExport | Delete |
| U/diaryNotes/{id} | App.jsx, noteVersions, ownerDataExport | Delete including embedded entries[].versions (not a separate collection) |
| U/profiles/userProfile | App.jsx, ownerDataExport, ownerDataRecovery | Delete |
| U/memoryTopics/{topicId} | memoryLedgerOperations, topicMemoryCheckpoint | Delete |
| U/memoryEvents/{eventId} | memoryLedgerOperations, topicMemoryCheckpoint | Delete including source references |
| U/memoryProjections/{topicId} | topicMemoryCheckpoint | Delete |
| U/memoryControl/erasure | memoryLedgerOperations | Coordinate erasure fence; do not remove while old writers remain enabled |
| U document and arbitrary non-session descendants | AD3 candidate rules | Explicitly inventory before deletion; rules currently permit unknown collection names |
| _reflectStage04B/reflect-8fdc8/userBudgets/{sha256("reflect-user\\0"+uid)} | firestoreQuota | Legacy owner accounting, derivable exact ID, retention review |
| _reflectStage04B/reflect-8fdc8/idempotency/{sha256("reflect-ledger\\0"+uid+"\\0"+requestId)} | firestoreQuota | Legacy hashed accounting, enumeration unresolved |
| _reflectStage04B/reflect-8fdc8/globalBudgets/{day} | firestoreQuota | Shared preserve |
| _reflectStage04B/reflect-8fdc8/runtimeFlags/ai | firestoreQuota | Shared preserve |

### Browser and external copies
- protectedDraft.js: encrypted localStorage key reflect:encrypted-draft:v1:<encoded uid>:<encoded surface>. UID/surface are visible metadata; encrypted content is not anonymous. Account deletion needs exact-owner prefix cleanup without touching other owners; other devices cannot be remotely guaranteed erased.
- App.jsx theme, accountSession.js reflect-explicitly-signed-out, authEmailLocale.js locale: device preferences/markers, not transcript content.
- useFirestore.js unsubscribes on scope change and gates returned state by UID. Firebase config uses getFirestore(app), getAuth(app); no explicit persistent Firestore cache in inspected config. Auth SDK persists sessions by default. Verify sign-out, pending writes, in-memory state and browser SDK persistence under deletion.
- ownerDataExport exports profile and seven named top-level collections; it is not full account export (private data, nested collections, aiSettings and memoryControl not covered by that list). Downloaded exports cannot be revoked remotely. ownerDataRecovery can restore owner records; rules must deny restoration after revocation.
- Analytics initialization exists in config; actual event payload/retention, Auth deletion, provider copies and backups remain unverified.

### Rules discrepancy / release blocker
- server/hosted/firebase.json references server/hosted/firestore.rules: owner recursive allow has NO account revocation check. Do not deploy this ruleset with account deletion.
- tests/staging/firestore.ad3.account.candidate.rules: owner check includes absence of accountRevocations/{uid}; private root denied; session writes gated by provenance marker, direct delete denied, descendants read-only. Other collection names and descendants still broadly writable while active; deletion allowlist alone cannot prove completeness. Need closed schema rules or a bounded owner-scoped unknown-path discovery strategy, with orphan tests.
- firebase.staging.json is hosting-only; does not prove deployed rules.
- tests/staging/firebase.r139.json references firestore.r139.runtime.rules, not found in tracked census; verify whether generated before use.
- Next gate: inspect exact remaining writer/source paths and existing legacy descendants discovery implementation; reconcile rule scope and missing-parent strategy, then A5 isolated emulator. No live access. A4 remains partial, no destructive worker authorization.

## A4 orphan audit / A5 first SDK gate — 2026-11-29
Owner exact 73a3bb38: A4_ORPHAN_DISCOVERY_CENSUS_PASS, clean, no cloud calls. Existing legacy discovery only probes known turns/acceptances for explicit sessions; demo REST adapter showMissing=true and bounded token pages are not production discovery; target acquisition short-page termination is not sufficient for arbitrary REST pagination. Generated firestore.r139.runtime.rules confirmed by CI copy steps. Proposed AD.5 strategy: exact trusted owner root traversal including missing parent documents and unknown historical collection IDs, bounded pagination of both collection IDs and document names, validate every returned path against parent, durable traversal frontier, no global collection-group scan, fail closed on malformed/unknown scope or incomplete enumeration. Production adapter, completeness proof and retention decisions remain open. A4 source baseline sufficient to start independent A5; not a full live inventory. A5 test commit `4b2830d588281b0ac63c1396e3e72d1cf3987a0f` expands existing real demo SDK rules test to AI settings, memory collections, unknown orphan path and post-marker restoration transaction. Not executed. Candidate rules only; no production changes. Next isolated demo SDK gate using AD3 rules, then both commit orders contention and server composition. A3 reconciliation, broad rule scope, hashed accounting, provider/backup retention remain release blockers.


## AD5.22 current writer boundary delta — 2026-12-03
Exact source 7198fb859bd5f44bf9a9f26b62ba0fe683dfd704. Source inspection only, not live configuration or exhaustive caller closure. Do not redo the prior A4 inventory or A5 demo tests on unchanged components.

| Writer / surface | Current source evidence (Git blob) | Disposition / remaining gate |
|---|---|---|
| Browser owner writes and restore | server/hosted/firebase.json 817eb9a8f84539cc853414f8fcdfdeeb742bc713 selects server/hosted/firestore.rules 2cc47d40020e349edc6617a2f9e03578efe39799; src/security/ownerDataRecovery.js edbd06498612779b73aff6d319df043580e696d4 uses transaction | Hosted source owner recursive allow lacks account marker; existing AD3 candidate b9694938df67c9e687a8f67a5eec445e251fa3c2 and A5 real SDK tests cover both commit orders, old-token writes and restoration. Candidate not deployed; coordinate actual rules/runtime release before marker activation. |
| R139 candidate Rules | 95fd018995064866a0f1a9b3d894e2bb1f0f7220 | Session guard and deletion boundary, but no account marker. Do not substitute for AD3 candidate when account deletion active. |
| Ordinary Railway runtime | server/railway/index.cjs e5ed60238e298484ea17bf50299e93fd2decb114, createRuntime lines 257–445 | REFLECT_ACCOUNT_FENCE_ENABLED=yes throws before credential reads; normal live composition omits accountFenceEnabled for hostedHandler, recovery, entitlement, consent, preview quota and context paths. Candidate accountRuntimeCandidate.cjs c534a3498b67c596623671c97088fd558cb08bc4 passes true and hard-disables provider. Do not activate or treat isolated verification as live closure. |
| Legacy hosted callable | server/hosted/functions/index.cjs 3b5df3c815296f6bcec03213f0260f2d511cca50 | Source unconditionally rejects failed-precondition. Actual deployed retirement unverified. |
| Budget reserve and settlement | hostedBudget.cjs 3b1b8259cdd46fae5b6c86d90ed5ebfe6230681c | Reserve conditionally checks marker in same transaction; existing hashed ledger finish may update after marker, no new reservation/refund; possible shared kill switch write. Preserve accounting until AD7. |
| Standalone quotas | contextPreviewQuota.cjs b9ffa4e1ab18cd3dd8a3790db6b9fb18712e6bb4; goalAcceptanceRuntime.cjs ac1bc6c7f35b95893432ff24293f65e8bce71867; provenanceRetentionDeletionRuntime.cjs 6e32e7c58b409bac6e7a0ae07049f053490f7ef3 | Conditional transaction fence already implemented/tested; mandatory composition and actual activation still unresolved; independent quota retention/deletion not yet approved. |
| Reply and receipt writes | aiTurnRecovery.cjs 49c255907b9bd02ba9edf4c59ccff4862a30e812 | Conditional marker checks in claim/providerStarted/finishFailed/persistReply; ordinary runtime omits flag. Keep receipt/billing semantics conservative. |
| Provider admission/drain | providerAdmission.cjs 95fbc2ae5f2e93b5ac4f7bb1fd0270ae18b5c71e; accountDrainCoordinator.cjs 5bf63454ee617f7184869bbbd79d10576e5acee2 | Durable tickets, no timeout release; inspectRevoked read-only. Defect: hostedHandler.cjs 8d086d0ebfc9b7beedfac98bd2ca15c46c1eaf59 and memoryReply.cjs f50135793e1fca751c03c89751cf6398b5f0f10f mark dispatched before adapter owner/secret/preflight checks. xaiProviderAdapter.cjs 820ca265553461aea7e732400707534358483ae0 may reject before transport. AD5.22a candidate fixes false pending admission on proven pre-transport failure, not historical ambiguous tickets or upstream settlement. |
| Legacy retention worker/scheduler | provenanceRetentionWorker.cjs a1c815e48f7adf4224dd314b120d340e5f3ac0e7; provenanceRetentionScheduler.cjs 5cd6e91ae189aceda551e816f9acf9e07718c338; provenanceRetention.cjs 0b1c83df6ee39878caa22c2dd5deb922e96857cb | Isolated worker propagates opt-in fence at claim/scrub/finalization; scheduler propagates flag to trusted worker and forbids injected worker with flag. Global scheduler metadata distinct from owner data. No live registration proof. |
| Stage04B/04C quota | firestoreQuota.cjs 522f71a54bc507ee3b3b627d5ab9faa9fd04dcee | Strict demo projects/ports; not ordinary live writer, preserve legacy accounting inventory. |

This delta confirms actual source composition differences and a concrete provider admission defect. It does not establish exhaustive writer census, live IAM/Rules/runtime, provider drain reconciliation or full A4 retention. Next close the transport-boundary defect (AD5.22a/b), then verify remaining unclassified client/Admin/maintenance writers and coordinated deployment gate, including historical ambiguous admissions. No release of historical tickets based on age, no new persistent per-path evidence, no deletion or live changes.


## AD5.22c publication and next residual-writer action — 2026-12-03
Exact published source 84a72a8c893273b20bd8b5a5cfce72b578d3a487: six remote blobs verified, AD5.22a/b local gates closed (173/173, 4/4), publication closed; cloud CI pending. Prior false pretransport pending-ticket defect corrected in published code, not deployed. Unknown/ambiguous transport remains held; no automatic historical release. Existing hosted Rules 2cc47d40020e349edc6617a2f9e03578efe39799, AD3 candidate b9694938df67c9e687a8f67a5eec445e251fa3c2 and Railway index e5ed60238e298484ea17bf50299e93fd2decb114 rechecked unchanged. Do not repeat source baseline or AD3/A5 tests. Next residual task: locate non-test executable call sites of owner-writing factories, Admin initialization and maintenance/CLI entrypoints outside already-classified Railway index and hosted callable; classify reachable vs isolated, mandatory vs optional fence, and shared-only vs owner-scoped writes. A static lexical match is a review target, not proof of reachability/absence. Then close actual composition gaps using isolated candidates; retain hard-blocked live flag and coordinate Rules/IAM/maintenance before any marker activation. No production reads/writes, no runtime changes, no full quiescence claim.


## AD5.23 residual writer classification — 2026-12-03
2026-12-03: owner exact source 84a72a8c893273b20bd8b5a5cfce72b578d3a487 residual scan PASS, 81 non-test files/52 lexical review targets, original QA HEAD 7198fb85 clean; no cloud/provider/source changes. Scope explicitly excludes known entrypoints and does not prove reachability. Connector verified PR140 draft/open at 84a72a8c; all 17 workflows completed: 16 success/1 scope skip/0 failure, AD5 matrix 47164767588 24/24 success. AD5.22c CI CLOSED. Reviewed exact legacyQueueRepair, legacyRevocationEvidence, read-only legacyDescendantsDiscovery/legacyRevocationInventory/legacyScanCoordinator, staging-release-guard config-only, privacyFirebaseBootstrap and privacyFirebaseSdk (isolated unregistered alternative; bootstrap omits fence, separate composition gate), accountRuntimeCandidate/Trust. Concrete residual writer: legacyQueueRepair can create owner-linked legacy cleanup job after account marker; default-off alone does not serialize with erasure. Candidate mandatory same-transaction account marker read before any legacy evidence/queue creation, rejects existing/malformed marker or unreadable marker with existing redacted error. Existing jobs never reset or deleted, account cleanup retains separate lease contract. Docs-only candidate 3 files at d4d210c030264f84b5be5d74f7832a749eb4f0a5, path docs/roadmap/candidates/ad5-23a-2026-12-03/; legacyQueueRepair.cjs old c73347eeb5b10cde335ba9ff10f2656d00088a13 new c7c2f26e316e050d306bde323b187a047a8f2aac; unit old 37568bf8607d3354f090353756e7b7c1a2fd3117 new 58158e65728088a7abb7255ea375a17f0fc85064; emulator old 547eb1508368da59b7bc32c27581c0967ead896a new b88f4536e8da3de32e4c937e613b8720a0ab23e9. Exact readback all three. Two new unit tests (8 total) and existing one SDK test expanded with race + post-marker preservation; also run existing legacyRetentionWorker SDK regression (1). No new SDK assignments. Candidate NOT executed, not source-published. NEXT isolated exact archive, unit 8/8 and SDK 2/2 with AD5_23B_REPAIR_REVOCATION_CONTENTION_PASS, AD5_23B_REPAIR_REVOKED_NO_WRITE_PASS, R139_LEGACY_QUEUE_REPAIR_EMULATOR_PASS, R139_LEGACY_RETENTION_WORKER_EMULATOR_PASS; then exact 3-file publication and CI. Writer quiescence, live composition/Rules/IAM and historical provider liveness open; no live activation, no historical ticket release.


## AD5.23a/b verified candidate — 2026-12-03
Owner terminal 2026-12-03 exact source 84a72a8c893273b20bd8b5a5cfce72b578d3a487: three exact candidate blobs and syntax PASS; pinned Node22.23.4/CLI15.34.2/Admin13.4.0; unit 8/8 PASS including 2 new named tests, 97.650253ms; real isolated demo Firestore SDK 2/2 PASS, 10147.118908ms, both gates zero fail/cancel/skip/todo. SDK_GATE_EXIT=0, AD5_23B_REPAIR_REVOCATION_CONTENTION_PASS, AD5_23B_REPAIR_REVOKED_NO_WRITE_PASS, R139_LEGACY_QUEUE_REPAIR_EMULATOR_PASS, R139_LEGACY_RETENTION_WORKER_EMULATOR_PASS, AD5_23_LEGACY_REPAIR_ACCOUNT_FENCE_PASS. Existing QA ports 3100/9099/18081 reachable before/after; demo emulator shutdown normal; original worktree unchanged. Archive /tmp/reflect-ad523.tsYHqpW1/source, logs unit.log and integration.log under /tmp/reflect-ad523.tsYHqpW1/logs. No new SDK assignments or named SDK tests. Race test validates observed serialization order, not both orders deterministically in this run. Candidate verified, not published. PR140 independently confirmed open/draft/unmerged at 84a72a8c. NEXT AD5.23c one guarded non-force three-file commit from exact tested archive, then independently verify remote blobs and cloud CI. No local gate rerun, no runtime activation, merge, explicit deployment or historical ticket release. Alternative privacyFirebaseBootstrap fence composition remains open; full writer quiescence not established.
