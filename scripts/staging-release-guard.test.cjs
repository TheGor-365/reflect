'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {checkConfig,checkGit,checkPrototypeToolchain,checkPrototypeRulesConfig,PROTOTYPE_PROFILE,PROTOTYPE_PREPARE_PROFILE,PROTOTYPE_FLAGS}=require('./staging-release-guard.cjs');
const hosting={hosting:{site:'reflect-ai-staging',public:'dist',
  rewrites:[{source:'**',destination:'/index.html'}]}};
function fixture(){
  return {
    VITE_FIREBASE_CONFIG:JSON.stringify({
      apiKey:'real-like-public-web-key-test-only-123',
      authDomain:'reflect-ai-staging.firebaseapp.com',
      projectId:'reflect-ai-staging',
      appId:'1:599679789981:web:d4d8743dbff0fe40af1d74',
      messagingSenderId:'599679789981'
    }),
    VITE_APP_ID:'reflect-8fdc8',
    VITE_AI_STAGING_PROJECT_ID:'reflect-ai-staging',
    VITE_USE_FIREBASE_EMULATORS:'false',
    VITE_ENABLE_STAGING_APP_CHECK:'true',
    VITE_APP_CHECK_SITE_KEY:'public-site-key-for-testing-000000',
    VITE_ENABLE_REFLECT_CLOUD_AI:'false',
    VITE_ENABLE_REFLECT_RAILWAY_AI:'true',
    VITE_ENABLE_REFLECT_RAILWAY_PRECHECK:'false',
    VITE_REFLECT_RAILWAY_AI_ORIGIN:'https://reflect-ai-api-staging.up.railway.app',
    VITE_ENABLE_REFLECT_CONTEXT_PREVIEW:'false',
    VITE_ENABLE_REFLECT_CONTEXT_CONSENT:'false',
    VITE_ENABLE_REFLECT_PREVIEW_GATE5_QA:'false'
  };
}
test('exact isolated Firebase Hosting and signed Railway config accepted',()=>{
  assert.deepEqual(checkConfig(fixture(),hosting),[]);
});
test('wrong Firebase production project rejected (no fallback)',()=>{
  const env=fixture(),json=JSON.parse(env.VITE_FIREBASE_CONFIG);
  json.projectId='reflect-8fdc8';env.VITE_FIREBASE_CONFIG=JSON.stringify(json);
  assert.match(checkConfig(env,hosting).join('\n'),/Public Firebase project/);
});
test('wrong Web app identity, sender and Auth domain rejected',()=>{
  const env=fixture(),json=JSON.parse(env.VITE_FIREBASE_CONFIG);
  json.appId='1:123:web:another';json.authDomain='reflect-8fdc8.firebaseapp.com';
  json.messagingSenderId='123';env.VITE_FIREBASE_CONFIG=JSON.stringify(json);
  const failures=checkConfig(env,hosting).join('\n');
  assert.match(failures,/appId/);
  assert.match(failures,/Auth domain/);
  assert.match(failures,/messaging sender/);
});
test('unrelated Hosting site and destructive deploy targets are refused',()=>{
  const wrong=structuredClone(hosting);
  wrong.hosting.site='reflect-production';
  wrong.firestore={rules:'rules.txt'};
  wrong.functions={source:'functions'};
  const fail=checkConfig(fixture(),wrong).join('\n');
  assert.match(fail,/isolated/);
  assert.match(fail,/must not contain Firestore\/Functions/);
});
test('App Check cannot be disabled or replaced with a placeholder',()=>{
  const env=fixture();
  env.VITE_ENABLE_STAGING_APP_CHECK='false';
  env.VITE_APP_CHECK_SITE_KEY='PASTE_PUBLIC_RECAPTCHA_ENTERPRISE_SITE_KEY';
  assert.match(checkConfig(env,hosting).join('\n'),/App Check/);
});
test('xAI provider must remain existing Railway-only and signed',()=>{
  const env=fixture();
  env.VITE_REFLECT_RAILWAY_AI_ORIGIN='https://untrusted.example.com';
  env.VITE_ENABLE_REFLECT_CLOUD_AI='true';
  env.VITE_ENABLE_REFLECT_RAILWAY_PRECHECK='true';
  const failures=checkConfig(env,hosting).join('\n');
  assert.match(failures,/Railway AI origin/);
  assert.match(failures,/Firebase callable AI/);
  assert.match(failures,/one-shot precheck/);
});
test('private Context Preview and Gate 5 QA remain OFF',()=>{
  const env=fixture();
  env.VITE_ENABLE_REFLECT_CONTEXT_PREVIEW='true';
  env.VITE_ENABLE_REFLECT_PREVIEW_GATE5_QA='true';
  const failures=checkConfig(env,hosting).join('\n');
  assert.match(failures,/Private history Preview/);
  assert.match(failures,/Gate 5 signed replay QA/);
});
test('a Vite-prefixed server secret marker is rejected',()=>{
  const env=fixture();env.VITE_REFLECT_XAI_KEY='private-secret';
  assert.match(checkConfig(env,hosting).join('\n'),/Secret-named VITE_/);
});
test('missing SHA is always a hard release stop',()=>{
  assert.throws(()=>checkGit(''),/exact verified release commit/);
});
test('no firebase config, malformed config and no public key fail closed',()=>{
  const missing=fixture();delete missing.VITE_FIREBASE_CONFIG;
  assert.notEqual(checkConfig(missing,hosting).length,0);
  const bad=fixture();bad.VITE_FIREBASE_CONFIG='{';
  assert.match(checkConfig(bad,hosting).join('\n'),/valid public Firebase JSON/);
  const placeholder=fixture();const config=JSON.parse(placeholder.VITE_FIREBASE_CONFIG);
  config.apiKey='FIREBASE_PUBLIC_WEB_API_KEY';
  placeholder.VITE_FIREBASE_CONFIG=JSON.stringify(config);
  assert.match(checkConfig(placeholder,hosting).join('\n'),/must be configured locally/);
});

