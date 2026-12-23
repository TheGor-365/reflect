'use strict';
// Publish only machine-readable evidence from the existing isolated CI guard.
// Never publish dist, deploy, grant provider access, or attest live acceptance.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const {buildSessionDirectoryCandidate, SESSION_DIRECTORY_PROFILE, SESSION_DIRECTORY_FLAGS,
  SESSION_DIRECTORY_RULES, SESSION_DIRECTORY_OWNER_PROFILE} = require('./staging-release-guard.cjs');

const ROOT = path.resolve(__dirname, '..');
const SHA1 = /^[a-f0-9]{40}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const NUMBER = /^[1-9][0-9]*$/;
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const DIGEST_FIELDS = [
  'rulesSha256','directoryClientSha256','directorySubscriptionSha256','directoryExportSha256',
  'directoryTransportSha256','directoryRetentionSha256','directoryQuotaSha256','hostingConfigSha256',
  'railwayEntrySha256','railwayCandidateSha256','lockSha256','serverPackageSha256','serverLockSha256','distSha256'
];
const MANIFEST_FIELDS = ['profile','deployable','sourceHead','publicConfigKind','rulesPath','rulesConfigPath',
  'rulesConfigSha256','toolchain','flags','distFiles',...DIGEST_FIELDS];

function createEvidence({manifest, expectedHead, sourceHead, sourceTree, runId, attempt, eventName, reference}) {
  assert(SHA1.test(expectedHead) && sourceHead === expectedHead && SHA1.test(sourceTree),'Invalid exact source identity.');
  assert(NUMBER.test(runId) && NUMBER.test(attempt) &&
    ['push','pull_request','workflow_dispatch'].includes(eventName),'Invalid Actions provenance.');
  assert.deepEqual(Object.keys(manifest).sort(), [...MANIFEST_FIELDS].sort(), 'Unexpected candidate manifest shape.');
  assert(manifest.profile === SESSION_DIRECTORY_PROFILE && manifest.deployable === false &&
    manifest.publicConfigKind === 'synthetic-ci' && manifest.sourceHead === sourceHead &&
    manifest.rulesPath === SESSION_DIRECTORY_RULES &&
    manifest.rulesConfigPath === null && manifest.rulesConfigSha256 === null,'Expected nondeployable exact-source CI candidate.');
  assert.deepEqual(manifest.flags, SESSION_DIRECTORY_FLAGS,'Candidate profile flags changed.');
  assert.deepEqual(manifest.toolchain,{node:'v22.23.5',npm:'10.9.9'},'Candidate toolchain changed.');
  assert(Number.isSafeInteger(manifest.distFiles) && manifest.distFiles > 0,'Missing candidate files.');
  for (const field of DIGEST_FIELDS) assert(SHA256.test(manifest[field]), 'Invalid candidate digest: '+field);
  assert(reference && SHA1.test(reference.sourceHead) && SHA256.test(reference.manifestSha256) &&
    SHA256.test(reference.distSha256) && SHA256.test(reference.rulesSha256) &&
    /^release\/[a-z0-9-]+$/.test(reference.ref) &&
    /^docs\/release_control\/evidence\/reflect-[a-z0-9-]+-owner-manifest\.json$/.test(reference.manifestPath),
  'Invalid historical reference.');
  return {
    schemaVersion:1, artifactType:'reflect-synthetic-staging-evidence',
    deployable:false, releaseAuthorized:false,
    source:{head:sourceHead,tree:sourceTree},
    actions:{runId,attempt,event:eventName},
    candidate:manifest,
    historicalStagingReference:{
      ref:reference.ref,sourceHead:reference.sourceHead,manifestPath:reference.manifestPath,
      manifestSha256:reference.manifestSha256,distSha256:reference.distSha256,rulesSha256:reference.rulesSha256,
      historicalOnly:true,rollbackApproved:false,liveCompatibilityVerified:false
    },
    remainingGates:{fullReleaseCI:'not-attested-by-this-artifact',ownerPublicConfigArtifact:'not-prepared',
      liveBrowser:'not-tested',rollback:'not-executed-or-authorized',production:'not-authorized'}
  };
}

