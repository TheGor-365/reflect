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
