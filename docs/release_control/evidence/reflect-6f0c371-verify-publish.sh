set -euo pipefail
cd "$HOME/Рабочий стол/react/reflect-release-c16fa10"
ARTIFACT='/tmp/reflect-synthetic-ai-kqxYZf'
MANIFEST_SHA256='f2adcca61f2a8671dfe9bd519a0c854f5613bc220e6d5b9115fa282471cb836b'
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
assert.equal(fs.realpathSync(dir),dir);
const read=file=>{
  const stat=fs.lstatSync(file);
  assert(stat.isFile()&&!stat.isSymbolicLink());
  return fs.readFileSync(file);
};
const archive=read('docs/release_control/evidence/reflect-synthetic-ai-a3ca879-owner-manifest.json');
assert.equal(hash(archive),'a930bd4fa2889c009245be802d928845c7fb1dcbd8b3374a13d27cdeebd67ae3');
const baseline=JSON.parse(archive);
const raw=read(path.join(dir,'manifest.json'));
assert.equal(hash(raw),expected);
const actual=JSON.parse(raw);
assert.equal(actual.sourceHead,sha);
assert.equal(actual.distSha256,'7e7b8b643e6afcc047ca3ac25d04480545158af7ff8b389fc8d02dec0ab3c0d2');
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
JS
cd "$ARTIFACT"
ASDF_NODEJS_VERSION=22.23.4 firebase deploy --project reflect-ai-staging --config firebase.staging.json --only hosting --non-interactive
ASDF_NODEJS_VERSION=22.23.5 node --input-type=commonjs <<'JS'
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const assert=require('node:assert/strict');
const cp=require('node:child_process');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const manifest=JSON.parse(fs.readFileSync('manifest.json','utf8'));
const entries=[];
function walk(relative){
  for(const name of fs.readdirSync(path.join('dist',relative)).sort()){
    const next=relative?relative+'/'+name:name;
    const file=path.join('dist',next);
    const stat=fs.lstatSync(file);
    assert(!stat.isSymbolicLink());
    if(stat.isDirectory())walk(next);
    else {
      assert(stat.isFile());
      entries.push([next,hash(fs.readFileSync(file))]);
    }
  }
}
walk('');
assert.equal(entries.length,5);
assert.equal(hash(JSON.stringify(entries)),manifest.distSha256);
for(const [name,expected] of entries){
  const url='https://reflect-ai-staging.web.app/'+name.split('/').map(encodeURIComponent).join('/')+'?release=6f0c371-'+crypto.randomUUID();
  const bytes=cp.execFileSync('curl',['--fail','--silent','--show-error','--compressed','--max-time','45',url],{maxBuffer:16*1024*1024});
  assert.equal(hash(bytes),expected,'PUBLIC BYTE MISMATCH: '+name);
  console.log('FILE_PASS: '+name+' '+expected);
}
console.log('LIVE_HOSTING_FILES_PASS: 5/5');
console.log('REPLY_IDENTITY_FRONTEND_RELEASE_PASS');
JS