test('Hosting-only preflight refuses secure deletion before coordinated API/Rules approval',()=>{
  for(const value of ['true','yes','TRUE','']) {
    const env=fixture();
    env.VITE_ENABLE_REFLECT_SESSION_DELETION=value;
    assert.match(checkConfig(env,hosting).join('\n'),/Secure session deletion must remain OFF/);
  }
  const off=fixture();
  off.VITE_ENABLE_REFLECT_SESSION_DELETION='false';
  assert.deepEqual(checkConfig(off,hosting),[]);
  assert.deepEqual(checkConfig(fixture(),hosting),[]);
  for(const value of ['true','yes','TRUE','']){
    const env=fixture();env.VITE_ENABLE_REFLECT_SESSION_DIRECTORY=value;
    assert.match(checkConfig(env,hosting).join('\n'),/Session directory migration must remain OFF/);
  }
  const directoryOff=fixture();directoryOff.VITE_ENABLE_REFLECT_SESSION_DIRECTORY='false';
  assert.deepEqual(checkConfig(directoryOff,hosting),[]);
});

test('Hosting-only preflight refuses independent M3d history preview even with consent and recovery enabled',()=>{
  for(const value of ['true','yes','TRUE','','0']){
    const env=fixture();
    env.VITE_ENABLE_REFLECT_CONTEXT_CONSENT='true';
    env.VITE_ENABLE_REFLECT_AI_RECOVERY='true';
    env.VITE_ENABLE_REFLECT_SESSION_MEMORY_PREVIEW=value;
    assert.match(checkConfig(env,hosting).join('\n'),/Session memory Preview must remain OFF/);
  }
  const off=fixture();
  off.VITE_ENABLE_REFLECT_SESSION_MEMORY_PREVIEW='false';
  assert.deepEqual(checkConfig(off,hosting),[]);
});
test('Hosting-only preflight refuses independent M3d history reply and preserves absent or false flags',()=>{
  for(const value of ['true','yes','TRUE','','0']){
    const env=fixture();
    env.VITE_ENABLE_REFLECT_CONTEXT_CONSENT='true';
    env.VITE_ENABLE_REFLECT_AI_RECOVERY='true';
    env.VITE_ENABLE_REFLECT_SESSION_MEMORY_REPLY=value;
    assert.match(checkConfig(env,hosting).join('\n'),/Session memory Reply must remain OFF/);
    env.VITE_ENABLE_REFLECT_SESSION_MEMORY_PREVIEW='true';
    const errors=checkConfig(env,hosting).join('\n');
    assert.match(errors,/Session memory Preview must remain OFF/);
    assert.match(errors,/Session memory Reply must remain OFF/);
  }
  const off=fixture();
  off.VITE_ENABLE_REFLECT_SESSION_MEMORY_PREVIEW='false';
  off.VITE_ENABLE_REFLECT_SESSION_MEMORY_REPLY='false';
  assert.deepEqual(checkConfig(off,hosting),[]);
  assert.deepEqual(checkConfig(fixture(),hosting),[]);
});

