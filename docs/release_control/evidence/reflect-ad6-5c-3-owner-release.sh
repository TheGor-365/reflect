#!/usr/bin/env bash
set -euo pipefail

REPO='TheGor-365/reflect'
REF='release/reflect-ad6-5c-3-ui-2026-12-15'

if [[ "${1:-}" == '--prepare' ]]; then
  EXPECTED_SHA="${2:-}"
  [[ "$EXPECTED_SHA" =~ ^[a-f0-9]{40}$ ]] || { echo 'STOP: pass the exact approved PR #143 HEAD SHA.'; exit 1; }
  ROOT="$(git rev-parse --show-toplevel)"
  ORIGIN="$(git -C "$ROOT" remote get-url origin)"
  case "$ORIGIN" in
    "https://github.com/$REPO"|"https://github.com/$REPO.git"|"git@github.com:$REPO.git"|"ssh://git@github.com/$REPO.git") ;;
    *) echo 'STOP: unexpected origin'; exit 1 ;;
  esac
  test -z "$(git -C "$ROOT" status --porcelain)" || { echo 'STOP: source worktree is dirty'; exit 1; }

  if [[ -f "$ROOT/.env.staging.local" ]]; then
    ENV_SOURCE="$ROOT/.env.staging.local"
  elif [[ -f "$HOME/Рабочий стол/react/reflect-release-c16fa10/.env.staging.local" ]]; then
    ENV_SOURCE="$HOME/Рабочий стол/react/reflect-release-c16fa10/.env.staging.local"
  else
    echo 'STOP: existing owner .env.staging.local was not found; do not recreate or paste its values.'
    exit 1
  fi
  git -C "$(dirname "$ENV_SOURCE")" check-ignore -q .env.staging.local || { echo 'STOP: source staging config is not Git-ignored'; exit 1; }

  git -C "$ROOT" fetch --no-tags origin "refs/heads/$REF"
  test "$(git -C "$ROOT" rev-parse FETCH_HEAD)" = "$EXPECTED_SHA" || { echo 'STOP: remote release branch does not equal the approved SHA'; exit 1; }

  WORKTREE="$HOME/Рабочий стол/react/reflect-release-ad6-5c-3-${EXPECTED_SHA:0:7}"
  if [[ -e "$WORKTREE" ]]; then
    [[ ! -L "$WORKTREE" ]] || { echo 'STOP: candidate worktree path is a symlink'; exit 1; }
    TOP="$(git -C "$WORKTREE" rev-parse --show-toplevel 2>/dev/null || true)"
    test "$TOP" = "$WORKTREE" || { echo 'STOP: candidate path exists but is not the expected Git worktree'; exit 1; }
    test "$(git -C "$WORKTREE" rev-parse HEAD)" = "$EXPECTED_SHA" || { echo 'STOP: existing candidate worktree has another HEAD'; exit 1; }
    test -z "$(git -C "$WORKTREE" status --porcelain)" || { echo 'STOP: existing candidate worktree is dirty'; exit 1; }
  else
    mkdir -p "$(dirname "$WORKTREE")"
    git -C "$ROOT" worktree add --detach "$WORKTREE" "$EXPECTED_SHA"
  fi

  if [[ ! -f "$WORKTREE/.env.staging.local" ]]; then
    install -m 600 "$ENV_SOURCE" "$WORKTREE/.env.staging.local"
  fi
  git -C "$WORKTREE" check-ignore -q .env.staging.local || { echo 'STOP: candidate staging config is not Git-ignored'; exit 1; }

  (
    cd "$WORKTREE"
    export ASDF_NODEJS_VERSION=22.23.5
    test "$(node --version)" = 'v22.23.5' || { echo 'STOP: Node must be v22.23.5'; exit 1; }
    test "$(npm --version)" = '10.9.9' || { echo 'STOP: npm must be 10.9.9'; exit 1; }
    npm ci
    OUTPUT="$(REFLECT_STAGING_EXPECTED_SHA="$EXPECTED_SHA" node scripts/staging-release-guard.cjs --prepare-synthetic-ai)"
    printf '%s\n' "$OUTPUT"
    node - "$OUTPUT" "$EXPECTED_SHA" "$WORKTREE" <<'JS'
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const assert=require('node:assert/strict');
const guard=require('./scripts/staging-release-guard.cjs');
const [output,sha,root]=process.argv.slice(2);
const lines=output.split(/\r?\n/);
const one=prefix=>{const found=lines.filter(line=>line.startsWith(prefix));assert.equal(found.length,1,'Missing or duplicate '+prefix);return found[0].slice(prefix.length);};
const prepared=JSON.parse(one('C1_S3_SYNTHETIC_AI_OWNER_ARTIFACT_PREPARED='));
const expectedDigest=one('C1_S3_SYNTHETIC_AI_OWNER_MANIFEST_SHA256=');
const dir=prepared.directory;
delete prepared.directory;
assert.match(dir,/^\/tmp\/reflect-synthetic-ai-[A-Za-z0-9]+$/);
assert.equal(fs.realpathSync(dir),dir);
assert.match(expectedDigest,/^[a-f0-9]{64}$/);
const hash=data=>crypto.createHash('sha256').update(data).digest('hex');
const read=file=>{const st=fs.lstatSync(file);assert(st.isFile()&&!st.isSymbolicLink(),'Unsafe or missing file: '+file);return fs.readFileSync(file);};
const raw=read(path.join(dir,'manifest.json'));
assert.equal(hash(raw),expectedDigest,'Manifest digest mismatch');
const manifest=JSON.parse(raw);
assert.deepEqual(manifest,prepared,'Printed manifest differs from the archived manifest');
const baseline={
  profile:'synthetic-ai-qa-v1',deployable:false,publicConfigKind:'owner-public-config',
  publicConfigSha256:'6ace185f5296e653aa1f9c05f8807047ecfbd07db2c0953e433b52e22843a646',
  rulesPath:'tests/staging/firestore.prototype-isolation.candidate.rules',
  rulesSha256:'324d5f790e8fa0aa69fda039b89b6031ceef299c6747d1f8d513c71d6b60d038',
  rulesConfigPath:'firebase.prototype-rules.json',
  rulesConfigSha256:'8731582880cd5481a8854ee1e54bacf6cc7a8273080df570facbc55b46d76167',
  hostingConfigSha256:'8efd377d0b59682f751e30a0c1f929af2a2f2250e42a461f5f9fc7af206be295',
  railwayEntrySha256:'29bf071d0c772d1a6b283167f7428dd9339dacb7801be59e7cf1f4b736b23e70',
  railwayCandidateSha256:'54693cdb86e4ca87a5aed714cc73d537bd47e6d26e471569586056a564e29766',
  lockSha256:'8f2582030ab7509d3225d3e83985a64886a7c92b4acd3418584f3239c739d7e5',
  serverPackageSha256:'f0423438f46daa54f53108abc059f6e294734d64daa540f02ffc331c8ec6b62e',
  serverLockSha256:'e327f203620b7a8af06c1896c9818fbd11067c2c1e59b84e5008d08f6e41bf92',
  toolchain:{node:'v22.23.5',npm:'10.9.9'},
  flags:guard.SYNTHETIC_AI_FLAGS,distFiles:5
};
const {sourceHead,distSha256,...stable}=manifest;
assert.equal(sourceHead,sha,'Manifest source SHA mismatch');
assert.match(distSha256,/^[a-f0-9]{64}$/);
assert.deepEqual(stable,baseline,'Candidate configuration differs from the accepted b0a4b62 staging baseline');
const entries=[];
const dist=path.join(dir,'dist');
const rootStat=fs.lstatSync(dist);
assert(rootStat.isDirectory()&&!rootStat.isSymbolicLink());
function walk(rel){
  for(const name of fs.readdirSync(path.join(dist,rel)).sort()){
    const next=rel?rel+'/'+name:name;
    const file=path.join(dist,next);
    const st=fs.lstatSync(file);
    assert(!st.isSymbolicLink(),'Symlink in candidate dist');
    if(st.isDirectory())walk(next);
    else entries.push([next,hash(read(file))]);
  }
}
walk('');
assert.equal(entries.length,5);
assert(entries.some(([name])=>name==='index.html'));
assert.equal(hash(JSON.stringify(entries)),distSha256,'Candidate dist aggregate mismatch');
for(const [relative,field] of [
  ['firebase.staging.json','hostingConfigSha256'],
  ['firebase.prototype-rules.json','rulesConfigSha256'],
  ['tests/staging/firestore.prototype-isolation.candidate.rules','rulesSha256']
]){
  assert.equal(hash(read(path.join(dir,relative))),manifest[field],relative+' hash mismatch');
}
for(const [relative,field] of [
  ['server/railway/index.cjs','railwayEntrySha256'],
  ['server/railway/accountRuntimeCandidate.cjs','railwayCandidateSha256'],
  ['package-lock.json','lockSha256'],
  ['server/package.json','serverPackageSha256'],
  ['server/package-lock.json','serverLockSha256']
]){
  assert.equal(hash(read(path.join(root,relative))),manifest[field],relative+' source hash mismatch');
}
console.log('ARTIFACT_COMPATIBILITY_PASS');
console.log('OWNER_ARTIFACT_BYTES_PASS: 5/5');
console.log('ARTIFACT_READY_NO_DEPLOY');
console.log('OWNER_ARTIFACT_DIR='+dir);
console.log('OWNER_MANIFEST_SHA256='+expectedDigest);
console.log('OWNER_DIST_SHA256='+distSha256);
JS
  )
  exit 0
