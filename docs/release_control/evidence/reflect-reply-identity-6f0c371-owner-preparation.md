# A6 — exact 6f0c371 owner artifact preparation

2026-12-12. Operational handoff for the existing CURRENT.md release barrier, not a separate plan or new authorization. Exact qualified release `6f0c37191f5a0d84d60d9a4757edf4ea2f6d0029`, pinned `release/reflect-reply-identity-6f0c371-2026-12-12`. Retain live backend `426919d16940cdb50f88527c9357715c4af69ced`. Exact source CI and synthetic compatibility already accepted in RELEASE_MATRIX. Do not build integration/docs HEAD. No Rules, Railway, IAM, secret, user-data or paid request changes.

Owner action: open a terminal **inside the existing dedicated clean Reflect checkout previously used for staging preparation**, with existing ignored `.env.staging.local`. No HOME search, clone, reset, clean, or config replacement. This command verifies the checkout and existing effective public config before building; it stops if any precondition fails. It prepares only, not deploys. If an exact already-prepared 6f0c371 artifact exists, reuse it instead of rebuilding and verify against the same manifest rules.

```bash
bash <<'BASH'
set -euo pipefail
SHA=6f0c37191f5a0d84d60d9a4757edf4ea2f6d0029
REF=release/reflect-reply-identity-6f0c371-2026-12-12
ARCHIVE=docs/release_control/evidence/reflect-synthetic-ai-a3ca879-owner-manifest.json
ROOT=$(git rev-parse --show-toplevel)
cd "$ROOT"
ORIGIN=$(git remote get-url origin)
case "$ORIGIN" in
  https://github.com/TheGor-365/reflect|https://github.com/TheGor-365/reflect.git|git@github.com:TheGor-365/reflect.git|ssh://git@github.com/TheGor-365/reflect.git) ;;
  *) echo 'STOP: unexpected origin'; exit 1 ;;
esac
STATUS=$(git status --porcelain)
test -z "$STATUS" || { echo 'STOP: dirty worktree'; exit 1; }
test -f .env.staging.local && git check-ignore -q .env.staging.local
git fetch --no-tags origin "refs/heads/$REF"
test "$(git rev-parse FETCH_HEAD)" = "$SHA"
git switch --detach "$SHA"
test "$(git rev-parse HEAD)" = "$SHA"
export ASDF_NODEJS_VERSION=22.23.5
test "$(node --version)" = v22.23.5
test "$(npm --version)" = 10.9.9
printf '%s  %s\n' a930bd4fa2889c009245be802d928845c7fb1dcbd8b3374a13d27cdeebd67ae3 "$ARCHIVE" | sha256sum -c -
npm ci
node --input-type=module <<'JS'
import fs from 'node:fs';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {loadEnv} from 'vite';
import guard from './scripts/staging-release-guard.cjs';
const prior=JSON.parse(fs.readFileSync('docs/release_control/evidence/reflect-synthetic-ai-a3ca879-owner-manifest.json','utf8'));
const env={...loadEnv('staging',process.cwd(),'VITE_'),...guard.SYNTHETIC_AI_FLAGS};
const digest=crypto.createHash('sha256').update(JSON.stringify(Object.entries(env).sort(([a],[b])=>a.localeCompare(b)))).digest('hex');
assert.equal(digest,prior.publicConfigSha256,'STOP: effective public config differs');
console.log('PUBLIC_CONFIG_MATCH');
JS
REFLECT_STAGING_EXPECTED_SHA="$SHA" node scripts/staging-release-guard.cjs --prepare-synthetic-ai
BASH
```

Return only the safe `PUBLIC_CONFIG_MATCH`, `C1_S3_SYNTHETIC_AI_OWNER_MANIFEST_SHA256`, and `C1_S3_SYNTHETIC_AI_OWNER_ARTIFACT_PREPARED` output (or exact redacted error). No dotenv contents, credentials, tokens or keys. The new artifact is private local `/tmp/reflect-synthetic-ai-*`; `deployable:false` is expected, not deployment authorization.

Next gate (not performed by this command): compare every owner manifest field except `sourceHead` and `distSha256` against archived a3ca879; verify exact pinned SHA, actual manifest bytes/hash, copied Hosting config, recursively sorted five-file aggregate digest and no symlinks. Only after compatibility and scoped release decision publish existing artifact Hosting-only via process-local `ASDF_NODEJS_VERSION=22.23.4 firebase deploy --project reflect-ai-staging --config firebase.staging.json --only hosting --non-interactive` from its directory. Verify decoded public HTTPS bytes 5/5 with distinct cache-busting queries and `curl --compressed`, then affected live acceptance. No backend publication: account-wide execution identity disposition P0 remains open. Do not repeat accepted prior release work.