test('Hosting-only preflight cannot activate restricted prototype export independently',()=>{
  for(const value of ['true','yes','TRUE','','0']){
    const env=fixture();env.VITE_REFLECT_PROTOTYPE_PRIMARY_COPY=value;
    assert.match(checkConfig(env,hosting).join('\n'),/Prototype primary copy must remain OFF/);
  }
  const env=fixture();env.VITE_REFLECT_PROTOTYPE_PRIMARY_COPY='false';
  assert.deepEqual(checkConfig(env,hosting),[]);
});

function prototypeFixture(){
 const env={...fixture(),...PROTOTYPE_FLAGS,CI:'true'};
 const firebase=JSON.parse(env.VITE_FIREBASE_CONFIG);
 firebase.apiKey='ci-public-firebase-key-nondeployable-0000000';
 env.VITE_FIREBASE_CONFIG=JSON.stringify(firebase);
 env.VITE_APP_CHECK_SITE_KEY='ci-public-nondeployable-app-check-key-000';
 return env;
}
test('explicit nondeployable prototype profile validates exact flags without changing Hosting-only approval',()=>{
 const env=prototypeFixture();
 assert.deepEqual(checkConfig(env,hosting,{profile:PROTOTYPE_PROFILE}),[]);
 assert.notEqual(checkConfig(env,hosting).length,0);
 assert.notEqual(checkConfig(fixture(),hosting,{profile:PROTOTYPE_PROFILE}).length,0);
 assert.notEqual(checkConfig(env,hosting,{profile:'unknown'}).length,0);
});
test('prototype profile refuses every conflicting or absent flag, real keys and unknown Vite variables',()=>{
 for(const [key,value] of Object.entries(PROTOTYPE_FLAGS)){
  for(const invalid of [undefined,value==='true'?'false':'true','YES']){
   const env=prototypeFixture();if(invalid===undefined)delete env[key];else env[key]=invalid;
   assert.match(checkConfig(env,hosting,{profile:PROTOTYPE_PROFILE}).join('\n'),new RegExp(key));
  }
 }
 for(const env of [{...prototypeFixture(),CI:'false'},{...prototypeFixture(),VITE_APP_CHECK_SITE_KEY:'owner-public-site-key-000000'},{...prototypeFixture(),VITE_UNKNOWN_FEATURE:'true'}])
  assert.notEqual(checkConfig(env,hosting,{profile:PROTOTYPE_PROFILE}).length,0);
});

test('owner artifact preparation is separate from CI and Hosting-only profiles',()=>{
 const env={...prototypeFixture(),CI:'false'};
 const config=JSON.parse(env.VITE_FIREBASE_CONFIG);
 // Format-only fixture, not a usable API key or an actual build.
 config.apiKey='AIza'+'A'.repeat(35);
 env.VITE_FIREBASE_CONFIG=JSON.stringify(config);
 env.VITE_APP_CHECK_SITE_KEY='6L'+'B'.repeat(38);
 assert.deepEqual(checkConfig(env,hosting,{profile:PROTOTYPE_PREPARE_PROFILE}),[]);
 assert.notEqual(checkConfig(env,hosting).length,0);
 assert.notEqual(checkConfig(env,hosting,{profile:PROTOTYPE_PROFILE}).length,0);
 assert.notEqual(checkConfig(prototypeFixture(),hosting,{profile:PROTOTYPE_PREPARE_PROFILE}).length,0);
 for(const bad of [{...env,CI:'true'},{...env,VITE_UNKNOWN:'x'},{...env,VITE_ENABLE_REFLECT_RAILWAY_AI:'true'},
  {...env,VITE_FIREBASE_CONFIG:JSON.stringify({...config,private_key:'not-public'})},
  {...env,VITE_FIREBASE_CONFIG:JSON.stringify({...config,storageBucket:'foreign.appspot.com'})}]){
   assert.notEqual(checkConfig(bad,hosting,{profile:PROTOTYPE_PREPARE_PROFILE}).length,0);
 }
});

test('prototype preparation pins accepted Node and npm toolchain before build',()=>{
 assert.deepEqual(checkPrototypeToolchain('v22.23.5','10.9.9'),{node:'v22.23.5',npm:'10.9.9'});
 for(const version of ['v25.2.1','v22.12.0','v24.0.0'])assert.throws(()=>checkPrototypeToolchain(version,'10.9.9'),/Node v22.23.5/);
 assert.throws(()=>checkPrototypeToolchain('v22.23.5','11.6.2'),/npm 10.9.9/);
});

