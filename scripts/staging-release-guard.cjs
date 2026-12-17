#!/usr/bin/env node
'use strict';
/**
 * Guard for Reflect's OWNER-RUN Firebase Hosting staging release.
 * Inspects config only. Never deploys, reads secrets into logs, or contacts AI.
 */
const fs=require('node:fs');
const path=require('node:path');
const cp=require('node:child_process');
const crypto=require('node:crypto');
const os=require('node:os');
const ROOT=path.resolve(__dirname,'..');
const PROJECT='reflect-ai-staging';
const SITE='reflect-ai-staging';
const APP='1:599679789981:web:d4d8743dbff0fe40af1d74';
const RAILWAY='https://reflect-ai-api-staging.up.railway.app';
const NAMESPACE='reflect-8fdc8';
function readEnvFile(name){
  const filename=path.join(ROOT,name);
  if(!fs.existsSync(filename))return {};
  const out={};
  for(const line of fs.readFileSync(filename,'utf8').split(/\r?\n/)){
    if(!line||/^\s*#/.test(line))continue;
    const m=line.match(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*)\s*$/);
    if(!m)continue;
    let value=m[2].trim();
    if((value.startsWith("'")&&value.endsWith("'")) ||
       (value.startsWith('"')&&value.endsWith('"'))){
      value=value.slice(1,-1);
    }else value=value.split(/\s+#/)[0].trim();
    out[m[1]]=value;
  }
  return out;
}
function loadEffectiveEnv(){
  // Vite's dotenv order for --mode staging; inherited shell vars win.
  return {
    ...readEnvFile('.env'),
    ...readEnvFile('.env.local'),
    ...readEnvFile('.env.staging'),
    ...readEnvFile('.env.staging.local'),
    ...process.env
  };
}
const fail=message=>{throw new Error(message);};
const assert=(condition,message)=>{if(!condition)fail(message);};
const PROTOTYPE_PROFILE='prototype-isolated-v1';
const PROTOTYPE_PREPARE_PROFILE='prototype-owner-preparation';
const SYNTHETIC_AI_PROFILE='synthetic-ai-qa-v1';
const SYNTHETIC_AI_PREPARE_PROFILE='synthetic-ai-owner-preparation';
// Nondeployable integrated candidate, not an override of the owner Hosting guard.
const PROTOTYPE_FLAGS=Object.freeze({
  VITE_ENABLE_REFLECT_RAILWAY_AI:'false',
  VITE_ENABLE_REFLECT_RAILWAY_PRECHECK:'false',
  VITE_ENABLE_REFLECT_CLOUD_AI:'false',
  VITE_ENABLE_REFLECT_CONTEXT_CONSENT:'true',
  VITE_ENABLE_REFLECT_CONTEXT_PREVIEW:'false',
  VITE_ENABLE_REFLECT_PREVIEW_GATE5_QA:'false',
  VITE_ENABLE_REFLECT_SESSION_MEMORY_PREVIEW:'false',
  VITE_ENABLE_REFLECT_SESSION_MEMORY_REPLY:'false',
  VITE_ENABLE_REFLECT_AI_RECOVERY:'false',
  VITE_ENABLE_REFLECT_SESSION_DELETION:'true',
  VITE_REFLECT_PROTOTYPE_PRIMARY_COPY:'true'
});
// Distinct AI candidate artifact: neither CI nor owner preparation grants
// hosted launch authorization or access to a real provider.
const SYNTHETIC_AI_FLAGS=Object.freeze({...PROTOTYPE_FLAGS,
  VITE_ENABLE_REFLECT_RAILWAY_AI:'true',
  VITE_ENABLE_REFLECT_AI_RECOVERY:'true',
  VITE_ENABLE_REFLECT_SESSION_MEMORY_PREVIEW:'true',
  VITE_ENABLE_REFLECT_SESSION_MEMORY_REPLY:'true'
});
// Separate CI and owner preparation identities. Neither authorizes deploy.
const SESSION_DIRECTORY_PROFILE='session-directory-ci-v1';
const SESSION_DIRECTORY_OWNER_PROFILE='session-directory-owner-v1';
const SESSION_DIRECTORY_PREPARE_PROFILE='session-directory-owner-preparation';
const SESSION_DIRECTORY_FLAGS=Object.freeze({...SYNTHETIC_AI_FLAGS,
  VITE_ENABLE_REFLECT_SESSION_DIRECTORY:'true'
});
const SESSION_DIRECTORY_RULES='tests/staging/firestore.session-directory.candidate.rules';
const SESSION_DIRECTORY_RULES_CONFIG='firebase.session-directory-rules.json';
const PROTOTYPE_RULES='tests/staging/firestore.prototype-isolation.candidate.rules';
const PROTOTYPE_RULES_CONFIG='firebase.prototype-rules.json';
// A separate Rules-only config prevents implicit Functions, index, Storage,
// or Hosting mutations. This validates a local candidate, never deploys.
function checkPrototypeRulesConfig(config){
  assert(config&&Object.keys(config).length===1&&
    config.firestore&&Object.keys(config.firestore).length===1&&
    config.firestore.rules===PROTOTYPE_RULES,'Prototype Rules config must select only the accepted isolation Rules.');
  return true;
}
function checkDirectoryRulesConfig(config){
  assert(config&&Object.keys(config).length===1&&config.firestore&&
    Object.keys(config.firestore).length===1&&config.firestore.rules===SESSION_DIRECTORY_RULES,
    'Directory Rules config must select only the coordinated directory Rules.');
  return true;
}
function checkConfig(env,config,{profile='hosting-only'}={}){
  if(!['hosting-only',PROTOTYPE_PROFILE,PROTOTYPE_PREPARE_PROFILE,SYNTHETIC_AI_PROFILE,SYNTHETIC_AI_PREPARE_PROFILE,SESSION_DIRECTORY_PROFILE,SESSION_DIRECTORY_PREPARE_PROFILE].includes(profile))return ['Unknown release profile.'];
  const ownerPreparation=profile===PROTOTYPE_PREPARE_PROFILE||profile===SYNTHETIC_AI_PREPARE_PROFILE||profile===SESSION_DIRECTORY_PREPARE_PROFILE;
  const directory=profile===SESSION_DIRECTORY_PROFILE||profile===SESSION_DIRECTORY_PREPARE_PROFILE;
  const syntheticAI=profile===SYNTHETIC_AI_PROFILE||profile===SYNTHETIC_AI_PREPARE_PROFILE||directory;
  const prototype=profile===PROTOTYPE_PROFILE||ownerPreparation||syntheticAI;
  const flags=directory?SESSION_DIRECTORY_FLAGS:syntheticAI?SYNTHETIC_AI_FLAGS:PROTOTYPE_FLAGS;
  const errors=[];
  const push=(condition,message)=>{if(!condition)errors.push(message);};
  push(config&&typeof config==='object'&&config.hosting?.site===SITE,
    'Hosting target must be the isolated reflect-ai-staging site.');
  push(config?.hosting?.public==='dist','Only dist can be published as Hosting public.');
  push(!Object.hasOwn(config||{},'firestore')&&!Object.hasOwn(config||{},'functions')&&
    !Object.hasOwn(config||{},'storage'),
    'Hosting config must not contain Firestore/Functions/Storage deployment targets.');
  let firebase=null;
  try{firebase=JSON.parse(env.VITE_FIREBASE_CONFIG||'');}
  catch{errors.push('VITE_FIREBASE_CONFIG must be valid public Firebase JSON.');}
  push(firebase?.projectId===PROJECT,'Public Firebase project must be reflect-ai-staging.');
  push(firebase?.appId===APP,'Public Firebase appId differs from the isolated staging app.');
  push(firebase?.authDomain==='reflect-ai-staging.firebaseapp.com',
    'Auth domain is not the isolated staging Auth project.');
  push(firebase?.messagingSenderId==='599679789981',
    'Public messaging sender is not the isolated staging project.');
  push(typeof firebase?.apiKey==='string'&&firebase.apiKey.length>=15 &&
    !/FIREBASE_PUBLIC|PASTE|YOUR_|CHANGE_ME/i.test(firebase.apiKey),
    'Public Firebase Web apiKey must be configured locally (not printed).');
  push(env.VITE_APP_ID===NAMESPACE,'Firestore namespace must be reflect-8fdc8.');
  push(env.VITE_AI_STAGING_PROJECT_ID===PROJECT,
    'VITE_AI_STAGING_PROJECT_ID must be reflect-ai-staging.');
  push(env.VITE_USE_FIREBASE_EMULATORS==='false',
    'Do not build the Hosting release with Firebase emulators enabled.');
  push(env.VITE_ENABLE_STAGING_APP_CHECK==='true',
    'Staging App Check must be enabled.');
  push(typeof env.VITE_APP_CHECK_SITE_KEY==='string' &&
    env.VITE_APP_CHECK_SITE_KEY.length>15 &&
    !/PASTE|YOUR_|CHANGE_ME/i.test(env.VITE_APP_CHECK_SITE_KEY),
    'A configured public Enterprise App Check site key is required.');
  push(env.VITE_ENABLE_REFLECT_CLOUD_AI==='false',
    'Firebase callable AI must remain OFF: Railway is the signed staging provider.');
  push(env.VITE_ENABLE_REFLECT_RAILWAY_AI===(prototype&&!syntheticAI?'false':'true'),
    prototype&&!syntheticAI?'Prototype paid AI client must remain OFF.':'Keep the existing signed Railway AI client ON for compatibility testing.');
  push(env.VITE_ENABLE_REFLECT_RAILWAY_PRECHECK==='false',
    'Do not mix normal AI transport and one-shot precheck mode.');
  push(env.VITE_REFLECT_RAILWAY_AI_ORIGIN===RAILWAY,
    'The Railway AI origin must equal the approved staging domain.');
  push(env.VITE_ENABLE_REFLECT_CONTEXT_PREVIEW==='false',
    'Private history Preview must remain OFF in this release.');
  push(env.VITE_ENABLE_REFLECT_PREVIEW_GATE5_QA==='false',
    'Gate 5 signed replay QA must remain OFF in the general product build.');
  // This is a Hosting-only preflight, not approval to switch the API or
  // Rules. Secure session deletion requires their coordinated activation;
  // createRuntime still rejects the server flag. Keep the existing client
  // transport selection unchanged until the separate integrated gate.
  push(prototype ? env.VITE_ENABLE_REFLECT_SESSION_DELETION==='true' : (env.VITE_ENABLE_REFLECT_SESSION_DELETION===undefined ||
    env.VITE_ENABLE_REFLECT_SESSION_DELETION==='false'),
    'Secure session deletion must remain OFF in Hosting-only preflight pending coordinated API/Rules approval.');
  // The directory client is not yet coordinated with live subscriptions/Rules.
  // No existing release profile may publish an enabled migration candidate.
  push(directory?env.VITE_ENABLE_REFLECT_SESSION_DIRECTORY==='true':
    (env.VITE_ENABLE_REFLECT_SESSION_DIRECTORY===undefined || env.VITE_ENABLE_REFLECT_SESSION_DIRECTORY==='false'),
    directory?'Directory candidate requires exact VITE_ENABLE_REFLECT_SESSION_DIRECTORY=true.':
    'Session directory migration must remain OFF pending coordinated client/Rules/API acceptance.');
  // M3d uses independent gates, not the older AI-01K Context Preview flag.
  // A Hosting-only release cannot authorize either new history route.
  push(syntheticAI ? env.VITE_ENABLE_REFLECT_SESSION_MEMORY_PREVIEW==='true' : (env.VITE_ENABLE_REFLECT_SESSION_MEMORY_PREVIEW===undefined ||
    env.VITE_ENABLE_REFLECT_SESSION_MEMORY_PREVIEW==='false'),
    syntheticAI?'Synthetic AI QA requires exact VITE_ENABLE_REFLECT_SESSION_MEMORY_PREVIEW=true.':'Session memory Preview must remain OFF in Hosting-only preflight pending coordinated approval.');
  push(syntheticAI ? env.VITE_ENABLE_REFLECT_SESSION_MEMORY_REPLY==='true' : (env.VITE_ENABLE_REFLECT_SESSION_MEMORY_REPLY===undefined ||
    env.VITE_ENABLE_REFLECT_SESSION_MEMORY_REPLY==='false'),
    syntheticAI?'Synthetic AI QA requires exact VITE_ENABLE_REFLECT_SESSION_MEMORY_REPLY=true.':'Session memory Reply must remain OFF in Hosting-only preflight pending coordinated approval.');
  push(prototype ? env.VITE_REFLECT_PROTOTYPE_PRIMARY_COPY==='true' : (env.VITE_REFLECT_PROTOTYPE_PRIMARY_COPY===undefined ||
    env.VITE_REFLECT_PROTOTYPE_PRIMARY_COPY==='false'),
    'Prototype primary copy must remain OFF in Hosting-only preflight pending coordinated Rules/API approval.');
  // Consent management UI is independent of provider history transfer.
  push(['true','false'].includes(env.VITE_ENABLE_REFLECT_CONTEXT_CONSENT),
    'Set the existing context-consent UI flag explicitly true/false.');
  if(prototype){
    // CI uses exact synthetic, nondeployable public identifiers. Do not
    // accept owner staging credentials or silently relax the normal guard.
    if(ownerPreparation){
      // Validate public configuration shape, not ownership or live attestation.
      // This path never authorizes deployment.
      push(env.CI!=='true'&&/^AIza[A-Za-z0-9_-]{35}$/.test(firebase?.apiKey||'')&&
        /^[A-Za-z0-9_-]{30,128}$/.test(env.VITE_APP_CHECK_SITE_KEY||'')&&
        !/nondeployable|placeholder|test-only|PASTE|CHANGE_ME/i.test(env.VITE_APP_CHECK_SITE_KEY||''),
        'Owner preparation requires local public Firebase and App Check key shapes, not CI placeholders.');
      const publicFields=new Set(['apiKey','authDomain','projectId','appId','messagingSenderId','storageBucket','measurementId']);
      push(firebase&&Object.getPrototypeOf(firebase)===Object.prototype&&
        Object.keys(firebase).every(key=>publicFields.has(key)&&typeof firebase[key]==='string')&&
        (!Object.hasOwn(firebase,'storageBucket')||['reflect-ai-staging.appspot.com','reflect-ai-staging.firebasestorage.app'].includes(firebase.storageBucket))&&
        (!Object.hasOwn(firebase,'measurementId')||/^G-[A-Z0-9]+$/.test(firebase.measurementId)),
        'Owner preparation accepts only the approved public Firebase config fields.');
    }else{
      push(env.CI==='true'&&firebase?.apiKey==='ci-public-firebase-key-nondeployable-0000000'&&
        env.VITE_APP_CHECK_SITE_KEY==='ci-public-nondeployable-app-check-key-000',
        'Prototype candidate check accepts only nondeployable CI keys.');
    }
    for(const [key,value] of Object.entries(flags))
      push(env[key]===value,'Prototype candidate requires exact '+key+'='+value+'.');
    const allowed=new Set([...Object.keys(flags),'VITE_FIREBASE_CONFIG','VITE_APP_ID',
      'VITE_AI_STAGING_PROJECT_ID','VITE_USE_FIREBASE_EMULATORS','VITE_ENABLE_STAGING_APP_CHECK',
      'VITE_APP_CHECK_SITE_KEY','VITE_REFLECT_RAILWAY_AI_ORIGIN']);
    push(Object.keys(env).filter(k=>k.startsWith('VITE_')).every(k=>allowed.has(k)),
      'Unexpected Vite variable in prototype candidate.');
  }
  for(const key of Object.keys(env).filter(k=>k.startsWith('VITE_'))){
    if(/(SECRET|PRIVATE|SERVICE_ACCOUNT|XAI_KEY|ADMIN_TOKEN|PASSWORD)/i.test(key)){
      errors.push('Secret-named VITE_ variable detected: remove before building.');
    }
  }
  return errors;
}
function checkGit(expected){
  assert(/^[a-f0-9]{40}$/i.test(expected||''),
    'Provide REFLECT_STAGING_EXPECTED_SHA = the exact verified release commit.');
  const git=(...args)=>cp.execFileSync('git',args,{
    cwd:ROOT,encoding:'utf8',stdio:['ignore','pipe','pipe']
  }).trim();
  const actual=git('rev-parse','HEAD');
  assert(actual===expected,
    'Local checkout does not equal the exact approved release SHA. STOP.');
  assert(git('status','--porcelain')==='',
    'Worktree is dirty. STOP and inspect; do not reset/delete unrelated changes.');
  assert(git('check-ignore','.env.staging.local')==='.env.staging.local',
    'Local Firebase Web configuration file must be Git-ignored.');
  return actual;
}
function checkBundle(dist=path.join(ROOT,'dist')){
  assert(fs.existsSync(path.join(dist,'index.html')),
    'No built dist/index.html. Run npm run build -- --mode staging first.');
  const jsDir=path.join(dist,'assets');
  assert(fs.existsSync(jsDir),'Missing Vite assets directory.');
  const js=fs.readdirSync(jsDir).filter(name=>name.endsWith('.js')).sort();
  assert(js.length>0,'Missing JS application bundle.');
  const strings=js.map(file=>fs.readFileSync(path.join(jsDir,file),'utf8'));
  const all=strings.join('\n');
  assert(all.includes(PROJECT),'Built JS does not contain the staging Firebase project.');
  assert(all.includes(RAILWAY),'Built JS lacks the approved Railway AI endpoint.');
  assert(!/BEGIN (?:RSA )?PRIVATE KEY/.test(all) &&
    !/REFLECT_FIREBASE_SERVICE_ACCOUNT_JSON/.test(all) &&
    !/REFLECT_XAI_KEY/.test(all),
    'Private credential marker detected in public bundle. STOP.');
  assert(!/["']projectId["']\s*:\s*["']reflect-8fdc8["']/.test(all) &&
    !all.includes('reflect-8fdc8.firebaseapp.com'),
    'Production Firebase configuration marker detected in bundle. STOP.');
  // Prints only safe metadata, not Firebase config, App Check or credentials.
  return {assets:js.length,jsBytes:strings.reduce((n,s)=>n+Buffer.byteLength(s),0),
    bundleDigest:crypto.createHash('sha256').update(all).digest('hex').slice(0,16)};
}
// Full file-tree digest, including non-JS assets and index, not a JS prefix.
// Candidate manifest is deliberately not a release authorization or runtime attestation.
// Match the exact toolchain used by the accepted server dependency audit.
function checkPrototypeToolchain(nodeVersion=process.version,npmVersion){
  assert(nodeVersion==='v22.23.5','Prototype preparation requires Node v22.23.5.');
  if(npmVersion===undefined){
    try{npmVersion=cp.execFileSync('npm',['--version'],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();}
    catch{fail('Cannot verify prototype npm version.');}
  }
  assert(npmVersion==='10.9.9','Prototype preparation requires npm 10.9.9.');
  return {node:nodeVersion,npm:npmVersion};
}
function prototypeManifest(actual,{dist=path.join(ROOT,'dist'),publicConfigKind='synthetic-ci',publicConfigDigest=null,profile=PROTOTYPE_PROFILE}={}){
  const directoryOwner=profile===SESSION_DIRECTORY_OWNER_PROFILE;
  const directory=profile===SESSION_DIRECTORY_PROFILE||directoryOwner;
  assert(profile===PROTOTYPE_PROFILE||(profile===SYNTHETIC_AI_PROFILE&&((publicConfigKind==='synthetic-ci'&&publicConfigDigest===null)||(publicConfigKind==='owner-public-config'&&/^[a-f0-9]{64}$/.test(publicConfigDigest||''))))||
    (profile===SESSION_DIRECTORY_PROFILE&&publicConfigKind==='synthetic-ci'&&publicConfigDigest===null)||
    (directoryOwner&&publicConfigKind==='owner-public-config'&&/^[a-f0-9]{64}$/.test(publicConfigDigest||'')),'Unsupported artifact profile.');
  const toolchain=checkPrototypeToolchain();
  checkPrototypeRulesConfig(JSON.parse(fs.readFileSync(path.join(ROOT,PROTOTYPE_RULES_CONFIG),'utf8')));
  const hash=data=>crypto.createHash('sha256').update(data).digest('hex');
  const read=relative=>fs.readFileSync(path.join(ROOT,relative));
  if(directoryOwner)checkDirectoryRulesConfig(JSON.parse(read(SESSION_DIRECTORY_RULES_CONFIG)));
  const entries=[];
  function walk(relative){
    for(const name of fs.readdirSync(path.join(dist,relative)).sort()){
      const next=relative?relative+'/'+name:name;
      const stat=fs.lstatSync(path.join(dist,next));
      assert(!stat.isSymbolicLink(),'Unexpected symlink in candidate bundle.');
      if(stat.isDirectory())walk(next);
      else{
        assert(stat.isFile(),'Unexpected non-file in candidate bundle.');
        entries.push([next,hash(fs.readFileSync(path.join(dist,next)))]);
      }
    }
  }
  assert(!fs.lstatSync(dist).isSymbolicLink(),'Unexpected symlink at candidate bundle root.');
  walk('');
  assert(entries.some(([name])=>name==='index.html'),'Candidate dist/index.html missing.');
  return {profile,deployable:false,sourceHead:actual,publicConfigKind,
    ...(publicConfigDigest?{publicConfigSha256:publicConfigDigest}:{}),
    rulesPath:directory?SESSION_DIRECTORY_RULES:PROTOTYPE_RULES,
    rulesSha256:hash(read(directory?SESSION_DIRECTORY_RULES:PROTOTYPE_RULES)),
    ...(directory?{rulesConfigPath:directoryOwner?SESSION_DIRECTORY_RULES_CONFIG:null,
      rulesConfigSha256:directoryOwner?hash(read(SESSION_DIRECTORY_RULES_CONFIG)):null,
      directoryClientSha256:hash(read('src/api/sessionDirectoryService.js')),
      directorySubscriptionSha256:hash(read('src/hooks/sessionDirectorySubscription.js')),
      directoryExportSha256:hash(read('src/security/ownerDataExport.js')),
      directoryTransportSha256:hash(read('server/privacy/provenanceRetentionDeletionHttp.cjs')),
      directoryRetentionSha256:hash(read('server/privacy/provenanceRetention.cjs')),
      directoryQuotaSha256:hash(read('server/privacy/contextPreviewQuota.cjs')),
      ...(directoryOwner?{directoryPersistenceSha256:hash(read('src/features/Sessions/sessionPersistence.js')),
        directoryHookSha256:hash(read('src/hooks/useFirestore.js')),
        releaseGuardSha256:hash(read('scripts/staging-release-guard.cjs'))}: {})}:
      {rulesConfigPath:PROTOTYPE_RULES_CONFIG,rulesConfigSha256:hash(read(PROTOTYPE_RULES_CONFIG))}),
    hostingConfigSha256:hash(read('firebase.staging.json')),
    railwayEntrySha256:hash(read('server/railway/index.cjs')),
    railwayCandidateSha256:hash(read('server/railway/accountRuntimeCandidate.cjs')),
    lockSha256:hash(read('package-lock.json')),
    serverPackageSha256:hash(read('server/package.json')),
    serverLockSha256:hash(read('server/package-lock.json')),
    toolchain,
    flags:directory?SESSION_DIRECTORY_FLAGS:profile===SYNTHETIC_AI_PROFILE?SYNTHETIC_AI_FLAGS:PROTOTYPE_FLAGS,distFiles:entries.length,distSha256:hash(JSON.stringify(entries))};
}
// Prepare a real-public-config artifact locally without replacing dist or
// editing dotenv files. One build invocation binds exact effective flags to
// the new output directory; no separately supplied or stale dist is accepted.
async function preparePrototype(){return prepareOwnerArtifact(PROTOTYPE_PROFILE);}
async function prepareSyntheticAi(){return prepareOwnerArtifact(SYNTHETIC_AI_PROFILE);}
async function prepareSessionDirectory(){return prepareOwnerArtifact(SESSION_DIRECTORY_OWNER_PROFILE);}
async function prepareOwnerArtifact(profile){
  assert([PROTOTYPE_PROFILE,SYNTHETIC_AI_PROFILE,SESSION_DIRECTORY_OWNER_PROFILE].includes(profile),'Unknown owner artifact profile.');
  const directory=profile===SESSION_DIRECTORY_OWNER_PROFILE;
  const syntheticAI=profile===SYNTHETIC_AI_PROFILE;
  const flags=directory?SESSION_DIRECTORY_FLAGS:syntheticAI?SYNTHETIC_AI_FLAGS:PROTOTYPE_FLAGS;
  const prepareProfile=directory?SESSION_DIRECTORY_PREPARE_PROFILE:syntheticAI?SYNTHETIC_AI_PREPARE_PROFILE:PROTOTYPE_PREPARE_PROFILE;
  const actual=checkGit(process.env.REFLECT_STAGING_EXPECTED_SHA);
  assert(process.env.CI!=='true','Owner preparation must run outside CI.');
  checkPrototypeToolchain();
  const config=JSON.parse(fs.readFileSync(path.join(ROOT,'firebase.staging.json'),'utf8'));
  checkPrototypeRulesConfig(JSON.parse(fs.readFileSync(path.join(ROOT,PROTOTYPE_RULES_CONFIG),'utf8')));
  if(directory)checkDirectoryRulesConfig(JSON.parse(fs.readFileSync(path.join(ROOT,SESSION_DIRECTORY_RULES_CONFIG),'utf8')));
  let loaded;
  try{const vite=await import('vite');loaded=vite.loadEnv('staging',ROOT,'VITE_');}
  catch{fail('Cannot load Vite public configuration. Install locked dependencies locally.');}
  // The explicit preparation command sets only the profile switches in the
  // child build. The owner's existing dotenv file is not modified.
  const publicEnv={...loaded,...flags};
  const errors=checkConfig({...publicEnv,CI:process.env.CI},config,{profile:prepareProfile});
  if(errors.length)fail('STOP: Prototype preparation rejected configuration:\n'+errors.map(e=>' - '+e).join('\n'));
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),directory?'reflect-directory-owner-':syntheticAI?'reflect-synthetic-ai-':'reflect-prototype-'));
  const envDir=path.join(temp,'empty-env');
  const dist=path.join(temp,'dist');
  fs.mkdirSync(envDir,{mode:0o700});
  try{
    // Pass only checked VITE values, not inherited cloud credentials or
    // NODE_OPTIONS. Vite sees an empty dotenv directory and a fresh outDir.
    cp.execFileSync(process.execPath,['--input-type=module','-e',
      'import {build} from "vite"; await build({mode:"staging",envDir:process.argv[1],build:{outDir:process.argv[2],emptyOutDir:true}});',
      envDir,dist],{cwd:ROOT,env:{PATH:process.env.PATH||'',HOME:process.env.HOME||'',
        NODE_ENV:'production',...publicEnv},stdio:'pipe',maxBuffer:8*1024*1024});
    checkBundle(dist);
    checkGit(actual);
    const digest=crypto.createHash('sha256').update(JSON.stringify(Object.entries(publicEnv).sort(([a],[b])=>a.localeCompare(b)))).digest('hex');
    const manifest=prototypeManifest(actual,{dist,publicConfigKind:'owner-public-config',publicConfigDigest:digest,profile});
    // Copy immutable release inputs into the fresh private directory. The
    // Firebase CLI paths are relative to these configs, not the source tree.
    for(const [relative,field] of [['firebase.staging.json','hostingConfigSha256'],
      [manifest.rulesConfigPath,'rulesConfigSha256'],[manifest.rulesPath,'rulesSha256']]){
      const bytes=fs.readFileSync(path.join(ROOT,relative));
      assert(crypto.createHash('sha256').update(bytes).digest('hex')===manifest[field],
        'Release input changed during preparation.');
      const destination=path.join(temp,relative);
      fs.mkdirSync(path.dirname(destination),{recursive:true,mode:0o700});
      fs.writeFileSync(destination,bytes,{flag:'wx',mode:0o600});
    }
    const manifestRaw=JSON.stringify(manifest,null,2)+'\n';
    fs.writeFileSync(path.join(temp,'manifest.json'),manifestRaw,{flag:'wx',mode:0o600});
    const marker=directory?'C1_S3_DIRECTORY_OWNER':syntheticAI?'C1_S3_SYNTHETIC_AI_OWNER':'C1_S3_PROTOTYPE_OWNER';
    process.stdout.write(marker+'_MANIFEST_SHA256='+crypto.createHash('sha256').update(manifestRaw).digest('hex')+'\n');
    process.stdout.write(marker+'_ARTIFACT_PREPARED='+JSON.stringify({directory:temp,...manifest})+'\n');
    return manifest;
  }catch{
    // The private temporary directory is retained for local diagnosis. Do not
    // leak build stderr, configuration values or secret-bearing exceptions.
    fail('Prototype preparation failed; no deployment performed. Review local configuration and dependencies.');
  }
}
// Build the new CI candidate from the checked flags in one invocation.
// No independently supplied/stale dist, no deploy, no owner credentials,
// no Rules deployment configuration. Existing release profiles unchanged.
async function buildSessionDirectoryCandidate(){
  assert(process.env.CI==='true','Session directory candidate is CI-only.');
  const actual=checkGit(process.env.REFLECT_STAGING_EXPECTED_SHA);
  checkPrototypeToolchain();
  const config=JSON.parse(fs.readFileSync(path.join(ROOT,'firebase.staging.json'),'utf8'));
  const publicEnv=Object.fromEntries(Object.entries(process.env).filter(([key])=>key.startsWith('VITE_')));
  const errors=checkConfig({...publicEnv,CI:'true'},config,{profile:SESSION_DIRECTORY_PROFILE});
  if(errors.length)fail('STOP: Session directory candidate rejected configuration:\n'+errors.map(e=>' - '+e).join('\n'));
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'reflect-directory-ci-'));
  const envDir=path.join(temp,'empty-env'),dist=path.join(temp,'dist');
  fs.mkdirSync(envDir,{mode:0o700});
  try{
    cp.execFileSync(process.execPath,['--input-type=module','-e',
      'import {build} from "vite"; await build({mode:"staging",envDir:process.argv[1],build:{outDir:process.argv[2],emptyOutDir:true}});',
      envDir,dist],{cwd:ROOT,env:{PATH:process.env.PATH||'',HOME:process.env.HOME||'',
        NODE_ENV:'production',...publicEnv},stdio:'pipe',maxBuffer:8*1024*1024});
    checkBundle(dist);
    checkGit(actual);
    const manifest=prototypeManifest(actual,{dist,profile:SESSION_DIRECTORY_PROFILE});
    process.stdout.write('C1_S3_SESSION_DIRECTORY_CI_ARTIFACT_MANIFEST='+JSON.stringify(manifest)+'\n');
    return manifest;
  }finally{
    // Only this function's newly created synthetic temp tree is removed.
    fs.rmSync(temp,{recursive:true,force:true});
  }
}
function main(args=process.argv.slice(2)){
  const env=loadEffectiveEnv();
  const config=JSON.parse(fs.readFileSync(path.join(ROOT,'firebase.staging.json'),'utf8'));
  assert(args.every(arg=>['--post-build','--prototype-candidate','--synthetic-ai-candidate'].includes(arg)),
    'Unknown staging guard argument.');
  const syntheticAI=args.includes('--synthetic-ai-candidate');
  assert(!(syntheticAI&&args.includes('--prototype-candidate')),'Conflicting release profiles.');
  const prototype=args.includes('--prototype-candidate')||syntheticAI;
  const profile=syntheticAI?SYNTHETIC_AI_PROFILE:prototype?PROTOTYPE_PROFILE:'hosting-only';
  const errors=checkConfig(env,config,{profile});
  if(errors.length)fail('STOP: Staging guard rejected configuration:\n'+
    errors.map(e=>' - '+e).join('\n'));
  const actual=checkGit(env.REFLECT_STAGING_EXPECTED_SHA);
  if(prototype)checkPrototypeRulesConfig(JSON.parse(fs.readFileSync(path.join(ROOT,PROTOTYPE_RULES_CONFIG),'utf8')));
  const summary=args.includes('--post-build')?checkBundle():null;
  if(syntheticAI){
    process.stdout.write('[SYNTHETIC AI CANDIDATE GUARD PASS] Git HEAD '+actual+'\n'+(summary?'C1_S3_SYNTHETIC_AI_ARTIFACT_MANIFEST='+JSON.stringify(prototypeManifest(actual,{profile}))+'\n':''));
    return;
  }
  if(prototype){
    process.stdout.write('[PROTOTYPE CANDIDATE GUARD PASS] Git HEAD '+actual+'\n'+
      (summary?'C1_S3_PROTOTYPE_ARTIFACT_MANIFEST='+JSON.stringify(prototypeManifest(actual))+'\n':''));
    return;
  }
  const site='https://reflect-ai-staging.web.app';
  process.stdout.write(
    '[STAGING GUARD PASS] Git HEAD '+actual+'\n'+
    'Project: '+PROJECT+' | Hosting: '+site+' | Railway origin allowlisted\n'+
    'App Check ON | context Preview OFF | Gate 5 QA OFF | no deployment performed\n'+
    (summary?'Bundle: '+summary.assets+' JS assets, '+
      summary.jsBytes+' bytes, SHA-256 prefix '+summary.bundleDigest+'\n':'')
  );
}
if(require.main===module){
  (async()=>{
    if(process.argv.length===3&&process.argv[2]==='--prepare-prototype')await preparePrototype();
    else if(process.argv.length===3&&process.argv[2]==='--prepare-synthetic-ai')await prepareSyntheticAi();
    else if(process.argv.length===3&&process.argv[2]==='--prepare-session-directory')await prepareSessionDirectory();
    else if(process.argv.length===3&&process.argv[2]==='--session-directory-candidate')await buildSessionDirectoryCandidate();
    else main();
  })().catch(error=>{
    process.stderr.write('[STAGING GUARD FAIL] '+error.message+'\n');
    process.exitCode=1;
  });
}
module.exports={checkConfig,checkBundle,loadEffectiveEnv,checkGit,main,preparePrototype,checkPrototypeToolchain,checkPrototypeRulesConfig,PROTOTYPE_PROFILE,PROTOTYPE_PREPARE_PROFILE,PROTOTYPE_FLAGS,SYNTHETIC_AI_PROFILE,SYNTHETIC_AI_FLAGS,SYNTHETIC_AI_PREPARE_PROFILE,prepareSyntheticAi,SESSION_DIRECTORY_PROFILE,SESSION_DIRECTORY_FLAGS,SESSION_DIRECTORY_RULES,buildSessionDirectoryCandidate,SESSION_DIRECTORY_OWNER_PROFILE,SESSION_DIRECTORY_PREPARE_PROFILE,SESSION_DIRECTORY_RULES_CONFIG,checkDirectoryRulesConfig,prepareSessionDirectory};
