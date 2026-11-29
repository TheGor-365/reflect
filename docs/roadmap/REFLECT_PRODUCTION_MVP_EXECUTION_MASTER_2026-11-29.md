# Reflect 2.0 — Production MVP execution master / handoff
Date: 2026-11-29. Status: proposed execution baseline, not release approval.
Repository TheGor-365/reflect. Source branch fix/reflect-goal-suggestion-eligibility-r139-2026-11-24. Issue #139; draft PR #140 (historical state; recheck current metadata). Documentation branch docs/reflect-live-roadmap-2026-11-21.
Authoritative history: docs/roadmap/REFLECT_P0_MEANINGFUL_E2E_SCENARIO_2026-11-24.md. This compact execution plan supersedes scattered NEXT instructions for ordering only, not historical evidence or safety gates.

## 0. Resume exact checkpoint (first action)
- [x] Remote source checked identical to 045d1f2be37dc2b6bb4d8ff90f8a6b2edc8d58ae on 2026-11-29.
- [x] Last owner verified local detached HEAD 5530e48bcb52bb773dc14c5c4e87600434b92be4: 198 cumulative + 32 memory/context = 230/230 targeted tests, clean. Read-only tracked runtime inventory subsequently completed there.
- [x] AD.3c.4c.3a local gate at 045d1f2be37dc2b6bb4d8ff90f8a6b2edc8d58ae: goal quota fence d4face4, composition 6ec31f0, callable guard df1cafd, package dependency 52a317d, two new tests 045d1f2. Owner verified 258/258 plus isolated package smoke.
- [x] Check local state then fetch exact source branch; require clean detached worktree, verified ancestry, expected remote SHA; if already at target rerun gate without checkout. Never reset/clean other worktrees. Stop on unexpected SHA.
- [x] Run syntax checks of five modified files and targeted tests below, then isolated package archive smoke. Record actual counts, failures, package output and exact SHA in historical roadmap and this master.
- [ ] If failure fix smallest root cause, rerun; no feature work on red gate.

Local operator: Linux Mint, ~/reflect-r139-ui-review; Node v25.2.1 last observed (unit gates passed; server/package.json requires 22.x, use Node 22 for final gates). QA Vite localhost:3100, Auth:9099, Firestore:18081 last observed; do not assume still running. demo-reflect-auth-qa, namespace reflect-8fdc8; AI off. Real R139 SDK gate isolated demo-reflect-r139, Firestore 19381, Auth 19399, websocket 19402. Prior temporary SDK directory lost; reconstruct in private persistent path, exact git archive, install vetted dependencies (firebase-admin 13.4.0; server lockfile absent, address reproducibility), no cloud credentials or provider keys, exact loopback and demo guards. Never import real user data into QA.

