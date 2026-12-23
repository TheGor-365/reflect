'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const os=require('node:os');
const {createEvidence,readHistoricalReference,writeEvidence}=require('./staging-release-evidence.cjs');
const {SESSION_DIRECTORY_FLAGS,SESSION_DIRECTORY_RULES}=require('./staging-release-guard.cjs');
const ROOT=path.resolve(__dirname,'..');
const referenceEnv={
  REFLECT_STAGING_REFERENCE_REF:'release/reflect-session-directory-30abb194-2026-12-17',
  REFLECT_STAGING_REFERENCE_SHA:'30abb194995a9b4a7911bb494c5c1e5d3419879c',
  REFLECT_STAGING_REFERENCE_MANIFEST:'docs/release_control/evidence/reflect-directory-30abb194-owner-manifest.json',
  REFLECT_STAGING_REFERENCE_MANIFEST_SHA256:'a8661b0fdc8d534a39976dcd1165ea24f442423e25abd635a5665a889af9f2b1'
};
const digest='c'.repeat(64);
function fixture(){
  const sourceHead='a'.repeat(40);
  const manifest={profile:'session-directory-ci-v1',deployable:false,sourceHead,publicConfigKind:'synthetic-ci',
    rulesPath:SESSION_DIRECTORY_RULES,rulesConfigPath:null,rulesConfigSha256:null,
    toolchain:{node:'v22.23.5',npm:'10.9.9'},flags:{...SESSION_DIRECTORY_FLAGS},distFiles:7};
  for(const field of ['rulesSha256','directoryClientSha256','directorySubscriptionSha256','directoryExportSha256',
    'directoryTransportSha256','directoryRetentionSha256','directoryQuotaSha256','hostingConfigSha256',
    'railwayEntrySha256','railwayCandidateSha256','lockSha256','serverPackageSha256','serverLockSha256','distSha256'])manifest[field]=digest;
  return {manifest,expectedHead:sourceHead,sourceHead,sourceTree:'b'.repeat(40),runId:'123',attempt:'1',eventName:'push',
    reference:readHistoricalReference(ROOT,referenceEnv)};
}
test('sealed evidence binds exact source and Actions run; never authorizes deployment or rollback',()=>{
  const e=createEvidence(fixture());
  assert.equal(e.deployable,false);assert.equal(e.releaseAuthorized,false);
  assert.equal(e.source.head,e.candidate.sourceHead);assert.equal(e.actions.runId,'123');
  assert.equal(e.historicalStagingReference.rollbackApproved,false);
  assert.equal(e.historicalStagingReference.liveCompatibilityVerified,false);
  assert.equal(e.remainingGates.liveBrowser,'not-tested');
});
test('reject wrong source, malformed SHA or run metadata',()=>{
  for(const change of [{sourceHead:'b'.repeat(40)},{sourceTree:'bad'},{eventName:'schedule'},{attempt:'0'}])
    assert.throws(()=>createEvidence({...fixture(),...change}));
});
test('reject owner or deployable profile and wrong public config',()=>{
  for(const change of [{deployable:true},{publicConfigKind:'owner-public-config'},{profile:'session-directory-owner-v1'},
    {rulesConfigPath:'firebase.session-directory-rules.json'},{sourceHead:'b'.repeat(40)}]){
    const f=fixture();Object.assign(f.manifest,change);assert.throws(()=>createEvidence(f));
  }
});
test('reject altered flags, toolchain, digest or added fields',()=>{
  for(const change of [{flags:{...SESSION_DIRECTORY_FLAGS,VITE_ENABLE_REFLECT_SESSION_DIRECTORY:'false'}},
    {toolchain:{node:'v24.0.0',npm:'11.0.0'}},{distSha256:'bad'},{distFiles:0},{extra:'unexpected'}]){
    const f=fixture();Object.assign(f.manifest,change);assert.throws(()=>createEvidence(f));
  }
});
test('pin archived prior manifest by digest and exact SHA; do not copy owner config',()=>{
  const r=readHistoricalReference(ROOT,referenceEnv);
  assert.equal(r.sourceHead,referenceEnv.REFLECT_STAGING_REFERENCE_SHA);
  assert.equal(r.manifestSha256,crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT,r.manifestPath))).digest('hex'));
  assert.equal('publicConfigSha256' in r,false);
});
test('reject reference traversal, altered digest, wrong SHA and non-release ref',()=>{
  for(const change of [{REFLECT_STAGING_REFERENCE_MANIFEST:'../../private.json'},
    {REFLECT_STAGING_REFERENCE_MANIFEST_SHA256:'0'.repeat(64)},{REFLECT_STAGING_REFERENCE_SHA:'0'.repeat(40)},
    {REFLECT_STAGING_REFERENCE_REF:'main'}])
    assert.throws(()=>readHistoricalReference(ROOT,{...referenceEnv,...change}));
});

test('write fresh JSON/checksum only; reject stale directory and deployable output',()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'reflect-evidence-test-'));
  try{
    const evidence=createEvidence(fixture());
    assert.throws(()=>writeEvidence(tmp,{...evidence,deployable:true}));
    const digest=writeEvidence(tmp,evidence);
    const out=path.join(tmp,'reflect-staging-evidence');
    assert.deepEqual(fs.readdirSync(out).sort(),['release-evidence.json','release-evidence.sha256']);
    const raw=fs.readFileSync(path.join(out,'release-evidence.json'));
    assert.equal(digest,crypto.createHash('sha256').update(raw).digest('hex'));
    assert.equal(fs.readFileSync(path.join(out,'release-evidence.sha256'),'utf8'),digest+'  release-evidence.json\n');
    assert.deepEqual(JSON.parse(raw),evidence);
    assert.throws(()=>writeEvidence(tmp,evidence));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});
