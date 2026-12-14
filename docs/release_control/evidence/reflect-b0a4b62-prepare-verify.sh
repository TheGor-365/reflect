set -euo pipefail
cd "$HOME/Рабочий стол/react/reflect-release-c16fa10"
SHA=b0a4b6218a5989ff50d0ea4a0b5479823f6c23bf
REF=release/reflect-session-privacy-motion-2026-12-14
ORIGIN=$(git remote get-url origin)
if [[ "$ORIGIN" != 'https://github.com/TheGor-365/reflect' &&
      "$ORIGIN" != 'https://github.com/TheGor-365/reflect.git' &&
      "$ORIGIN" != 'git@github.com:TheGor-365/reflect.git' &&
      "$ORIGIN" != 'ssh://git@github.com/TheGor-365/reflect.git' ]]
then
  echo 'STOP: unexpected origin'
  exit 1
fi
test -z "$(git status --porcelain)" || { echo 'STOP: dirty worktree'; exit 1; }
test -f .env.staging.local
git check-ignore -q .env.staging.local
git fetch --no-tags origin "refs/heads/$REF"
test "$(git rev-parse FETCH_HEAD)" = "$SHA"
git switch --detach "$SHA"
test "$(git rev-parse HEAD)" = "$SHA"
export ASDF_NODEJS_VERSION=22.23.5
test "$(node --version)" = v22.23.5
test "$(npm --version)" = 10.9.9
npm ci
REFLECT_STAGING_EXPECTED_SHA="$SHA" node --input-type=module <<'JS'
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import {loadEnv} from 'vite';
import guard from './scripts/staging-release-guard.cjs';
const sha='b0a4b6218a5989ff50d0ea4a0b5479823f6c23bf';
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const baselineRaw=cp.execFileSync('git',['show','cb17845efc17ce972b4ee77d47c1d105b27cc5de:docs/release_control/evidence/reflect-synthetic-ai-6f0c371-owner-manifest.json']);
assert.equal(hash(baselineRaw),'f2adcca61f2a8671dfe9bd519a0c854f5613bc220e6d5b9115fa282471cb836b','STOP: archive hash differs');
const baseline=JSON.parse(baselineRaw);
const env={...loadEnv('staging',process.cwd(),'VITE_'),...guard.SYNTHETIC_AI_FLAGS};
assert.equal(hash(JSON.stringify(Object.entries(env).sort(([a],[b])=>a.localeCompare(b)))),baseline.publicConfigSha256,'STOP: effective public config differs');
console.log('PUBLIC_CONFIG_MATCH');
const output=cp.execFileSync(process.execPath,['scripts/staging-release-guard.cjs','--prepare-synthetic-ai'],{encoding:'utf8',stdio:['ignore','pipe','inherit'],env:{...process.env,REFLECT_STAGING_EXPECTED_SHA:sha}});
process.stdout.write(output);
const lines=output.split('\n');
const prefix='C1_S3_SYNTHETIC_AI_OWNER_ARTIFACT_PREPARED=';
const hashPrefix='C1_S3_SYNTHETIC_AI_OWNER_MANIFEST_SHA256=';
const marker=lines.filter(line=>line.startsWith(prefix));
const digests=lines.filter(line=>line.startsWith(hashPrefix));
assert.equal(marker.length,1);
assert.equal(digests.length,1);
const {directory:dir,...reported}=JSON.parse(marker[0].slice(prefix.length));
const expected=digests[0].slice(hashPrefix.length);
assert.match(dir,/^\/tmp\/reflect-synthetic-ai-[A-Za-z0-9]+$/);
assert.match(expected,/^[a-f0-9]{64}$/);
assert.equal(fs.realpathSync(dir),dir);
const read=file=>{
  const stat=fs.lstatSync(file);
  assert(stat.isFile()&&!stat.isSymbolicLink());
  return fs.readFileSync(file);
};
const raw=read(path.join(dir,'manifest.json'));
assert.equal(hash(raw),expected);
const actual=JSON.parse(raw);
assert.deepEqual(actual,reported);
assert.match(actual.distSha256,/^[a-f0-9]{64}$/);
assert.deepEqual(actual,{...baseline,sourceHead:sha,distSha256:actual.distSha256});
assert.equal(hash(read(path.join(dir,'firebase.staging.json'))),actual.hostingConfigSha256);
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
    else entries.push([next,hash(read(file))]);
  }
}
walk('');
assert.equal(entries.length,5);
assert(entries.some(([name])=>name==='index.html'));
assert.equal(hash(JSON.stringify(entries)),actual.distSha256);
console.log('ARTIFACT_COMPATIBILITY_PASS');
console.log('OWNER_ARTIFACT_BYTES_PASS: 5/5');
console.log('ARTIFACT_READY_NO_DEPLOY');
JS