### Exact first gate
```bash
bash <<'BASH'
set -euo pipefail
umask 077
export GIT_PAGER=cat
cd "$HOME/reflect-r139-ui-review"
previous=5530e48bcb52bb773dc14c5c4e87600434b92be4
target=045d1f2be37dc2b6bb4d8ff90f8a6b2edc8d58ae
branch=fix/reflect-goal-suggestion-eligibility-r139-2026-11-24
[[ -z "$(git status --porcelain)" ]]
[[ -z "$(git symbolic-ref -q --short HEAD || true)" ]]
head="$(git rev-parse HEAD)"
[[ "$head" == "$previous" || "$head" == "$target" ]]
git fetch --no-tags origin "refs/heads/$branch:refs/remotes/origin/$branch"
[[ "$(git rev-parse "refs/remotes/origin/$branch")" == "$target" ]]
git merge-base --is-ancestor "$head" "$target"
git switch --detach "$target"
for f in server/ai/goalAcceptanceRuntime.cjs server/ai/goalAcceptanceComposition.cjs server/ai/goalAcceptanceRuntime.test.cjs server/hosted/functions/index.cjs server/hosted/scripts/prepare-functions.cjs; do node --check "$f"; done
node --test \
 server/ai/goalAcceptance{Runtime,Composition,Http,Activation,Source,Service}.test.cjs \
 server/privacy/account{ContextReads,RemainingWriters,WriterFence,RevocationFence,DeletionAuthorization}.test.cjs \
 server/railway/{accountFenceComposition,privacyFirebaseSdk,privacyDispatcherCandidate}.test.cjs \
 server/ai/{hostedBudgetAccountFence,aiTurnRecovery,stagingEntitlement,sessionMemory,memoryReply}.test.cjs \
 server/privacy/{contextConsent,contextPreviewQuota,legacyQueueRepair,legacyRevocationEvidence,legacyScanCoordinator,legacyFirestorePageAdapter,legacyTargetAcquisition,legacyDescendantsDiscovery,legacyRevocationInventory,provenanceRetention,sessionContextPreview}.test.cjs
package_dir="$(mktemp -d /tmp/reflect-ad3-package.XXXXXXXX)"
git archive "$target" server | tar -x -C "$package_dir"
(
 cd "$package_dir"
 node server/hosted/scripts/prepare-functions.cjs
 cmp server/privacy/accountRevocationFence.cjs server/hosted/functions/privacy/accountRevocationFence.cjs
 node -e 'const a=require("node:assert/strict"); for(const [f,k] of [["hostedHandler","createHostedHandler"],["hostedBudget","createHostedBudget"],["aiTurnRecovery","createAiTurnRecovery"]])a.equal(typeof require("./server/hosted/functions/lib/"+f+".cjs")[k],"function");console.log("HOSTED_PACKAGE_MODULE_LOAD_PASS")'
)
echo "PACKAGE_DIR=$package_dir"
[[ "$(git rev-parse HEAD)" == "$target" ]]
[[ -z "$(git status --porcelain)" ]]
echo AD3C4C3A_RUNTIME_CORRECTION_PASS
echo REVIEW_WORKTREE_CLEAN
echo NO_PUSH_NO_DEPLOY_NO_PROVIDER_CALLS
BASH
```

