"use strict";
// Real Chromium and actual React panels, synthetic transport only.
// No staging environment override, real tokens, provider calls or server claim.
const assert=require("node:assert/strict");
async function runConsentRecovery(browser,{protectBrowser,base}){
 const context=await browser.newContext();
 await protectBrowser(context);
 let active=true,lists=0,revokes=0,previews=0,hold=false,release=null;
 const sourceId="synthetic-source",grantId="synthetic-grant-000001",excerpt="Synthetic private excerpt QA";
 const grants=()=>active?[{grantId,sourceId,scope:"session-turns",expiresAtMs:Date.now()+600000}]:[];
 const scripts={
  contextConsentService:`export const contextConsentUiEnabled=true,CONTEXT_SCOPE='session-turns',CONTEXT_CONSENT_VERSION='2026-11-10-01';export async function requestContextConsent(cmd,opts){opts.assertCurrent();const r=await window.__qaConsent(cmd);opts.assertCurrent();return r;}`,
  contextPreviewService:`export const contextPreviewUiEnabled=true;export async function requestContextPreview(cmd,opts){opts.assertCurrent();const r=await window.__qaPreview(cmd);opts.assertCurrent();return r;}`,
  sessionMemoryPreviewService:`export const sessionMemoryPreviewUiEnabled=true;export async function requestSessionMemoryPreview(cmd,opts){opts.assertCurrent();const r=await window.__qaPreview(cmd);opts.assertCurrent();return r;}`,
  sessionMemoryReplyService:`export const sessionMemoryReplyUiEnabled=true;`,
  stagingPreviewGate5Audit:`export const gate5PreviewQaUiEnabled=false,GATE5_SESSION_ID='',GATE5_SESSION_TITLE='';export function gate5SafeError(){return 'disabled'};export function runGate5PreviewAudit(){throw Error('disabled')}`
 };
 try{
  // Intercept only exact localhost Vite source-module requests.
  await context.route(url=>url.origin===base&&Object.keys(scripts).some(k=>url.pathname==='/src/api/'+k+'.js'),async route=>{
   const key=new URL(route.request().url()).pathname.split('/').at(-1).replace('.js','');
   await route.fulfill({contentType:'application/javascript',body:scripts[key]});
  });
  await context.exposeBinding('__qaConsent',async (_,{action})=>{
   if(action==='list'){lists++;return {grants:grants()};}
   if(action==='revoke'){revokes++;active=false;return {status:'revoked'};}
   throw Error('unexpected synthetic consent operation');
  });
  await context.exposeBinding('__qaPreview',async ()=>{
   previews++;if(hold)await new Promise(resolve=>{release=resolve;});
   if(!active)throw Error('permission-denied');
   return {sourceId,scope:'session-turns',previewHash:'a'.repeat(64),approvalDigest:'b'.repeat(64),
    requestId:'synthetic-request-001',turns:[{sourceTurnId:'u1',role:'user',content:excerpt,truncated:false}],
    totalBytes:excerpt.length,sourceTurnCount:1,truncated:false};
  });
  const a=await context.newPage(),b=await context.newPage();
  const url=base+'/tests/emulator/consent-recovery-fixture.html';
  await a.goto(url);await b.goto(url);
  const review=p=>p.getByLabel('Просмотр истории перед отправкой');
  const manage=p=>p.getByLabel('Разрешения на историю');
  const lookup=p=>review(p).getByRole('button',{name:'Проверить разрешение',exact:true});
  const inspect=p=>review(p).getByRole('button',{name:'Посмотреть до четырёх реплик'});
  const check=p=>manage(p).getByRole('button',{name:'Проверить разрешения'});
  async function show(p){
   await lookup(p).click();await inspect(p).click();
   await review(p).getByText(excerpt,{exact:true}).waitFor();
   await review(p).getByRole('checkbox',{name:/Я ознакомился/}).check();
   await review(p).getByRole('checkbox',{name:/Я отдельно разрешаю/}).check();
   assert.equal(await review(p).getByRole('button',{name:/Отправить в Grok с историей/}).isEnabled(),true);
  }
  async function cleared(p){
   await review(p).getByText(excerpt,{exact:true}).waitFor({state:'hidden'});
   await p.waitForFunction(()=>!document.querySelector('.reflect-memory-review-turns'));
   assert.equal(await inspect(p).isDisabled(),true);
   assert.equal(await review(p).getByRole('button',{name:/Отправить в Grok с историей/}).count(),0);
   assert.equal(await p.evaluate(()=>window.__syntheticPaidCalls||0),0);
  }
  await lookup(a).waitFor();await check(b).waitFor();
  assert.equal(lists,0);assert.equal(previews,0);
  // Use two actual pages without activating a second provider session.
  await check(b).click();await manage(b).getByRole('button',{name:'Отозвать',exact:true}).waitFor();
  await show(a);
  await manage(b).getByRole('button',{name:'Отозвать',exact:true}).click();
  await manage(b).getByText('Действующих разрешений нет.',{exact:true}).waitFor();
  await cleared(a);assert.equal(revokes,1);
  await lookup(a).click();await review(a).getByText(/Действующего разрешения на эту беседу нет/).waitFor();
  assert.equal(await inspect(a).isDisabled(),true);
  console.log('C1_S3_BROWSER_MULTI_TAB_CONSENT_PASS');
  // Re-enable only the synthetic fixture server for an independent case.
  active=true;await show(a);await context.setOffline(true);
  await cleared(a);assert.equal(await lookup(a).isDisabled(),true);
  active=false;
  const count=lists;await context.setOffline(false);
  await a.waitForFunction(()=>navigator.onLine===true);
  await lookup(a).waitFor();assert.equal(lists,count);
  await lookup(a).click();await review(a).getByText(/Действующего разрешения на эту беседу нет/).waitFor();
  assert.equal(await inspect(a).isDisabled(),true);
  // Delayed synthetic result while offline must not restore old preview.
  active=true;await lookup(a).click();hold=true;
  await inspect(a).click();
  for(let i=0;i<100&&!release;i++)await new Promise(r=>setTimeout(r,20));
  assert.equal(typeof release,'function');
  await context.setOffline(true);await cleared(a);release();hold=false;
  await context.setOffline(false);await cleared(a);
  assert.equal(await a.evaluate(()=>window.__syntheticPaidCalls||0),0);
  console.log('C1_S3_BROWSER_OFFLINE_CONSENT_PASS');
 }finally{if(release)release();await context.close();}
}
module.exports={runConsentRecovery};
