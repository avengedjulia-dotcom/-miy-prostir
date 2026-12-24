import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

export async function verifyTravelProfiles({profiles,transport}){
 const base=new URL(process.env.MP_TEST_URL||'http://127.0.0.1:18978/');
 const html=(await readFile('index.html','utf8')).replace('offl();route();Cloud.init();',`
 window.tripFixture=(actor,house,rows)=>{
  Cloud.user={id:actor};Cloud.hh={id:house};Cloud.snap={};S={...blank(),people:[],wishLists:[]};
  Cloud.merge(rows);CFG.financeLedger=true;Cloud.profile=Cloud.profileKey(actor,house);
  Cloud.sb={rpc:(name,args)=>window.tripTransport(name,args)};render();
 };
 window.tripSync=()=>Cloud.sync();
 window.tripPublic=publicBackupData;
 window.tripBackup=()=>ACT['daily-backup']();
 window.tripDecode=(data,password)=>Daily.decodeBackup(data,password);
 offl();route();`);
 const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
 try{
  for(const {actor,house,shared,personal,rows} of profiles){
   const context=await browser.newContext({serviceWorkers:'block',acceptDownloads:true});
   await context.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin!==base.origin)return route.abort();
    if(route.request().isNavigationRequest())return route.fulfill({contentType:'text/html',body:html});
    if(url.pathname==='/config.js')return route.fulfill({contentType:'application/javascript',body:'window.MP_CONFIG={};'});
    return route.continue();
   });
   const page=await context.newPage();
   await page.exposeFunction('tripTransport',(name,args)=>({data:transport(actor,name,args)}));
   await page.goto(new URL('#trips',base).href);
   await page.evaluate(({actor,house,rows})=>window.tripFixture(actor,house,rows),{actor,house,rows});
   for(const [title,allowed] of [['SYNTHETIC_TRIP_SHARED',shared],['SYNTHETIC_TRIP_PRIVATE',personal]]){
    assert.equal(await page.getByRole('heading',{name:title,exact:true}).count(),allowed?1:0);
    await page.locator('#q').fill(title);
    assert.equal(await page.locator('#sres [data-act=stage-search-open]').count(),allowed?1:0);
   }
   await page.locator('#q').fill('');
   const exported=await page.evaluate(()=>window.tripPublic());
   assert.equal(exported.homeItems.some(row=>row.trip),false);
   assert.equal(exported.tasks.some(row=>row.id==='trip-task'),shared);
   await page.evaluate(()=>window.tripBackup());
   const backup=page.locator('[data-form=daily-backup]');
   const password='synthetic-travel-password';
   await backup.locator('[name=password]').fill(password);
   const [download]=await Promise.all([page.waitForEvent('download'),backup.locator('button.pri').click()]);
   const encrypted=await readFile(await download.path(),'utf8');
   assert.doesNotMatch(encrypted,/SYNTHETIC_TRIP_/);
   const restored=await page.evaluate(({encrypted,password})=>window.tripDecode(encrypted,password),{encrypted,password});
   const tripRows=restored.state.homeItems.filter(row=>row.trip).sort((a,b)=>a.id.localeCompare(b.id));
   assert.deepEqual(tripRows,rows.filter(row=>row.data?.trip).map(row=>({...row.data,private:row.private})).sort((a,b)=>a.id.localeCompare(b.id)));
   await page.keyboard.press('Escape');
   if(personal){
    const current=()=>transport(actor,'mp_finance_snapshot',{}).rows.find(row=>row.id==='homeItems:trip-private');
    const prior=current();
    for(const scope of ['family','personal']){
     await page.locator('[data-act=trip-open][data-id=trip-private]').click();
     await page.locator('[data-act=trip-edit]').click();
     const editor=page.locator('[data-form=trip-save]');
     await editor.locator('[name=scope]').selectOption(scope);
     await editor.locator('button.pri').click();
     await editor.waitFor({state:'hidden'});
     assert.equal(current().private,scope==='personal');
     for(const other of profiles.filter(profile=>profile.actor!==actor))
      assert.equal(transport(other.actor,'mp_finance_snapshot',{})?.rows.some(row=>row.id===prior.id)||false,other.shared&&scope==='family');
     await page.locator('[data-act=trip-back]').click();
    }
    assert.equal(current().revision,prior.revision+2);
    assert.deepEqual(current().data,prior.data);
   }
   if(shared){
    await page.locator('[data-act=trip-open][data-id=trip-shared]').click();
    const detail=await page.locator('#app').innerText();
    assert.match(detail,/Фактичні витрати: 120[.]00 UAH · Ліміт бюджету: 500[.]00 UAH · Залишок: 380[.]00 UAH/);
    assert.match(detail,/Накопичено · Synthetic savings · 70[.]00 UAH/);
    assert.match(detail,/Накопичено · Synthetic fund · 35[.]00 EUR/);
    assert.equal(await page.locator('[data-act=trip-edit]').count(),personal?1:0);
   }
   if(personal){
    await context.setOffline(true);
    await page.locator('[data-act=trip-edit]').click();
    const form=page.locator('[data-form=trip-save]');
    await form.locator('[name=notes]').fill('Синтетична офлайн-правка');
    await form.locator('button.pri').click();
    assert.equal(await page.evaluate(()=>window.tripSync()),false);
    await context.setOffline(false);
    assert.equal(await page.evaluate(()=>window.tripSync()),true);
    assert.equal(await page.evaluate(()=>window.tripSync()),true);
   }
   await context.close();
  }
 }finally{await browser.close()}
 console.log('Chromium + PostgreSQL: A/B/D sums, permission controls, global search, public export, encrypted backup, and one offline RPC edit');
}
