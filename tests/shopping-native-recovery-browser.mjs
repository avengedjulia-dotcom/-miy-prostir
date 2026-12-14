import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';

const base=process.env.MP_TEST_URL;
const fixture=process.env.MP_PG_FIXTURE;
const container=process.env.MP_PG_CONTAINER;
assert.ok(base&&fixture&&container,'Run via shopping-concurrency-postgres.sh with MP_NATIVE_BROWSER_TEST and MP_TEST_URL');
const user='10000000-0000-4000-8000-000000000002';
const house='20000000-0000-4000-8000-000000000001';
const fixtureRows=async name=>JSON.parse(await readFile(resolve(fixture,name+'.json'),'utf8'));
const before=await fixtureRows('b-before'), after=await fixtureRows('b-restored');
const owner=await fixtureRows('a-restored'), member=await fixtureRows('d-restored');
assert.ok(before.some(row=>row.id==='shop:race-batch'));
assert.ok(owner.some(row=>row.id==='shop:race-batch'));
for(const rows of [after,member]){
 assert.ok(!rows.some(row=>row.id==='shop:race-batch'||row.id==='templates:race'));
 assert.ok(rows.some(row=>row.id==='homeItems:race-stock'));
}

const html=await readFile('index.html','utf8');
const source=html.replace('offl();route();Cloud.init();',`offl();route();
window.__nativeRecovery={
 mount(user,house,rows){
  Cloud.user={id:user};Cloud.hh={id:house,name:'Native fixture'};Cloud.profile='native-recovery:'+user;
  Cloud.merge(rows);render();
 },
 fixtures(){
  S.prefs.shoppingRules=[{id:'native-rule',title:'Read only fixture',next:'2026-12-20'}];
  S.prefs.shoppingDrafts=[{id:'native-refill',kind:'ssRefill',original:'Native refill'}];
  S.prefs.dash.forEach(widget=>{if(widget.id.startsWith('ss'))widget.hidden=false});
 },
 export(){ACT['daily-backup']()},
 status(){return {rule:S.prefs.shoppingRules?.[0]?.id,draft:S.prefs.shoppingDrafts?.[0]?.id,
  permitted:!!invRow('race-stock'),privateRows:S.shop.filter(row=>row.shoppingListId==='race').length,
  own:S.notes.some(note=>note.id==='native-b-own'),profile:Cloud.profile,route:U.view}},
 navigate(route){go(route)},
 async sync(){Cloud.merge(await window.__nativeSnapshot());render()}
};`);
const browser=await chromium.launch({executablePath:process.env.MP_CHROMIUM||'/usr/bin/chromium',args:['--no-sandbox']});
try{
 async function newProfile(viewport,rows){
  const context=await browser.newContext({viewport,acceptDownloads:true});
  await context.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(url.origin!==new URL(base).origin)return route.abort();
   if(route.request().isNavigationRequest()&&url.pathname==='/')return route.fulfill({contentType:'text/html',body:source});
   if(url.pathname==='/config.js')return route.fulfill({contentType:'text/javascript',
    body:'window.MP_CONFIG={smartShopping:true,shoppingACL:true,shoppingLinks:true,shoppingFinal:true,homeInventory:true,homeRecipes:true,homeMealPlans:true};'});
   return route.continue();
  });
  const page=await context.newPage();
  page.setDefaultTimeout(9000);
  await page.goto(base+'#shop');
  await page.evaluate(([user,house,rows])=>window.__nativeRecovery.mount(user,house,rows),[user,house,rows]);
  return page;
 }
 const desktop=await newProfile({width:1280,height:900},before);
 await desktop.evaluate(()=>{window.__nativeRecovery.fixtures();window.__nativeRecovery.export()});
 await desktop.locator('[data-form="daily-backup"] [name="password"]').fill('native-recovery-passphrase');
 const [download]=await Promise.all([desktop.waitForEvent('download'),desktop.locator('[data-form="daily-backup"] button').click()]);
 const bytes=await readFile(await download.path());
 const mobile=await newProfile({width:390,height:844},after);
 async function restore(){
  await mobile.evaluate(()=>window.__nativeRecovery.export());
  await mobile.locator('[data-form="daily-restore"] [name="file"]').setInputFiles({name:'native-copy.json',mimeType:'application/json',buffer:bytes});
  await mobile.locator('[data-form="daily-restore"] [name="password"]').fill('native-recovery-passphrase');
  await mobile.locator('[data-form="daily-restore"] button').first().click();
  await mobile.locator('#askYes').click();
  await mobile.locator('#modal').waitFor({state:'hidden'});
 }
 await restore();
 await mobile.exposeFunction('__nativeSnapshot',()=>{
  const sql=`set role authenticated; select set_config('request.jwt.claim.sub','${user}',false);
   select public.mp_finance_snapshot('${house}')->'rows';`;
  return JSON.parse(execFileSync('docker',['exec','-i',container,'psql','-XqAt','-U','postgres','-d','shopping_restore',
   '-v','ON_ERROR_STOP=1'],{input:sql,encoding:'utf8'}).trim().split('\n').at(-1));
 });
 await mobile.evaluate(()=>window.__nativeRecovery.sync());
 const restored=await mobile.evaluate(()=>window.__nativeRecovery.status());
 assert.deepEqual(restored,{rule:'native-rule',draft:'native-refill',permitted:true,privateRows:0,own:true,profile:'native-recovery:'+user,route:'shop'});
 await restore();
 assert.deepEqual(await mobile.evaluate(()=>window.__nativeRecovery.status()),restored);

 const forbidden=/race-(batch|credit|revoke)(?=["'<>\s]|$)/;
 for(const view of ['today','shop','family','inbox','calendar','recipes','supplies','fin','storage']){
  await mobile.evaluate(view=>window.__nativeRecovery.navigate(view),view);
  await mobile.waitForFunction(view=>window.__nativeRecovery.status().route===view,view);
  assert.doesNotMatch(await mobile.locator('#app').innerHTML(),forbidden,view);
  if(view==='recipes'){
   await mobile.locator('[data-act="rc-tab"][data-v="menu"]').click();
   assert.doesNotMatch(await mobile.locator('#app').innerHTML(),forbidden,'menu');
  }
 }
 await mobile.evaluate(()=>window.__nativeRecovery.navigate('shop'));
 await mobile.waitForFunction(()=>window.__nativeRecovery.status().route==='shop');
 await mobile.locator('button.fab[data-act="qa"]:visible').first().click();
 await mobile.locator('[data-act="stage-add"][data-v="shop"]').click();
 assert.doesNotMatch(await mobile.locator('#mb').innerHTML(),forbidden);
 await mobile.keyboard.press('Escape');
 for(const tab of ['lists','receipts','history']){
  const button=mobile.locator('[data-act="ss-tab"][data-v="'+tab+'"]');
  if(await button.count()){
   await button.click();
   assert.doesNotMatch(await mobile.locator('#app').innerHTML(),forbidden);
  }
 }
 await mobile.evaluate(()=>window.__nativeRecovery.navigate('family'));
 await mobile.locator('#app a[href="#shop"]').click();
 await mobile.waitForFunction(()=>window.__nativeRecovery.status().route==='shop');
 await mobile.evaluate(()=>window.__nativeRecovery.navigate('notes'));
 await mobile.locator('#app [data-act="nopen"][data-id="native-b-own"]').click();
 const edit=mobile.locator('[data-form="note-edit"] [name="title"]');
 await edit.fill('Private recovery note, draft edit');
 assert.doesNotMatch(await mobile.locator('#mb').innerHTML(),forbidden);
 await mobile.keyboard.press('Escape');
 await mobile.goBack();
 await mobile.waitForFunction(()=>window.__nativeRecovery.status().route==='shop');
 await mobile.locator('#bellBtn').click();
 assert.doesNotMatch(await mobile.locator('#mb').innerText(),forbidden);
 await mobile.keyboard.press('Escape');
 if(process.env.MP_SCREENSHOTS){
  await mobile.evaluate(()=>window.__nativeRecovery.navigate('shop'));
  await mobile.screenshot({path:resolve(process.env.MP_SCREENSHOTS,'mobile-native-restored.png')});
  await desktop.screenshot({path:resolve(process.env.MP_SCREENSHOTS,'desktop-native-backup.png')});
 }

 await desktop.evaluate(([user,house,rows])=>window.__nativeRecovery.mount(user,house,rows),[user,house,after]);
 const search=desktop.locator('#q');
 await search.fill('Batch original');
 assert.doesNotMatch(await desktop.locator('#sres').innerHTML(),forbidden);
 await search.fill('');
 // Confirm stale destination denial through the same restored PostgreSQL
 // instance that generated the browser's current authorized snapshot.
 const reject=`set role authenticated; select set_config('request.jwt.claim.sub','${user}',false);
 select public.mp_sync_items('${house}', '[{"id":"shop:native-stale","kind":"shop","data":{"id":"native-stale","name":"Synthetic draft","shoppingListId":"race","list":"all"},"private":false,"deleted":false}]');`;
 assert.throws(()=>execFileSync('docker',['exec','-i',container,'psql','-X','-U','postgres','-d','shopping_restore',
  '-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose'],{input:reject,stdio:['pipe','pipe','pipe']}),
 error=>String(error.stderr).includes('42501'));
 console.log('Chromium + native PostgreSQL 16: one household supplies the encrypted profile and restored database; repeated import and stale list destination verified');
}finally{await browser.close()}
