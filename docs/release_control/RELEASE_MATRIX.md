# Release matrix
Baseline checked 2026-12-04, refresh per release. Subsequent active HEAD e362867792418d0f31aee9b5212c00e2b0f52c09 (+1 over anchor), exact two coordinator files; CI rechecked 18 success, 1 scope skip, 0 failed; AD6.5c.2 closed. Relative to historical Firebase anchor +347; Railway +551/-11 by ancestry, pending refreshed deployment verification. Earlier rows below refer to original audit anchor.
| Surface | Exact version/evidence | Status |
|---|---|---|
| Active GitHub | b14b60a4eb82d5c240c76acb2cd7df6b8e8eccab / PR140 draft, 18 successful CI/1 skipped/0 failed, AD5 24/24 | scoped CI, not runtime |
| Local review | 7198fb859bd5f44bf9a9f26b62ba0fe683dfd704 | clean detached, 15 behind anchor |
| Desktop main | b3a72c240bd193e89346a0a5655861cc726f4d61 | old local main, active +1768 relative to anchor |
| Firebase Hosting staging | d5fad3c9dc8832db2f069b43b52abdd1a724a786 historical owner 24 Nov | exact current live artifact not independently verified, active +346 |
| Railway staging API | 1c4c121e0e449f1a9360e4fb4588dcf58352e699, deployment eb4d9244-6d37-48ca-a56e-bc7c9e17492e, 17 Nov, online 1/1 | diverged +550/-11 active vs API |
| Firebase Rules / indexes / Functions / Auth config | actual hosted versions unknown | P0 inventory/compatibility gate |
| Commercial production | distinct deployment/real paid transaction not verified | not released as paid MVP |
Known staging URLs: https://reflect-ai-staging.web.app and https://reflect-ai-api-staging.up.railway.app/healthz. Prior remote browser fetch failed, not proof of outage. 
For each release record immutable RC SHA(s), component artifact IDs, schema/rules versions and backward compatibility, flags (no secret values), CI required results, staging/production URLs/IDs/times, real browser synthetic scenario evidence, owner approval, rollback SHA/artifact, health/error rates, post-deploy smoke, release scope. No date or SHA invented. Production max target 7d and staging 48h per EXECUTION; actual lag in elapsed time and commits tracked separately. No direct switch of Railway to PR140 without reconciling unique 11 commits.