function readHistoricalReference(root, env) {
  const manifestPath=env.REFLECT_STAGING_REFERENCE_MANIFEST;
  const ref=env.REFLECT_STAGING_REFERENCE_REF;
  const expectedHead=env.REFLECT_STAGING_REFERENCE_SHA;
  const expectedDigest=env.REFLECT_STAGING_REFERENCE_MANIFEST_SHA256;
  assert(/^docs\/release_control\/evidence\/reflect-[a-z0-9-]+-owner-manifest\.json$/.test(manifestPath || '') &&
    /^release\/[a-z0-9-]+$/.test(ref || '') && SHA1.test(expectedHead) && SHA256.test(expectedDigest),
  'Expected an explicitly pinned historical staging reference.');
  const filename=path.join(root,manifestPath);
  assert(fs.lstatSync(filename).isFile() && fs.realpathSync(filename)===filename,'Reference must be a regular tracked manifest path.');
  const raw=fs.readFileSync(filename);
  assert(sha256(raw)===expectedDigest,'Historical reference digest mismatch.');
  const prior=JSON.parse(raw);
  assert(prior.profile===SESSION_DIRECTORY_OWNER_PROFILE && prior.sourceHead===expectedHead &&
    prior.deployable===false && prior.publicConfigKind==='owner-public-config' &&
    SHA256.test(prior.distSha256) && SHA256.test(prior.rulesSha256),'Historical reference identity mismatch.');
  return {ref,sourceHead:expectedHead,manifestPath,manifestSha256:expectedDigest,
    distSha256:prior.distSha256,rulesSha256:prior.rulesSha256};
}

function gitRevision(expression) {
  return cp.execFileSync('git',['rev-parse','--verify',expression],{cwd:ROOT,encoding:'utf8',
    stdio:['ignore','pipe','pipe']}).trim();
}

function writeEvidence(runnerTemp,evidence) {
  assert(path.isAbsolute(runnerTemp || ''),'Missing runner temp directory.');
  assert(evidence.deployable===false && evidence.releaseAuthorized===false,'Evidence must be nondeployable.');
  const output=path.join(runnerTemp,'reflect-staging-evidence');
  fs.mkdirSync(output,{mode:0o700});
  const raw=JSON.stringify(evidence,null,2)+'\n';
  const digest=sha256(raw);
  fs.writeFileSync(path.join(output,'release-evidence.json'),raw,{flag:'wx',mode:0o600});
  fs.writeFileSync(path.join(output,'release-evidence.sha256'),digest+'  release-evidence.json\n',
    {flag:'wx',mode:0o600});
  return digest;
}

async function main() {
  assert(process.env.CI==='true' && process.env.GITHUB_ACTIONS==='true','Actions evidence is CI-only.');
  assert(path.isAbsolute(process.env.RUNNER_TEMP || ''),'Missing runner temp directory.');
  const reference=readHistoricalReference(ROOT,process.env);
  const manifest=await buildSessionDirectoryCandidate();
  const evidence=createEvidence({manifest,reference,expectedHead:process.env.REFLECT_STAGING_EXPECTED_SHA,
    sourceHead:gitRevision('HEAD'),sourceTree:gitRevision('HEAD^{tree}'),
    runId:process.env.GITHUB_RUN_ID,attempt:process.env.GITHUB_RUN_ATTEMPT,eventName:process.env.GITHUB_EVENT_NAME});
  console.log('REFLECT_STAGING_EVIDENCE_SHA256='+writeEvidence(process.env.RUNNER_TEMP,evidence));
  console.log('REFLECT_STAGING_EVIDENCE_PASS=NONDEPLOYABLE');
}

if (require.main===module) main().catch(()=>{console.error('STOP: staging evidence generation failed; no deployment performed.');process.exitCode=1;});
module.exports={createEvidence,readHistoricalReference,writeEvidence};