## 0.1. Remote CI triage at exact source HEAD (read-only, 2026-11-29)
- [x] Checked GitHub Actions at `045d1f2be37dc2b6bb4d8ff90f8a6b2edc8d58ae` (remote source branch unchanged). Existing frontend failure reproduced in remote CI, **not** as an owner-local AD.3 gate: 965 passed / 1 failed (`src/features/Sessions/Sessions.deletion.test.jsx`, `failure does not clear session or close dialog, owner can cancel`). Three workflows failed due to this same frontend suite: [Vite foundation](https://github.com/TheGor-365/reflect/actions/runs/46254164623), [Stage04H Railway bridge](https://github.com/TheGor-365/reflect/actions/runs/46254164656), [Stage04F adapter](https://github.com/TheGor-365/reflect/actions/runs/46254164559). Other reviewed R139/privacy workflows succeeded. These failures block a full release gate, but do not constitute failure of the still-pending A1 targeted regression.
- The test asserts `Не удалось удалить сеанс.` after rejecting mock `new Error('PRIVATE_PERMISSION_DENIED')`. Current `Sessions.jsx` maps failures with no `outcome`/recognized `code` to `Не удалось подтвердить результат удаления. Проверьте список сеансов. Если сеанс ещё доступен, повторите удаление вручную.` This appears to be a stale error-state expectation, **not proof** of a broken real deletion path. Fix against intended ambiguous-outcome semantics after A1; preserve safe UI handling and test contract (not assertion weakening).
- [x] **A1 subsequently verified**: owner supplied the local 045d1f2 gate and package smoke. No runtime/source edit, deploy, provider call, merge or live data access occurred during this CI readback.

## 1. Evidence baseline / product scope
React/Vite frontend; Firebase Auth, Firestore, Hosting; Railway Node AI gateway, xAI Grok. Separate Firebase callable source exists. Historical stage frontend SHA d5fad3c9dc8832db2f069b43b52abdd1a724a786 with JS byte match; Railway historical backend 1c4c121e0e449f1a9360e4fb4588dcf58352e699 referenced by roadmap. Neither is a current live deployment verification. Staging https://reflect-ai-staging.web.app. Existing owner access recovered; UI diary 12 entries and sessions observed; full backup/restore not verified. Never include personal IDs or conversations in repo.
- S1/S2 observed meaningful staged AI replies and structured hypotheses/questions. S3 saved idea and linked decision node visual PASS, conversion blocked by immutable source question, hard reload not proven. S4/S5 pending. Issue #138 lexical recommendation suppression remains; #139 candidate needs actual linked goal flow. New verified synthesis source, not retroactive eligibility transfer or bypass.
- R139 isolated retention, scheduler, bounded retry/leases, source provenance/keyring, acceptance candidates, deletion transport and trusted privacy SDK: historical gates verified at respective SHAs (see history). Legacy worker c07369fa: 59 units + 6 demo tests, 101 turns/acceptances, preserved accounting. Legacy live migration NO-GO.
- AD.1 inventory partial; AD.2 registered/guest authorization candidates; AD.3a marker-existence fence; AD.3b 75 units + 1 real demo rules test at 9aa96d3. AD.3c verified goal/preview quota, consent, AI receipt/persistence, budget, entitlement, session deletion and context read factories. Latest 258 targeted units, not full CI. Historical frontend failure Sessions.deletion.test.jsx (965 pass/1 fail) unresolved in available evidence. No production acceptance.
- Proposed minimal release scope (owner confirm before release): owner auth/access/export/deletion; diary/moods; session dialogue, structured hypotheses, explicit approved recommendations -> source-backed goals -> steps and outcomes; deterministic session graph and owner-approved Mindspace links; bounded AI cost and recoverable attempts. Keep autonomous cross-session R10, advanced graph automation, body map and other unverified extras OFF/deferred. Do not market unimplemented capabilities. If any deferred feature is exposed misleadingly, hide or label accurately. No arbitrary percentage or date promise.

## 2. Critical path A: close AD.3 runtime protection
- [x] A1 finish AD.3c.4c.3a exact gate (section 0).
- [ ] A2 central explicit candidate factory wiring: inspect exact current Railway index.cjs, goalAcceptanceComposition, privacyFirebaseBootstrap, privacyDispatcherCandidate, hosted callable and packaging. Compose shared exact staging DB, trusted Auth/App Check/replay, entitlement, consent, preview quota/read, memory preview/reply, recovery/status, goal acceptance quota/service and session deletion. All owner operations use same opt-in policy; no route can choose unfenced dependency. Keep live activation blocked; no env flag enabling by accident. Test default off, strict metadata, revoked and active owner, no secret/provider IO, HTTP redaction. Do not add redundant wrappers without covering actual callers.
- [ ] A3 owner aiSettings/preferences read and provider boundaries: transaction-bound fence for settings; no swallowed revocation fallback. Verify last check before dispatch and after response; account marker vs concurrent AI claim/reserve/persist; stale response not returned as authorized after observed revocation. Distinguish external dispatch race from Firestore atomicity. Define explicit in-flight admission/drain/cancellation protocol, conservative billing and residual risk; no promise to retract provider data. Consider blocking new dispatch and waiting for admitted bounded attempts before destructive cleanup; test timeout/crash/replica races. Decide disable legacy callable on release or implement equivalent full trust/fence/recovery; merely blocking a flag is insufficient.
- [ ] A4 finish AD.1 inventory: client writes/listeners/cache/local drafts, aiSettings, sessions/goals/moods/diaryNotes/profiles, noteVersions, memoryTopics/events/projections/control, source links, nested/missing parents; private attemptOwners, consent/quota, goalAcceptanceQuotas, sessionDeletionQuotas, entitlement, retentionJobs, account markers/jobs, ownerDays/requestLedger hash-derived data, shared globalDays and AppCheckReplayTokens. Classify delete/scrub/retain/shared; actual provider and backup retention unknown. Inspect exact source and rules, not guessed names. Reconcile client SDK writes and candidate rules.
- [ ] A5 real demo SDK contention: fence vs writer both commit orders; denied old client paths, nested/orphan collections, other owner unaffected, no re-creation. Test read-only tx queries and HTTP composition. AD.3 exit = all entrypoints accounted for and candidate protections tested, not activated.

## 3. Critical path B: AD.4–AD.8 account deletion
- [ ] B1 AD.4 atomic durable marker + job: exact verified UID, explicit confirmation, recent registered auth_time, guest opt-in policy reviewed, consumed App Check; independent default-off server flag in same transaction; create-only versioned marker and deterministic owner job, idempotent reentry, reject partial/conflicting/malformed state, no broad delete or caller-supplied UID/path. Define safe public outcome and retry/status; job+fence before Auth mutation. Tests transaction rollback, concurrent repeat, disabled flag, foreign owner and replay.
- [ ] B2 AD.5 bounded resumable worker: explicit allowlisted roots, orphan descendants discovery, paginated durable cursors and limits, per-job lease/fencing, retry/backoff/attention, crash and stale worker recovery, redacted aggregate metrics. Separate privileged cleanup from normal user writes; coordinate legacy session worker so no new personal metadata after account cleanup. Never blindly recursiveDelete or enumerate foreign owners. Completion only after all required streams proven empty; preserve approved accounting. Demo tests multi-page nested/missing parent, interrupted/resumed, two owners, malformed docs, contention, failure injection.
- [ ] B3 AD.6 Auth and UI lifecycle: disable/revoke tokens/delete Auth in documented safe order after durable marker/job; recover failures idempotently, identity-linking race and guest behavior, old tokens denied, no accidental anonymous recreation, signout and local cache/drafts/listeners purge, explicit UI confirmation and reauth, honest pending/complete/error states. Independent access to deletion for guest/unentitled user. Test registered and guest using synthetic accounts; no real owner deletion.
- [ ] B4 AD.7 accounting and retention: minimize retained receipts and deterministic identifiers; approved purpose/retention duration, expiration and cleanup of jobs/quotas/markers without reopening old identity, shared aggregates separate, late settlement only existing reservation, no refunds, over-reservation kill switch. Review provider logs/retention, backups and exported copies. Do not claim hashes anonymous or choose legal retention blindly; require owner-approved policy with applicable legal verification.
- [ ] B5 AD.8 composed demo integration: strict project isolation, actual Firebase SDK/rules/Auth, signed adapter contracts, no real provider; all lifecycle steps including stale clients and pending requests, second owner isolation, backup restore rehearsal synthetic. Full regression on exact candidate SHA. Account deletion remains blocked live until coordinated release.

## 4. Critical path C: complete R139 and product MVP
- [ ] C1 Source-link privacy: deleted account/session cannot leak text/provenance through goals, decisions, graph, recommendations, cache/export/links. Preserve independently authored goal content where policy allows; scrub identifying source metadata and distinguish unavailable source. Test owner/foreign/archived/missing/deleted sources, no fake trusted evidence.
- [ ] C2 R139 remaining C3c.3c.4e trusted Railway signing/acceptance and C3c.3d schema/UI parity: reviewed keyring rotation, exact source verification, explicit consent, due date/steps, no client bypass, safe recovery/status. Legacy historical migration only if necessary and separately approved: independent marker provenance, actual rules/IAM, bounded resumable dry run and stop conditions; never infer deletion from absent session alone.
- [ ] C3 #138 finite clarification + actionability: distinguish unsupported psychological inference from bounded operational step; no autonomous goals. Deterministic tests for new verified synthesis recommendation, canonical gate and transactional acceptance, repeated acceptance, edited/deleted goal, no stale source transfer.
- [ ] C4 local browser E2E on fresh synthetic owner: S1 initial problem -> S2 correction -> S3 recommendation, review/decision, new verified synthesis source, explicit goal creation -> S4 steps/outcome/retrospective -> S5 new session, no unsolicited provider history, owner-approved links and deterministic graph. Reload/navigation persistence; diary/mood/export/archive/delete, account access and responsive layout. Capture only synthetic evidence. Score 12 areas using original scenario; distinguish AI, deterministic projection, human confirmation, NOT_TESTED. No paid AI calls during local fixtures.
- [ ] C5 full CI and candidate build on Node 22: inspect workflows and run documented scripts; fix historical Sessions.deletion.test.jsx failure by verifying intended semantics, not weakening protections. All applicable checks green exact SHA, dependency lock/reproducibility, build/packaged imports, browser QA and emulator. No test-count cherry-picking.

## 5. Critical path D: staging -> production release
- [ ] D1 read-only release inventory: exact live Hosting asset/SHA, Railway deployed SHA/project/health, Firebase project/rules/indexes/IAM/App Check/Auth, actual callable exposure, deploy workflows and flags, secrets presence only (never values). Establish distinct production environment; staging is not production. Verify billing/spend caps and monitoring, recovery and operator access.
- [ ] D2 private owner backup before any live changes, independently verify completeness and restore in isolated authorized environment. Client JSON export is not full server backup; no private exports in repo. Establish rollback/forward repair policy; never roll back to permissive rules after marker creation. Define data migration ordering and safe stop conditions.
- [ ] D3 coordinated activation review: exact source SHA, deployment order server/client/rules, feature flag matrix, no mixed old writers with new account markers, no unprotected legacy callable, private IAM/App Check verified. Review all go/no-go gates and decide migration scope. Explicit owner approval for each live change and real spend. Keep R10 full history off.
- [ ] D4 staging release candidate: approved release-only branch/PR merge procedure, exact artifacts, smoke with disposable synthetic identities, no real owner mutation. If approved one paid call at a time, verify receipt before retry. Resume S3–S5 meaningful E2E on staging; check all core areas. Fail -> disable/forward-fix per runbook, not unsafe rollback.
- [ ] D5 production launch only after approval: separate environment, reviewed privacy/terms and retention, auth/email/domain/TLS, operational logging redacted, alerting and cost caps, backups and restore, deploy exact approved SHA, validate actual hosted artifact/health and synthetic production smoke. Controlled limited beta first; public access only after evidence. Record production URL, SHA, release date, flags, known limitations, on-call/rollback instructions. No actual release yet.
- [ ] D6 post-launch: track reliability, error rate, cost per accepted request, orphan jobs, user feedback, no content logging; triage P0 then P1; R10/advanced memory and body map separate product backlog.

## 6. Operating contract for successor chat
Respond Russian. You are technical lead + implementer, user local operator. Read this master and latest history every new chat; compare remote SHA, inspect exact files before editing. 1–3 concrete actions per turn, one command block for local gate. Do actual bounded implementation and tests in existing working branch when prior gate passed; don't endlessly split audits or re-run already verified unchanged gates. Batch coherent edits and affected suites; independent docs/inventory/UX review can proceed in parallel conceptually, not background promises. Record actual progress in BOTH history and compact master (update checkboxes, exact SHA/counts, blockers, next step); do not claim tests executed until evidence. If connector unavailable give exact local patch/commands and ask output; do not claim remote changes. Keep issue #139/PR #140 updated after meaningful milestones without closing/merging prematurely. No new project, no new roadmap replacing historical evidence. Scope improvements to critical path, move optional features out of launch. If failure stop and fix root cause, preserve security invariants. No live deploy, merge, main/release edits, real data mutation, rules/flags/key changes or provider spend until explicit approved release stage. No passwords/tokens/secrets/real UID/email/dialogues in repo. Never destroy local worktree/backup. At end: confirmed facts | source/docs commits | gate | blockers | next action.

## Owner gate AD.3c.4c.3a — VERIFIED 2026-11-29
Exact detached source HEAD `045d1f2be37dc2b6bb4d8ff90f8a6b2edc8d58ae`. Owner terminal: 258 tests passed, 0 failed/skipped/cancelled/todo; syntax checks passed; isolated archive preparation and fence dependency comparison passed; HOSTED_PACKAGE_MODULE_LOAD_PASS, AD3C4C3A_RUNTIME_CORRECTION_PASS, REVIEW_WORKTREE_CLEAN, NO_PUSH_NO_DEPLOY_NO_PROVIDER_CALLS. A1 complete. A2 next; full frontend CI failure remains open. No live activation authorized.
