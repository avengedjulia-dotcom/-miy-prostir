import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

export async function verifySelfcareProfiles({house,profiles,transport,read}){
 const base=new URL(process.env.MP_TEST_URL||'http://127.0.0.1:18978/');
 assert.ok(['127.0.0.1','localhost'].includes(base.hostname));
 const html=(await readFile('index.html','utf8')).replace('offl();route();Cloud.init();',`
 window.careFixture=(actor,house,rows)=>{
  Cloud.user={id:actor};Cloud.hh={id:house};Cloud.snap={};S={...blank(),people:[],wishLists:[]};
  Cloud.merge(rows);CFG.financeLedger=true;Cloud.profile=Cloud.profileKey(actor,house);
  Cloud.sb={rpc:(name,args)=>window.careTransport(name,args)};render();
 };
 window.careSync=()=>Cloud.sync();
 window.carePublic=publicBackupData;
 window.careBackup=()=>ACT['daily-backup']();
 window.careDecode=(data,password)=>Daily.decodeBackup(data,password);
 offl();route();`);
 const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
 const key=id=>'homeItems:'+id;
 const db=id=>read().find(row=>row.id===key(id));
 const go=async(page,path)=>page.goto(new URL(path,base).href);
 try{
  for(const {actor,index} of profiles){
   const current=()=>transport(actor,'mp_finance_snapshot',{})?.rows||[];
   const context=await browser.newContext({serviceWorkers:'block',acceptDownloads:true});
   await context.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin!==base.origin)return route.abort();
    if(route.request().isNavigationRequest())return route.fulfill({contentType:'text/html',body:html});
    if(url.pathname==='/config.js')return route.fulfill({contentType:'application/javascript',body:'window.MP_CONFIG={};'});
    return route.continue();
   });
   const page=await context.newPage();
   await page.exposeFunction('careTransport',(name,args)=>({data:transport(actor,name,args)}));
   const hydrate=async()=>page.evaluate(({actor,house,rows})=>window.careFixture(actor,house,rows),{actor,house,rows:current()});
   await go(page,'#selfcare');await hydrate();
   const search=async(title,allowed)=>{
    await page.locator('#q').fill(title);
    assert.equal(await page.locator('#sres [data-act=stage-search-open]').count(),allowed?1:0,title);
   };
   await search('SYNTHETIC_CARE_FAMILY',index<3);
   await search('SYNTHETIC_CARE_A_UPDATED',index===0);
   await search('SYNTHETIC_CARE_B_UPDATED',index===1);
   await page.locator('#q').fill('');
   await page.locator('[data-act=care-archive-view]').click();
   for(const [id,allowed] of [['care-archive-family',index<3],['care-archive-private',index===0]])
    assert.equal(await page.locator('[data-care-row="'+id+'"]').count(),allowed?1:0);
   await page.locator('[data-act=care-archive-view]').click();
   await go(page,'#storage');
   for(const [label,allowed] of [['SYNTHETIC_CARE_TRASH_FAMILY',index===0],['SYNTHETIC_CARE_TRASH_PRIVATE',index===0]])
    assert.equal(await page.locator('#app').getByText(label,{exact:true}).count(),allowed?1:0);
   await go(page,'#shop');
   for(const [id,label,allowed] of [['care-shop-shared','SYNTHETIC_SHOP_SHARED',index<3],['care-shop','SYNTHETIC_CARE_SHOP',index===0]]){
    const purchase=page.locator('[data-act=sbuy][data-id="'+id+'"]');
    if(allowed)await purchase.waitFor({state:'visible'});
    assert.equal(await purchase.count(),allowed?1:0,id);
    assert.equal((await page.locator('#app').innerText()).includes(label),allowed,label);
   }
   const exported=await page.evaluate(()=>window.carePublic());
   assert.equal(exported.homeItems.some(row=>row.care),false);
   assert.equal(exported.shop.some(row=>row.id==='care-shop'),false);
   assert.equal(exported.shop.some(row=>row.id==='care-shop-shared'),index<3);
   await go(page,'#selfcare');
   await page.evaluate(()=>window.careBackup());
   const backup=page.locator('[data-form=daily-backup]');
   const password='synthetic-selfcare-backup';
   await backup.locator('[name=password]').fill(password);
   const [download]=await Promise.all([page.waitForEvent('download'),backup.locator('button.pri').click()]);
   const encrypted=await readFile(await download.path(),'utf8');
   const decoded=await page.evaluate(({encrypted,password})=>window.careDecode(encrypted,password),{encrypted,password});
   const sortable=items=>items.sort((a,b)=>a.id.localeCompare(b.id));
   assert.deepEqual(sortable(decoded.state.homeItems.filter(row=>row.care)),sortable(current()
    .filter(row=>row.data?.care).map(row=>({...row.data,private:row.private}))));
   for(const [id,allowed] of [['care-shop',index===0],['care-shop-shared',index<3]])
    assert.equal(decoded.state.shop.some(row=>row.id===id),allowed);
   await page.keyboard.press('Escape');
   if(index<2){
    const ownId=index===0?'care-private':'care-b',otherId=index===0?'care-b':'care-private';
    await hydrate();
    const before=db(ownId),other=db(otherId),mark='SYNTHETIC_BROWSER_'+index;
    await context.setOffline(true);
    await page.locator('[data-care-row="'+ownId+'"] [data-act=care-edit]').click();
    const editor=page.locator('[data-form=care-save]');
    await editor.locator('[name=impressions]').fill(mark);
    await editor.locator('button.pri').click();await editor.waitFor({state:'hidden'});
    assert.deepEqual(db(ownId),before);
    await context.setOffline(false);
    await page.evaluate(()=>window.careSync());
    const changed=db(ownId);
    assert.equal(changed.revision,before.revision+1);
    assert.deepEqual(changed.data,{...before.data,care:{...before.data.care,brand:'',category:'',opened:'',expires:'',
     notes:before.data.care.notes||'',impressions:mark}});
    assert.deepEqual(db(otherId),other);
    await page.evaluate(()=>window.careSync());
    assert.deepEqual(db(ownId),changed);
    await page.reload();await hydrate();
    assert.match(await page.locator('[data-care-row="'+ownId+'"]').innerText(),new RegExp(mark));
   }
   await context.close();
  }
  console.log('Chromium test HTTP bridge and local PostgreSQL: A–D derived views, exact decoded backup, independent A/B edit and sync/reload');
 }finally{await browser.close()}
}
