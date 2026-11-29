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
