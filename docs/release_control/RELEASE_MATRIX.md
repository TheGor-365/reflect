# Release matrix
Baseline reconciled 2026-12-04. AD6.5c.2 e3628677 CLOSED, 18 successful CI/1 historical skip, AD5 24/24. Active code c252fe576 (+1 exact three replacements), local 25/25 and guarded non-force publication closed; exact code CI CLOSED 18 success/1 scope skip, AD5 matrix 47399565287 24/24, no pending/failure. Governance PR141 merged at f29aa505, exact eight Markdown additions; docs-only CI snapshot {"skipped":1,"queued":1,"success":17}; checkpoint update containing this matrix is docs-only. Last code-changing HEAD c252fe576 already green. Candidate a58e1e41 has five files, local validation pending; no deployment. Historic distance counts below anchored to b14b60a4, not refreshed release claims.
| Surface | Exact version/evidence | Status |
|---|---|---|
| Active GitHub | c252fe57652d4c3504a0997f37ab34af9cbad0ef / PR140 draft, local 25/25; CI closed 18 success/1 skip, AD5 47399565287 24/24 | published source; no runtime activation |
| Local review | 7198fb859bd5f44bf9a9f26b62ba0fe683dfd704 | original worktree unchanged per owner publication postflight; no new clean-state claim |
| Desktop main | b3a72c240bd193e89346a0a5655861cc726f4d61 | old local main, active +1768 relative to anchor |
| Firebase Hosting staging | d5fad3c9dc8832db2f069b43b52abdd1a724a786 historical owner 24 Nov | exact current live artifact not independently verified, active +346 |
| Railway staging API | 1c4c121e0e449f1a9360e4fb4588dcf58352e699, deployment eb4d9244-6d37-48ca-a56e-bc7c9e17492e, 17 Nov, online 1/1 | diverged +550/-11 active vs API |
| Firebase Rules / indexes / Functions / Auth config | actual hosted versions unknown | P0 inventory/compatibility gate |
| Commercial production | distinct deployment/real paid transaction not verified | not released as paid MVP |
Known staging URLs: https://reflect-ai-staging.web.app and https://reflect-ai-api-staging.up.railway.app/healthz. Prior remote browser fetch failed, not proof of outage. 
For each release record immutable RC SHA(s), component artifact IDs, schema/rules versions and backward compatibility, flags (no secret values), CI required results, staging/production URLs/IDs/times, real browser synthetic scenario evidence, owner approval, rollback SHA/artifact, health/error rates, post-deploy smoke, release scope. No date or SHA invented. Production max target 7d and staging 48h per EXECUTION; actual lag in elapsed time and commits tracked separately. No direct switch of Railway to PR140 without reconciling unique 11 commits.