test('prototype Rules config permits only exact isolated Rules, not additional deployment targets',()=>{
 const config={firestore:{rules:'tests/staging/firestore.prototype-isolation.candidate.rules'}};
 assert.equal(checkPrototypeRulesConfig(config),true);
 for(const bad of [{}, {firestore:{rules:'server/hosted/firestore.rules'}},
   {firestore:{...config.firestore,indexes:'firestore.indexes.json'}},
   {...config,hosting:{}},{...config,functions:[]},{...config,storage:{}}])
  assert.throws(()=>checkPrototypeRulesConfig(bad),/Prototype Rules config/);
});

test('synthetic AI profile is CI-only, exact recovery/memory flags, and cannot reuse another release approval',()=>{
 const {SYNTHETIC_AI_PROFILE,SYNTHETIC_AI_FLAGS}=require('./staging-release-guard.cjs');
 const env={...prototypeFixture(),...SYNTHETIC_AI_FLAGS};
 assert.deepEqual(checkConfig(env,hosting,{profile:SYNTHETIC_AI_PROFILE}),[]);
 for(const profile of [undefined,PROTOTYPE_PROFILE,PROTOTYPE_PREPARE_PROFILE])
  assert.notEqual(checkConfig(env,hosting,{profile}).length,0);
 for(const [key,value] of Object.entries(SYNTHETIC_AI_FLAGS)){
  for(const invalid of [undefined,value==='true'?'false':'true','YES']){
   const bad={...env};if(invalid===undefined)delete bad[key];else bad[key]=invalid;
   assert.match(checkConfig(bad,hosting,{profile:SYNTHETIC_AI_PROFILE}).join('\n'),new RegExp(key));
  }
 }
 for(const bad of [{...env,CI:'false'},{...env,VITE_UNKNOWN_FEATURE:'true'},
  {...env,VITE_APP_CHECK_SITE_KEY:'owner-public-site-key-000000'},
  {...env,VITE_FIREBASE_CONFIG:JSON.stringify({...JSON.parse(env.VITE_FIREBASE_CONFIG),apiKey:'AIza'+'A'.repeat(35)})}])
  assert.notEqual(checkConfig(bad,hosting,{profile:SYNTHETIC_AI_PROFILE}).length,0);
 assert.deepEqual(checkConfig(prototypeFixture(),hosting,{profile:PROTOTYPE_PROFILE}),[]);
});

test('synthetic AI owner preparation requires real-shaped public config and never accepts CI or prototype flags',()=>{
 const {SYNTHETIC_AI_PROFILE,SYNTHETIC_AI_FLAGS,SYNTHETIC_AI_PREPARE_PROFILE}=require('./staging-release-guard.cjs');
 const env={...prototypeFixture(),...SYNTHETIC_AI_FLAGS,CI:'false'};
 const config=JSON.parse(env.VITE_FIREBASE_CONFIG);
 config.apiKey='AIza'+'A'.repeat(35);
 env.VITE_FIREBASE_CONFIG=JSON.stringify(config);
 env.VITE_APP_CHECK_SITE_KEY='6L'+'B'.repeat(38);
 assert.deepEqual(checkConfig(env,hosting,{profile:SYNTHETIC_AI_PREPARE_PROFILE}),[]);
 for(const profile of ['hosting-only',PROTOTYPE_PROFILE,PROTOTYPE_PREPARE_PROFILE,SYNTHETIC_AI_PROFILE])
  assert.notEqual(checkConfig(env,hosting,{profile}).length,0);
 for(const bad of [{...env,CI:'true'},{...env,VITE_ENABLE_REFLECT_AI_RECOVERY:'false'},
  {...env,VITE_ENABLE_REFLECT_CLOUD_AI:'true'},{...env,VITE_REFLECT_XAI_KEY:'fixture-secret'},
  {...env,VITE_FIREBASE_CONFIG:JSON.stringify({...config,private_key:'fixture-secret'})},
  {...prototypeFixture(),...SYNTHETIC_AI_FLAGS,CI:'false'}])
  assert.notEqual(checkConfig(bad,hosting,{profile:SYNTHETIC_AI_PREPARE_PROFILE}).length,0);
 assert.deepEqual(checkConfig({...env,...PROTOTYPE_FLAGS},hosting,{profile:PROTOTYPE_PREPARE_PROFILE}),[]);
});

