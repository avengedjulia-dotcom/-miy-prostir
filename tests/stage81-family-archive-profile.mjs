import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

export async function verifyArchiveProfiles({house,actors,snapshot,sync,read}){
 const base=new URL(process.env.MP_TEST_URL||'http://127.0.0.1:18978/');
 assert.ok(['127.0.0.1','localhost'].includes(base.hostname));
 const html=(await readFile('index.html','utf8')).replace('offl();route();Cloud.init();',`
 window.archiveTest=(actor,house,rows)=>{
  Cloud.user={id:actor};Cloud.hh={id:house};Cloud.snap={};S={...blank(),people:[],wishLists:[]};
  Cloud.merge(rows);CFG.financeLedger=true;Cloud.profile=Cloud.profileKey(actor,house);
  Cloud.sb={rpc:(name,args)=>window.archiveTransport(name,args)};render();
 };
 window.archivePublic=publicBackupData;
 window.archiveBackup=()=>ACT['daily-backup']();
 window.archiveDecode=Daily.decodeBackup;
 offl();route();`);
 const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
 const id='archive-card',eventId='family-archive:'+id;
 const card=rows=>rows.find(row=>row.id==='homeItems:'+id);
 const event=rows=>rows.find(row=>row.id==='events:'+eventId);
 try{
  for(const [index,actor] of actors.entries()){
   const context=await browser.newContext({serviceWorkers:'block',acceptDownloads:true});
   await context.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin!==base.origin)return route.abort();
    if(route.request().isNavigationRequest())return route.fulfill({contentType:'text/html',body:html});
    if(url.pathname==='/config.js')return route.fulfill({contentType:'application/javascript',body:'window.MP_CONFIG={};'});
    return route.continue();
   });
   const page=await context.newPage();
   await page.clock.setFixedTime(new Date('2028-03-20T10:00:00Z'));
   await page.exposeFunction('archiveTransport',(name,args)=>({
    data:name==='mp_finance_snapshot'?snapshot(actor):sync(actor,...args.p_changes)
   }));
   const hydrate=async()=>page.evaluate(({actor,house,rows})=>window.archiveTest(actor,house,rows),
    {actor,house,rows:snapshot(actor)?.rows||[]});
   await page.goto(new URL('#storage',base).href);
   await hydrate();
   if(index===0){
    for(const scope of ['personal','family']){
     const before=read();
     await page.locator('[data-act=family-archive-edit][data-id="'+id+'"]').click();
     const form=page.locator('[data-form=family-archive-save]');
     assert.equal(await form.locator('[name=link] option:checked').innerText(),'Справи · Спільне джерело');
     await form.locator('[name=scope]').selectOption(scope);
     await form.locator('button.pri').click();
     await form.waitFor({state:'hidden'});
     const after=read(),privateRow=scope==='personal';
     for(const get of [card,event]){
      assert.deepEqual(get(after).data,{...get(before).data,private:privateRow});
      assert.equal(get(after).id,get(before).id);
      assert.equal(get(after).revision,get(before).revision+1);
     }
     for(const [otherIndex,other] of actors.entries()){
      const projection=snapshot(other)?.rows||[];
      const allowed=otherIndex===0||(!privateRow&&otherIndex<3);
      assert.equal(!!card(projection),allowed);
      assert.equal(!!event(projection),allowed);
     }
    }
   }
   const expected=snapshot(actor)?.rows||[];
   const localState=()=>page.evaluate(()=>window.__mpFin.S);
   assert.equal(await page.getByRole('heading',{name:'Синтетична гарантія',exact:true}).count(),index<3?1:0);
   assert.equal(await page.getByRole('heading',{name:'Синтетичний приватний контроль',exact:true}).count(),index===0?1:0);
   await page.locator('#q').fill('Лише безпечна нотатка');
   assert.equal(await page.locator('#sres .sr').count(),index<3?1:0);
   await page.locator('#q').fill('Синтетичний приватний контроль');
   assert.equal(await page.locator('#sres .sr').count(),index===0?1:0);
   await page.locator('#q').fill('');
   await page.locator('[data-act=family-archive-toggle]').click();
   assert.equal(await page.getByRole('heading',{name:'Синтетичний архівний контроль',exact:true}).count(),index<3?1:0);
   assert.equal(await page.getByText('Синтетичний контроль кошика',{exact:true}).count(),index===0?1:0);
   await page.goto(new URL('#calendar',base).href);
   assert.equal((await localState()).events.some(row=>row.id===eventId),index<3);
   const calendar=await page.locator('#app').innerText();
   assert.equal(calendar.includes('Нагадування сімейного архіву'),index<3);
   assert.doesNotMatch(calendar,/Синтетична гарантія|Синтетичний приватний контроль|Лише безпечна нотатка/);
   assert.equal((await localState()).events.some(row=>row.id==='family-archive:archive-private-control'),index===0);
   const exported=await page.evaluate(()=>window.archivePublic());
   for(const row of exported.homeItems)assert.ok(!row.familyArchive);
   for(const row of exported.events)assert.ok(!row.familyArchiveId);
   assert.doesNotMatch(JSON.stringify(exported),/Синтетичн(а гарантія|ий приватний контроль|ий контроль кошика)/);
   await page.evaluate(()=>window.archiveBackup());
   const password='archive-profile-fixture';
   const backup=page.locator('[data-form=daily-backup]');
   await backup.locator('[name=password]').fill(password);
   const [download]=await Promise.all([page.waitForEvent('download'),backup.locator('button.pri').click()]);
   const encrypted=await readFile(await download.path(),'utf8');
   const restored=await page.evaluate(({encrypted,password})=>window.archiveDecode(encrypted,password),{encrypted,password});
   for(const [kind,hasArchive] of [['homeItems',row=>!!row.familyArchive],['events',row=>!!row.familyArchiveId],
    ['trashItems',row=>!!row.item?.familyArchive]]){
    const sort=items=>items.sort((x,y)=>x.id.localeCompare(y.id));
    assert.deepEqual(sort(restored.state[kind].filter(hasArchive)),sort(expected.filter(row=>row.kind===kind&&!row.deleted&&hasArchive(row.data)).map(row=>row.data)),kind);
   }
   await context.close();
  }
  console.log('Stage 8.1 PostgreSQL + Chromium: A–D projections, owner scope UI, search, archive, trash, calendar and decrypted backup');
 }finally{await browser.close()}
}
