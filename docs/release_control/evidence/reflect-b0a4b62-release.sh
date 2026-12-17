set -euo pipefail
cd "$HOME/Рабочий стол/react/reflect-release-c16fa10"
export ASDF_NODEJS_VERSION=22.23.5
test "$(node --version)" = v22.23.5
if [[ "$#" = 1 && "$1" = '--prepare-and-publish' ]]
then
  PREP='docs/release_control/evidence/reflect-b0a4b62-prepare-verify.sh'
  PREP_COMMIT=a91b9682f05a353c26dd2b8f0ee8f526a357eb21
  test "$(git rev-parse "$PREP_COMMIT:$PREP")" = 95b1a64526bc534b5d76def30490521ba372cf0e
  if ! OUTPUT=$(git show "$PREP_COMMIT:$PREP" | bash)
  then
    printf '%s\n' "$OUTPUT"
    exit 1
  fi
  printf '%s\n' "$OUTPUT"
  ARTIFACT=$(printf '%s\n' "$OUTPUT" | node -e 'const fs=require("fs"),a=require("assert/strict"),s=fs.readFileSync(0,"utf8").split("\n"),p="C1_S3_SYNTHETIC_AI_OWNER_ARTIFACT_PREPARED=",m=s.filter(x=>x.startsWith(p));a.equal(m.length,1);console.log(JSON.parse(m[0].slice(p.length)).directory)')
  MANIFEST_SHA256=$(printf '%s\n' "$OUTPUT" | node -e 'const fs=require("fs"),a=require("assert/strict"),s=fs.readFileSync(0,"utf8").split("\n"),p="C1_S3_SYNTHETIC_AI_OWNER_MANIFEST_SHA256=",m=s.filter(x=>x.startsWith(p));a.equal(m.length,1);console.log(m[0].slice(p.length))')
elif [[ "$#" = 3 && ( "$1" = '--publish-existing' || "$1" = '--readback-only' ) ]]
then
  ARTIFACT="$2"
  MANIFEST_SHA256="$3"
else
  echo 'STOP: use --prepare-and-publish, --publish-existing DIR SHA256, or --readback-only DIR SHA256'
  exit 1
fi
node - "$ARTIFACT" "$MANIFEST_SHA256" "$1" <<'JS'
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const assert=require('node:assert/strict');
const cp=require('node:child_process');
const [dir,expected,mode]=process.argv.slice(2);
const sha='b0a4b6218a5989ff50d0ea4a0b5479823f6c23bf';
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
assert.equal(cp.execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),sha);
assert.equal(cp.execFileSync('git',['status','--porcelain'],{encoding:'utf8'}).trim(),'');
assert.match(dir,/^\/tmp\/reflect-synthetic-ai-[A-Za-z0-9]+$/);
assert.match(expected,/^[a-f0-9]{64}$/);
assert.equal(fs.realpathSync(dir),dir);
const read=file=>{
  const stat=fs.lstatSync(file);
  assert(stat.isFile()&&!stat.isSymbolicLink());
  return fs.readFileSync(file);
};
const baselineRaw=cp.execFileSync('git',['show','cb17845efc17ce972b4ee77d47c1d105b27cc5de:docs/release_control/evidence/reflect-synthetic-ai-6f0c371-owner-manifest.json']);
assert.equal(hash(baselineRaw),'f2adcca61f2a8671dfe9bd519a0c854f5613bc220e6d5b9115fa282471cb836b');
const baseline=JSON.parse(baselineRaw);
function verifyLocal(){
 const raw=read(path.join(dir,'manifest.json'));
 assert.equal(hash(raw),expected);
 const actual=JSON.parse(raw);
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
 return entries;
}
const entries=verifyLocal();
console.log('ARTIFACT_COMPATIBILITY_PASS');
console.log('OWNER_ARTIFACT_BYTES_PASS: 5/5');
function publicHash(name){
 const url='https://reflect-ai-staging.web.app/'+name.split('/').map(encodeURIComponent).join('/')+'?release=b0a4b62-'+crypto.randomUUID();
 return hash(cp.execFileSync('curl',['--fail','--silent','--show-error','--compressed','--max-time','45',url],{maxBuffer:16*1024*1024}));
}
const index=entries.find(([name])=>name==='index.html')[1];
const current=publicHash('index.html');
if(current===index){
 console.log('HOSTING_ALREADY_AT_CANDIDATE_NO_REDEPLOY');
}else{
 assert.equal(mode!=='--readback-only',true,'STOP: readback-only; candidate not current');
 assert.equal(current,'044c19635a0ed0947319d429d59585080b15a5994038e346471e36ef52090b69','STOP: unexpected current Hosting index; no publication');
 console.log('HOSTING_PREVIOUS_RELEASE_MATCH');
 cp.execFileSync('firebase',['deploy','--project','reflect-ai-staging','--config','firebase.staging.json','--only','hosting','--non-interactive'],{cwd:dir,stdio:'inherit',env:{...process.env,ASDF_NODEJS_VERSION:'22.23.4'}});
}
assert.deepEqual(verifyLocal(),entries);
for(const [name,digest] of entries){
 assert.equal(publicHash(name),digest,'PUBLIC BYTE MISMATCH: '+name);
 console.log('FILE_PASS: '+name+' '+digest);
}
console.log('LIVE_HOSTING_FILES_PASS: 5/5');
console.log('SESSION_PRIVACY_MOTION_FRONTEND_RELEASE_PASS');
JS
