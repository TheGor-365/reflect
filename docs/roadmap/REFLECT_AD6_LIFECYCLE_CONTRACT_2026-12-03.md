# AD6.1 — Account deletion lifecycle and completion contract
Date: 2026-12-03. Source pin: 883012f0f6f59dae2f7f3abfdf7ce519ce6a1a34. Draft technical decision, not live release approval.

## Verified dependencies
- accountDeletionJob.cjs 94dfcae708afbaf78fbb946f40e6c2f07bdccee6 creates immutable version-1 marker and matching job atomically. Job status is waiting-drain or drained only. Existing strict schema and public accepted/not-requested contract must not be silently changed.
- accountDeletionHttp.cjs 831ec59fc29cd131a675fd085e0f83a21eeb1afb requires fresh verified Auth and consumed App Check for status. Auth disable/revoke/delete deliberately makes this endpoint inaccessible. Lost-response before Auth revocation and guest intake tested, not post-Auth recovery.
- accountDrainCoordinator.cjs 5bf63454ee617f7184869bbbd79d10576e5acee2 and accountCleanupLease.cjs 36581a2c06d7f502da229db71caf7dd0275c0f40 require provider drain; lease expiry is not provider completion. Never release a historical ambiguous admission based on time.
- ownerTreeDisposition.cjs 243fd8e5b2b7ad4f08e020c1c66b18cc0566a5ce only proposes classifications, unknown descendants blocked. accountAcceptanceWorker.cjs a06ee62c27c4c8af1ad0266aa97e127eded43d7a processes direct acceptance targets, not whole-account erasure. No approved whole-account finalization evidence yet.
- Existing ordinary Railway runtime/hosted Rules not coordinated; no live marker intake or Auth mutation.

## State contract (logical phases, not new persisted job enum)
| Phase | Required evidence | Meaning |
|---|---|---|
| not-requested | authenticated read observes absent matching marker and job | no committed intake observed at read time |
| accepted | valid committed marker + job | request accepted; not deletion completed |
| auth-quarantine-pending | accepted, approved immutable identity binding and coordinated writer/identity fence, separate trusted worker enabled | pending disable and refresh-token revocation |
| auth-quarantined | verified disable and revocation evidence, same bound identity | ordinary Auth access closed; data cleanup not proven |
| waiting-drain | active provider admissions or ambiguity | block destructive cleanup; operator reconciliation |
| cleanup-pending | drained and lease-protected approved work | bounded cleanup in progress |
| attention | malformed state, identity mismatch, unknown paths, policy/IO ambiguity | stop unsafe action, retain fence, explicit reconciliation |
| ready-for-auth-delete | verified complete required cleanup/disposition streams and preserved retention evidence, drained, immutable identity binding, current finalization authority | internal eligibility only |
| completed | verified Auth absence AFTER authorized finalization and durable completion evidence, all required cleanup and retention conditions satisfied | only then claim completed |

These phases may overlap; they are not an assertion that Auth and Firestore can commit atomically. No status inferred from a timeout, one empty collection, an expired lease, missing Auth, 401/403, sign-out, or missing parent. No new complete state in the existing job schema. Any future lifecycle metadata uses separate minimal versioned private record, exact UID binding and monotonic timestamps, with AD7 retention review.

## User contract and recovery
- Keep existing authenticated intake/status unchanged. 202 means accepted. Lost response before Auth revocation: new App Check + valid current same-owner identity; status or explicit idempotent retry. Never retry automatically on a new UID.
- After Auth invalidation, existing status must still deny access. Do not create a public UID lookup, accept stale ID token, allow caller-specified UID, or expose account existence. UI may display locally remembered accepted/pending only if it actually received accepted or authenticated status. If response was ambiguous and Auth is unavailable, show outcome unconfirmed, not completed or not-requested. Sign-out/cache cleanup is not server deletion evidence.
- MVP proposed default: no unauthenticated self-service completion endpoint. Private operator can eventually verify completion using approved durable evidence and authorized recovery/support process; no identity proof via public lookup. A post-Auth self-service capability would be a separate feature decision: high-entropy client-held recovery secret generated before intake, hash-only storage atomically bound to intake, minimal status-only scope, rate limiting/expiry/revocation and AD7 retention review. No raw secret in logs/URLs; not implemented or approved. User-facing completion expectation and support channel must be approved before release.
- Client deletion flow must prevent automatic anonymous sign-in, detach listeners, clear owner-specific cached state/drafts on confirmed intake or verified revocation, never remove other owner's data. For ambiguous intake preserve only minimal necessary recovery state; do not create fresh account as a recovery mechanism.

## Implementation ordering / gates
1. AD6.1 technical contract: this document. No code or policy activation. Review release UX choice and dependencies separately.
2. AD6.2a identity binding: design durable exact verified intake identity (including guest vs registered and account creation/credential state), separate metadata or explicitly versioned migration; no new mutable fields in strict v1 pair. Recheck identity before each external Auth operation; legacy marker without sufficient binding -> attention, never guess. Firebase Auth and Firestore have no common transaction: coordinate/deny linking through controlled path, and require release proof no bypass; a second getUser alone does not eliminate race. Do not claim safe Auth mutation until this is resolved.
3. AD6.2b isolated Auth lifecycle worker: independent default-off flag, no public caller UID, marker/job + authority checks, disable -> revoke refresh tokens -> observed state + durable step receipt; retry idempotently after ambiguous failure, never re-enable revoked account. Auth delete separate finalization stage, blocked until whole-account erasure/disposition evidence and release identity controls. Actual SDK tests use synthetic emulator identities only.
4. AD6.3 linking and post-Auth semantics tests; AD6.4 confirmation/reauth UI; AD6.5 scoped local cleanup; AD6.6 anonymous recreation prevention; AD6.7 composed lifecycle tests. Reuse existing Auth/session/cache infrastructure, inspect actual client entrypoints before edit.
5. AD7 retention/accounting and A3/A4/B2 writer closure are dependencies of final completion; AD8 demo composition, D release approvals. No production activation, real account deletion, provider traffic or deployment.

## Next concrete gate
AD6.2a source delta: inspect exact frontend Auth initialization, anonymous sign-in, linking and sign-out call sites plus existing server identity contract; use tracked source only, no contents of tokens, credentials, env files or user data. Determine controlled linking boundaries and how to bind verified identity to accepted request without changing strict v1 marker/job semantics. Then implement minimal isolated candidate and targeted tests. Prior AD4/AD5 and B1 gates not repeated.