fi

if [[ "${1:-}" == '--publish-existing' || "${1:-}" == '--readback-only' ]]; then
  MODE="$1"
  ARTIFACT="${2:-}"
  MANIFEST_SHA256="${3:-}"
  [[ $# -eq 3 ]] || { echo 'STOP: expected MODE ARTIFACT_DIR MANIFEST_SHA256'; exit 1; }
  [[ "$MANIFEST_SHA256" =~ ^[a-f0-9]{64}$ ]] || { echo 'STOP: invalid manifest SHA256'; exit 1; }
  ROOT="$(git rev-parse --show-toplevel)"
  SHA="$(git -C "$ROOT" rev-parse HEAD)"
  ORIGIN="$(git -C "$ROOT" remote get-url origin)"
  case "$ORIGIN" in
    "https://github.com/$REPO"|"https://github.com/$REPO.git"|"git@github.com:$REPO.git"|"ssh://git@github.com/$REPO.git") ;;
    *) echo 'STOP: unexpected origin'; exit 1 ;;
  esac
  test -z "$(git -C "$ROOT" status --porcelain)" || { echo 'STOP: candidate worktree is dirty'; exit 1; }
  git -C "$ROOT" fetch --no-tags origin "refs/heads/$REF"
  test "$(git -C "$ROOT" rev-parse FETCH_HEAD)" = "$SHA" || { echo 'STOP: candidate worktree is not the current approved release branch HEAD'; exit 1; }
  cd "$ROOT"
  export ASDF_NODEJS_VERSION=22.23.5
  test "$(node --version)" = 'v22.23.5' || { echo 'STOP: Node must be v22.23.5'; exit 1; }
  test "$(npm --version)" = '10.9.9' || { echo 'STOP: npm must be 10.9.9'; exit 1; }
  FIREBASE_VERSION="$(ASDF_NODEJS_VERSION=22.23.4 firebase --version)"
  test "$FIREBASE_VERSION" = '15.34.2' || { echo 'STOP: expected Firebase CLI 15.34.2 under Node 22.23.4'; exit 1; }

  node - "$ARTIFACT" "$MANIFEST_SHA256" "$MODE" "$SHA" <<'JS'
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const assert=require('node:assert/strict');
const cp=require('node:child_process');
const guard=require('./scripts/staging-release-guard.cjs');
const [dir,expectedDigest,mode,sha]=process.argv.slice(2);
const hash=data=>crypto.createHash('sha256').update(data).digest('hex');
const read=file=>{const st=fs.lstatSync(file);assert(st.isFile()&&!st.isSymbolicLink(),'Unsafe or missing file: '+file);return fs.readFileSync(file);};
assert.equal(guard.checkGit(sha),sha,'Candidate checkout is not exact/clean');
guard.checkPrototypeToolchain();
assert.match(dir,/^\/tmp\/reflect-synthetic-ai-[A-Za-z0-9]+$/);
assert.equal(fs.realpathSync(dir),dir);
const raw=read(path.join(dir,'manifest.json'));
assert.equal(hash(raw),expectedDigest,'Manifest SHA256 mismatch');
const manifest=JSON.parse(raw);
const baseline={
  profile:'synthetic-ai-qa-v1',deployable:false,publicConfigKind:'owner-public-config',
  publicConfigSha256:'6ace185f5296e653aa1f9c05f8807047ecfbd07db2c0953e433b52e22843a646',
  rulesPath:'tests/staging/firestore.prototype-isolation.candidate.rules',
  rulesSha256:'324d5f790e8fa0aa69fda039b89b6031ceef299c6747d1f8d513c71d6b60d038',
  rulesConfigPath:'firebase.prototype-rules.json',
  rulesConfigSha256:'8731582880cd5481a8854ee1e54bacf6cc7a8273080df570facbc55b46d76167',
  hostingConfigSha256:'8efd377d0b59682f751e30a0c1f929af2a2f2250e42a461f5f9fc7af206be295',
  railwayEntrySha256:'29bf071d0c772d1a6b283167f7428dd9339dacb7801be59e7cf1f4b736b23e70',
  railwayCandidateSha256:'54693cdb86e4ca87a5aed714cc73d537bd47e6d26e471569586056a564e29766',
  lockSha256:'8f2582030ab7509d3225d3e83985a64886a7c92b4acd3418584f3239c739d7e5',
  serverPackageSha256:'f0423438f46daa54f53108abc059f6e294734d64daa540f02ffc331c8ec6b62e',
  serverLockSha256:'e327f203620b7a8af06c1896c9818fbd11067c2c1e59b84e5008d08f6e41bf92',
  toolchain:{node:'v22.23.5',npm:'10.9.9'},
  flags:guard.SYNTHETIC_AI_FLAGS,distFiles:5
};
const {sourceHead,distSha256,...stable}=manifest;
assert.equal(sourceHead,sha,'Artifact source SHA differs from the exact release checkout');
assert.match(distSha256,/^[a-f0-9]{64}$/);
assert.deepEqual(stable,baseline,'Artifact configuration differs from accepted b0a4b62 baseline');
const entries=[];
const dist=path.join(dir,'dist');
const dst=fs.lstatSync(dist);
assert(dst.isDirectory()&&!dst.isSymbolicLink());
function walk(rel){
  for(const name of fs.readdirSync(path.join(dist,rel)).sort()){
    const next=rel?rel+'/'+name:name;
    const file=path.join(dist,next);
    const st=fs.lstatSync(file);
    assert(!st.isSymbolicLink(),'Symlink in candidate dist');
    if(st.isDirectory())walk(next);
    else entries.push([next,hash(read(file))]);
  }
}
walk('');
assert.equal(entries.length,5);
assert(entries.some(([name])=>name==='index.html'));
assert.equal(hash(JSON.stringify(entries)),distSha256,'Candidate dist aggregate mismatch');
for(const [relative,field] of [
  ['firebase.staging.json','hostingConfigSha256'],
  ['firebase.prototype-rules.json','rulesConfigSha256'],
  ['tests/staging/firestore.prototype-isolation.candidate.rules','rulesSha256']
]) assert.equal(hash(read(path.join(dir,relative))),manifest[field],relative+' hash mismatch');
for(const [relative,field] of [
  ['server/railway/index.cjs','railwayEntrySha256'],
  ['server/railway/accountRuntimeCandidate.cjs','railwayCandidateSha256'],
  ['package-lock.json','lockSha256'],
  ['server/package.json','serverPackageSha256'],
  ['server/package-lock.json','serverLockSha256']
]) assert.equal(hash(read(path.join(process.cwd(),relative))),manifest[field],relative+' source hash mismatch');
const candidate=Object.fromEntries(entries);
const baselineFiles={
  'assets/index-Bjd33Q_o.css':'32dafcb7d099870fc99eb1fd408ce5002dcc646a87c1f0d53fca8b71a5f4a724',
  'assets/index-o7IuPY8J.js':'b93b572c5c677fe8d9aa854df1faaae132554bab47ea44ed200593aa341e856c',
  'assets/sessionDeletionService-ChrTpMQU.js':'06a45f10280fecba2eeecc6c54275fa06eb699f1171f00b0f030873f52d7d93b',
  'favicon.svg':'8d728dd16295aa14fc77d0e2042b215ae1d33ddd38a1718af1647c9313018fe5',
  'index.html':'5f670df38e9e61b915b71453ee7aaddd35322ba09ad3c698875a941bd22609ba'
};
assert.equal(candidate['index.html']===baselineFiles['index.html'],false,'Candidate index is identical to previous release; stop');
function fetchPublic(name){
  const url='https://reflect-ai-staging.web.app/'+name.split('/').map(encodeURIComponent).join('/')+'?release=ad6-5c-3-'+crypto.randomUUID();
  const raw=cp.execFileSync('curl',['--silent','--show-error','--compressed','--max-time','45',
    '-H','Cache-Control: no-cache','-H','Pragma: no-cache','-w','\n%{http_code}',url],
    {maxBuffer:16*1024*1024});
  const cut=raw.lastIndexOf(Buffer.from('\n'));
  assert(cut>=0,'Missing HTTP status from Hosting readback');
  const status=raw.subarray(cut+1).toString().trim();
  const body=raw.subarray(0,cut);
  assert(['200','404'].includes(status),'Unexpected Hosting HTTP status '+status+' for '+name);
  return {status,digest:status==='200'?hash(body):null};
}
function verify(files,label){
  for(const [name,digest] of Object.entries(files)){
    const actual=fetchPublic(name);
    assert.equal(actual.status,'200',label+' missing '+name);
    assert.equal(actual.digest,digest,label+' SHA256 mismatch '+name);
    process.stdout.write('FILE_PASS: '+name+' '+digest+'\n');
  }
}
const liveIndex=fetchPublic('index.html');
assert.equal(liveIndex.status,'200','Current Hosting index is unavailable');
if(liveIndex.digest===candidate['index.html']){
  verify(candidate,'Candidate Hosting');
  console.log('HOSTING_ALREADY_AT_CANDIDATE_NO_REDEPLOY');
}else if(liveIndex.digest===baselineFiles['index.html']){
  verify(baselineFiles,'Previous b0a4b62 Hosting baseline');
  console.log('HOSTING_PREVIOUS_RELEASE_MATCH');
  if(mode==='--readback-only')throw new Error('Readback-only mode: candidate is not published; no deployment performed');
  cp.execFileSync('firebase',['deploy','--project','reflect-ai-staging','--config','firebase.staging.json','--only','hosting','--non-interactive'],
    {cwd:dir,stdio:'inherit',env:{...process.env,ASDF_NODEJS_VERSION:'22.23.4'}});
  verify(candidate,'Published candidate Hosting');
}else{
  throw new Error('Current Hosting index matches neither the approved b0a4b62 baseline nor this exact candidate; STOP without deployment');
}
console.log('LIVE_HOSTING_FILES_PASS: 5/5');
console.log('AD6_5C_3_FRONTEND_RELEASE_PASS');
JS
  exit 0
fi

echo 'Usage: --prepare EXPECTED_SHA | --publish-existing ARTIFACT_DIR MANIFEST_SHA256 | --readback-only ARTIFACT_DIR MANIFEST_SHA256'
exit 2
