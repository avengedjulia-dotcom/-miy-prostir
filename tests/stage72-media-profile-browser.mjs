import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

export async function verifyMediaProfiles({profiles,transport}){
 const base=new URL(process.env.MP_TEST_URL||'http://127.0.0.1:18978/');
 const html=(await readFile('index.html','utf8')).replace('offl();route();Cloud.init();',`
 window.mediaFixture=(actor,house,rows)=>{
  Cloud.user={id:actor};Cloud.hh={id:house};Cloud.snap={};S={...blank(),people:[],wishLists:[]};
  Cloud.merge(rows);CFG.financeLedger=true;Cloud.profile=Cloud.profileKey(actor,house);
  Cloud.sb={rpc:(name,args)=>window.mediaTransport(name,args)};render();
 };
 window.mediaSync=()=>Cloud.sync();
 window.mediaPublic=publicBackupData;
 window.mediaBackup=()=>ACT['daily-backup']();
 window.mediaDecode=(data,password)=>Daily.decodeBackup(data,password);
 offl();route();`);
 const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
 try{
  for(const {actor,house,rows,review,canSeeShared,canSeePrivate} of profiles){
   const context=await browser.newContext({serviceWorkers:'block',acceptDownloads:true});
   await context.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin!==base.origin)return route.abort();
    if(route.request().isNavigationRequest())return route.fulfill({contentType:'text/html',body:html});
    if(url.pathname==='/config.js')return route.fulfill({contentType:'application/javascript',body:'window.MP_CONFIG={};'});
    return route.continue();
   });
   const page=await context.newPage();
   await page.exposeFunction('mediaTransport',(name,args)=>({data:transport(actor,name,args)}));
   await page.goto(new URL('#media',base).href);
   await page.evaluate(({actor,house,rows})=>window.mediaFixture(actor,house,rows),{actor,house,rows});
   assert.equal(await page.getByText('MEDIA_SHARED_MARKER',{exact:true}).count(),canSeeShared?1:0);
   assert.equal(await page.getByText('MEDIA_PRIVATE_MARKER',{exact:true}).count(),canSeePrivate?1:0);
   await page.locator('#q').fill('MEDIA_PRIVATE_MARKER');
   assert.equal(await page.locator('#sres [data-act=stage-search-open]').count(),canSeePrivate?1:0);
   await page.locator('#q').fill('MEDIA_SHARED_MARKER');
   assert.equal(await page.locator('#sres [data-act=stage-search-open]').count(),canSeeShared?1:0);
   await page.locator('#q').fill('MEDIA_A_REVIEW');
   assert.equal(await page.locator('#sres [data-act=stage-search-open]').count(),0);
   await page.locator('#q').fill('');
   assert.doesNotMatch(JSON.stringify(await page.evaluate(()=>window.mediaPublic())),/MEDIA_/);
   await page.evaluate(()=>window.mediaBackup());
   const backup=page.locator('[data-form=daily-backup]');
   const password='synthetic-media-password';
   await backup.locator('[name=password]').fill(password);
   const [download]=await Promise.all([page.waitForEvent('download'),backup.locator('button.pri').click()]);
   const encrypted=await readFile(await download.path(),'utf8');
   assert.doesNotMatch(encrypted,/MEDIA_/);
   const restored=await page.evaluate(({encrypted,password})=>window.mediaDecode(encrypted,password),{encrypted,password});
   const serialized=JSON.stringify(restored.state);
   assert.equal(serialized.includes('MEDIA_PRIVATE_MARKER'),canSeePrivate);
   assert.equal(serialized.includes('MEDIA_SHARED_MARKER'),canSeeShared);
   for(const other of ['MEDIA_A_REVIEW','MEDIA_B_REVIEW'])assert.equal(serialized.includes(other),review===other);
   await page.keyboard.press('Escape');
   if(canSeeShared){
    await page.locator('[data-act=media-open][data-id=public-title]').click();
    assert.equal(await page.getByText(review,{exact:true}).count(),1);
   }
   if(canSeePrivate){
    await context.setOffline(true);
    await page.locator('[data-act=media-progress]').click();
    const form=page.locator('[data-form=media-progress]');
    await form.locator('[name=review]').fill('MEDIA_SYNCED_REVIEW');
    await form.locator('button.pri').click();
    assert.equal(await page.evaluate(()=>window.mediaSync()),false);
    await context.setOffline(false);
    assert.equal(await page.evaluate(()=>window.mediaSync()),true);
    assert.equal(await page.evaluate(()=>window.mediaSync()),true);
   }
   await context.close();
  }
 }finally{await browser.close()}
 console.log('Chromium: A/B/D library, global search, public and encrypted backup; offline edit synchronized through PostgreSQL');
}