test('session directory candidate is CI-only and cannot enter any old preparation profile',()=>{
 const {SESSION_DIRECTORY_PROFILE,SESSION_DIRECTORY_FLAGS,SESSION_DIRECTORY_RULES,
  SYNTHETIC_AI_PROFILE,SYNTHETIC_AI_PREPARE_PROFILE}=require('./staging-release-guard.cjs');
 const env={...prototypeFixture(),...SESSION_DIRECTORY_FLAGS};
 assert.deepEqual(checkConfig(env,hosting,{profile:SESSION_DIRECTORY_PROFILE}),[]);
 for(const profile of ['hosting-only',PROTOTYPE_PROFILE,PROTOTYPE_PREPARE_PROFILE,SYNTHETIC_AI_PROFILE,SYNTHETIC_AI_PREPARE_PROFILE])
  assert.notEqual(checkConfig(env,hosting,{profile}).length,0);
 for(const [key,value] of Object.entries(SESSION_DIRECTORY_FLAGS)){
  for(const invalid of [undefined,value==='true'?'false':'true','YES']){
   const bad={...env};if(invalid===undefined)delete bad[key];else bad[key]=invalid;
   assert.match(checkConfig(bad,hosting,{profile:SESSION_DIRECTORY_PROFILE}).join('\n'),new RegExp(key));
  }
 }
 for(const bad of [{...env,CI:'false'},{...env,VITE_UNKNOWN_FEATURE:'true'},
  {...env,VITE_APP_CHECK_SITE_KEY:'owner-public-site-key-000000'},
  {...env,VITE_FIREBASE_CONFIG:JSON.stringify({...JSON.parse(env.VITE_FIREBASE_CONFIG),apiKey:'AIza'+'A'.repeat(35)})}])
  assert.notEqual(checkConfig(bad,hosting,{profile:SESSION_DIRECTORY_PROFILE}).length,0);
 assert.throws(()=>checkPrototypeRulesConfig({firestore:{rules:SESSION_DIRECTORY_RULES}}),/Prototype Rules config/);
});

test('directory owner preparation is distinct from CI and existing release profiles',()=>{
 const {SESSION_DIRECTORY_PROFILE,SESSION_DIRECTORY_FLAGS,SESSION_DIRECTORY_OWNER_PROFILE,
  SESSION_DIRECTORY_PREPARE_PROFILE,SESSION_DIRECTORY_RULES,checkDirectoryRulesConfig,
  SYNTHETIC_AI_PROFILE,SYNTHETIC_AI_PREPARE_PROFILE}=require('./staging-release-guard.cjs');
 const env={...prototypeFixture(),...SESSION_DIRECTORY_FLAGS,CI:'false'};
 const config=JSON.parse(env.VITE_FIREBASE_CONFIG);
 config.apiKey='AIza'+'A'.repeat(35);
 env.VITE_FIREBASE_CONFIG=JSON.stringify(config);
 env.VITE_APP_CHECK_SITE_KEY='6L'+'B'.repeat(38);
 assert.deepEqual(checkConfig(env,hosting,{profile:SESSION_DIRECTORY_PREPARE_PROFILE}),[]);
 for(const profile of ['hosting-only',PROTOTYPE_PROFILE,PROTOTYPE_PREPARE_PROFILE,
   SYNTHETIC_AI_PROFILE,SYNTHETIC_AI_PREPARE_PROFILE,SESSION_DIRECTORY_PROFILE,SESSION_DIRECTORY_OWNER_PROFILE])
   assert.notEqual(checkConfig(env,hosting,{profile}).length,0);
 for(const bad of [{...env,CI:'true'},{...env,VITE_ENABLE_REFLECT_SESSION_DIRECTORY:'false'},
   {...env,VITE_UNKNOWN_FEATURE:'true'},{...env,VITE_APP_CHECK_SITE_KEY:'ci-public-nondeployable-app-check-key-000'},
   {...env,VITE_FIREBASE_CONFIG:JSON.stringify({...config,private_key:'fixture-secret'})}])
   assert.notEqual(checkConfig(bad,hosting,{profile:SESSION_DIRECTORY_PREPARE_PROFILE}).length,0);
 const rules={firestore:{rules:SESSION_DIRECTORY_RULES}};
 assert.equal(checkDirectoryRulesConfig(rules),true);
 for(const bad of [{},{firestore:{rules:'server/hosted/firestore.rules'}},
   {firestore:{...rules.firestore,indexes:'indexes.json'}},{...rules,hosting:{}},{...rules,functions:[]}])
   assert.throws(()=>checkDirectoryRulesConfig(bad),/Directory Rules config/);
});
