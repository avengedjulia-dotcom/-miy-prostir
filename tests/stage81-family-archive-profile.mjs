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
 window.archivePublic=()=>{ACT.settings();ACT.export();};
 window.archiveIcs=()=>ACT.ics();
 window.archiveSync=()=>Cloud.sync();
 window.archiveBackup=()=>ACT['daily-backup']();
 window.archiveDecode=Daily.decodeBackup;
 offl();route();`);
 const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
 const id='archive-card',eventId='family-archive:'+id;
 const card=rows=>rows.find(row=>row.id==='homeItems:'+id);
 const event=rows=>rows.find(row=>row.id==='events:'+eventId);
 async function open(actor){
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
   return {context,page,hydrate};
 }
 try{
  const clients=[];
  for(const actor of actors)clients.push(await open(actor));
  for(const [index,actor] of actors.entries()){
   const {context,page,hydrate}=clients[index];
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
      const viewer=clients[otherIndex].page;
      assert.equal(await viewer.evaluate(()=>window.archiveSync()),otherIndex<3);
      const local=await viewer.evaluate(()=>({cards:window.__mpFin.S.homeItems,events:window.__mpFin.S.events}));
      assert.deepEqual(local.cards.find(row=>row.id===id),allowed?card(after).data:undefined);
      assert.deepEqual(local.events.find(row=>row.id===eventId),allowed?event(after).data:undefined);
     }
    }
   }
   const editId=index===0?'archive-private-control':'archive-b-control';
   if(index===0){
    const baseline=read(),state=()=>page.evaluate(()=>window.__mpFin.S),localBefore=await state();
    const openEdit=async id=>{
     await page.locator('[data-act=family-archive-edit][data-id="'+id+'"]').click();
     return page.locator('[data-form=family-archive-save]');
    };
    const assertRefusal=async text=>{
     await page.locator('#toast').getByText(text,{exact:false}).waitFor();
     assert.deepEqual(await state(),localBefore);
     assert.deepEqual(read(),baseline);
     await page.keyboard.press('Escape');
    };
    let form=await openEdit(id);
    // The existing family form hides private sources entirely.
    assert.equal(await form.locator('[name=link] option').filter({hasText:'Приватне джерело'}).count(),0);
    assert.equal(await form.locator('[name=link] option').filter({hasText:'Синтетична обмежена покупка'}).count(),0);
    await page.keyboard.press('Escape');
    form=await openEdit(editId);
    await form.locator('[name=link]').selectOption(JSON.stringify({kind:'tasks',id:'archive-private-task'}));
    await form.locator('[name=scope]').selectOption('family');
    await form.locator('button.pri').click();
    await assertRefusal('Зміни не збережено');
    await context.setOffline(true);
    form=await openEdit(id);
    await form.locator('[name=scope]').selectOption('personal');
    await form.locator('button.pri').click();
    await assertRefusal('Для зміни видимості підключіться до мережі.');
    await context.setOffline(false);
   }
   if(index<2){
    const own=()=>read().find(row=>row.id==='homeItems:'+editId);
    const other=()=>read().find(row=>row.id==='homeItems:'+(index===0?'archive-b-control':'archive-private-control'));
    const old=own(),otherBefore=other();
    await page.locator('[data-act=family-archive-edit][data-id="'+editId+'"]').click();
    const edit=page.locator('[data-form=family-archive-save]');
    const note='Змінена нотатка '+index;
    await edit.locator('[name=note]').fill(note);
    await edit.locator('button.pri').click();
    await edit.waitFor({state:'hidden'});
    assert.equal(await page.evaluate(()=>window.archiveSync()),true);
    const changed=own();
    const expected={category:old.data.familyArchive.category,date:'',expires:'',reminder:'',...old.data.familyArchive,note};
    assert.deepEqual(changed.data,{...old.data,familyArchive:expected});
    assert.equal(changed.revision,old.revision+1);
    assert.deepEqual(other(),otherBefore);
    await page.reload();await hydrate();
    assert.equal(await page.evaluate(()=>window.archiveSync()),true);
    assert.deepEqual(own(),changed);
    assert.deepEqual(other(),otherBefore);
   }
   const expected=snapshot(actor)?.rows||[];
   const localState=()=>page.evaluate(()=>window.__mpFin.S);
   assert.equal(await page.getByRole('heading',{name:'Синтетична гарантія',exact:true}).count(),index<3?1:0);
   assert.equal(await page.getByRole('heading',{name:'Синтетичний приватний контроль',exact:true}).count(),index===0?1:0);
   const control=page.locator('[data-family-archive=archive-private-control]');
   if(index===0)assert.equal(await control.locator('.note').innerText(),'Змінена нотатка 0');
   else assert.doesNotMatch(await page.locator('#app').innerText(),/Змінена нотатка 0|Приватна тестова нотатка/);
   if(index<3)assert.equal(await page.locator('[data-family-archive=archive-card] .note').innerText(),'Лише безпечна нотатка');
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
   const [icsDownload]=await Promise.all([page.waitForEvent('download'),page.evaluate(()=>window.archiveIcs())]);
   const ics=await readFile(await icsDownload.path(),'utf8');
   await page.evaluate(()=>window.archivePublic());
   const [jsonDownload]=await Promise.all([page.waitForEvent('download'),page.locator('#expOut [data-act=dl]').click()]);
   const exported=JSON.parse(await readFile(await jsonDownload.path(),'utf8')).data;
   await page.keyboard.press('Escape');
   assert.equal(exported.events.some(row=>row.id==='archive-ordinary-event'),index<3);
   assert.equal(ics.includes('Синтетична звичайна подія'),index<3);
   assert.doesNotMatch(ics,/Нагадування сімейного архіву|Синтетична гарантія|Синтетичний приватний контроль/);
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

  }
  for(const {context} of clients)await context.close();
  console.log('Stage 8.1 PostgreSQL + Chromium: A–D projections, owner scope UI, search, archive, trash, calendar and decrypted backup');
 }finally{await browser.close()}
}
