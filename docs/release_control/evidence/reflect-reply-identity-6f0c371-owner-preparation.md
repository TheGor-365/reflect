# A6 — exact 6f0c371 owner artifact preparation

2026-12-12. Operational handoff for the existing CURRENT.md release barrier, not a separate plan or new authorization. Exact qualified release `6f0c37191f5a0d84d60d9a4757edf4ea2f6d0029`, pinned `release/reflect-reply-identity-6f0c371-2026-12-12`. Retain live backend `426919d16940cdb50f88527c9357715c4af69ced`. Exact source CI and synthetic compatibility already accepted in RELEASE_MATRIX. Do not build integration/docs HEAD. No Rules, Railway, IAM, secret, user-data or paid request changes.

Owner terminal 2026-12-12 reported Bash syntax error at `;;` before preparation. The original case syntax parses in isolation; exact cause of pasted input failure is unverified. Revised block removes case/semicolon syntax and passes local `bash -n` and embedded `node --check` (syntax only, not owner execution). Use this corrected block, not the previous pasted command.

Owner action: open a terminal **inside the existing dedicated clean Reflect checkout previously used for staging preparation**, with existing ignored `.env.staging.local`. No HOME search, clone, reset, clean, or config replacement. This command verifies the checkout and existing effective public config before building; it stops if any precondition fails. It prepares only, not deploys. If an exact already-prepared 6f0c371 artifact exists, reuse it instead of rebuilding and verify against the same manifest rules.

```bash
bash <<'BASH'
set -euo pipefail
SHA=6f0c37191f5a0d84d60d9a4757edf4ea2f6d0029
REF=release/reflect-reply-identity-6f0c371-2026-12-12
ARCHIVE=docs/release_control/evidence/reflect-synthetic-ai-a3ca879-owner-manifest.json
cd "$HOME/Рабочий стол/react/reflect-release-c16fa10"
ORIGIN=$(git remote get-url origin)
if [[ "$ORIGIN" != 'https://github.com/TheGor-365/reflect' &&
      "$ORIGIN" != 'https://github.com/TheGor-365/reflect.git' &&
      "$ORIGIN" != 'git@github.com:TheGor-365/reflect.git' &&
      "$ORIGIN" != 'ssh://git@github.com/TheGor-365/reflect.git' ]]
then
  echo 'STOP: unexpected origin'
  exit 1
fi
if [[ -n "$(git status --porcelain)" ]]
then
  echo 'STOP: dirty worktree'
  exit 1
fi
test -f .env.staging.local
git check-ignore -q .env.staging.local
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

### Verify the existing exact artifact (no deploy)

After successful preparation, run from the **same checkout**. Set the two shell values to the actual directory and raw manifest SHA256 emitted by the preparation command. This does not build again or publish. It verifies the actual five files using the exact guard traversal/hash contract, not the synthetic CI bundle.

```bash
ARTIFACT='/tmp/reflect-synthetic-ai-REPLACE_WITH_ACTUAL_DIRECTORY'
MANIFEST_SHA256='REPLACE_WITH_ACTUAL_64_HEX_DIGEST'
ASDF_NODEJS_VERSION=22.23.5 node - "$ARTIFACT" "$MANIFEST_SHA256" <<'JS'
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const assert=require('node:assert/strict');
const cp=require('node:child_process');
const [dir,expected]=process.argv.slice(2);
const sha='6f0c37191f5a0d84d60d9a4757edf4ea2f6d0029';
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
assert.equal(cp.execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),sha);
assert.equal(cp.execFileSync('git',['status','--porcelain'],{encoding:'utf8'}).trim(),'');
assert.match(dir,/^\/tmp\/reflect-synthetic-ai-[A-Za-z0-9]+$/);
assert.match(expected,/^[a-f0-9]{64}$/);
assert(fs.lstatSync(dir).isDirectory()&&!fs.lstatSync(dir).isSymbolicLink());
assert.equal(fs.realpathSync(dir),dir);
const readFile=(file)=>{
  const stat=fs.lstatSync(file);
  assert(stat.isFile()&&!stat.isSymbolicLink());
  return fs.readFileSync(file);
};
const archive=readFile('docs/release_control/evidence/reflect-synthetic-ai-a3ca879-owner-manifest.json');
assert.equal(hash(archive),'a930bd4fa2889c009245be802d928845c7fb1dcbd8b3374a13d27cdeebd67ae3');
const baseline=JSON.parse(archive);
const raw=readFile(path.join(dir,'manifest.json'));
assert.equal(hash(raw),expected);
const actual=JSON.parse(raw);
assert.equal(actual.sourceHead,sha);
assert.match(actual.distSha256,/^[a-f0-9]{64}$/);
assert.deepEqual(actual,{...baseline,sourceHead:sha,distSha256:actual.distSha256});
assert.equal(hash(readFile(path.join(dir,'firebase.staging.json'))),actual.hostingConfigSha256);
const dist=path.join(dir,'dist');
assert(fs.lstatSync(dist).isDirectory()&&!fs.lstatSync(dist).isSymbolicLink());
const entries=[];
function walk(relative){
  for(const name of fs.readdirSync(path.join(dist,relative)).sort()){
    const next=relative?relative+'/'+name:name;
    const file=path.join(dist,next);
    const stat=fs.lstatSync(file);
    assert(!stat.isSymbolicLink());
    if(stat.isDirectory())walk(next);
    else entries.push([next,hash(readFile(file))]);
  }
}
walk('');
assert.equal(entries.length,5);
assert(entries.some(([name])=>name==='index.html'));
assert.equal(hash(JSON.stringify(entries)),actual.distSha256);
console.log('ARTIFACT_COMPATIBILITY_PASS');
console.log('OWNER_ARTIFACT_BYTES_PASS: 5/5');
console.log('VERIFIED_SOURCE='+sha);
console.log('VERIFIED_MANIFEST_SHA256='+expected);
console.log('ARTIFACT_READY_NO_DEPLOY');
JS
```

Return the safe PASS markers (or exact redacted failure). The script is a static continuation of the existing release guard contract; owner-local execution has not been observed. It intentionally stops before publication. Do not substitute the integration SHA or bypass any failed check.

**2026-12-12 owner preparation CLOSED:** exact artifact `/tmp/reflect-synthetic-ai-kqxYZf`, manifest SHA256 `f2adcca61f2a8671dfe9bd519a0c854f5613bc220e6d5b9115fa282471cb836b`, dist `7e7b8b643e6afcc047ca3ac25d04480545158af7ff8b389fc8d02dec0ab3c0d2`. The reconstructed archive `reflect-synthetic-ai-6f0c371-owner-manifest.json` matches the owner-reported manifest digest. Do not rerun preparation. Use the [exact verification and scoped Hosting publication script](reflect-6f0c371-verify-publish.sh) only for this artifact, once the owner elects to publish. It verifies local bytes/config before publishing, then reads decoded HTTPS bytes 5/5. If publish already succeeded but byte readback fails, do not blindly republish; diagnose/read back the existing release. No backend/Rules changes. Local script syntax checked; owner execution not observed.

**2026-12-12 publication CLOSED:** owner ARTIFACT_COMPATIBILITY_PASS, OWNER_ARTIFACT_BYTES_PASS 5/5, Hosting-only Deploy complete, LIVE_HOSTING_FILES_PASS 5/5, REPLY_IDENTITY_FRONTEND_RELEASE_PASS. Exact file hashes recorded in RELEASE_MATRIX. Do not execute the publication script again absent a newly authorized release. Proceed with affected hosted UI acceptance in the existing synthetic personal conversation.
