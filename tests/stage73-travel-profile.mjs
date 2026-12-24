import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

export async function verifyTravelProfiles({profiles,transport,read}){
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
 const financialIds={
  finTx:{family:['trip-expense','trip-save'],personal:['private-expense','private-save','private-shared-goal']},
  finGoals:{family:['trip-goal'],personal:['private-goal']},
  finReserves:{family:['fund-account'],personal:['private-fund']},
  finAccounts:{family:['trip-account','fund-account'],personal:['private-account','private-fund']}
 };
 const allTripIds=['trip-shared','trip-private','trip-full-private','trip-sealed','trip-arch-shared','trip-arch-private','trip-b'];
 const memoryImage=page=>page.locator('[data-trip-section=memory] img');
 const memoryNotes=page=>page.locator('[data-trip-section=memory] .note');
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
   await page.clock.setFixedTime(new Date('2027-04-10T12:00:00Z'));
   await page.goto(new URL('#trips',base).href);
   await page.evaluate(({actor,house,rows})=>window.tripFixture(actor,house,rows),{actor,house,rows});
   for(const [title,allowed] of [['SYNTHETIC_TRIP_SHARED',shared],['SYNTHETIC_TRIP_PRIVATE',personal]]){
    assert.equal(await page.getByRole('heading',{name:title,exact:true}).count(),allowed?1:0);
    await page.locator('#q').fill(title);
    assert.equal(await page.locator('#sres [data-act=stage-search-open]').count(),allowed?1:0);
   }
   await page.locator('#q').fill('');
   const search=async(title,allowed)=>{
    await page.locator('#q').fill(title);
    assert.equal(await page.locator('#sres [data-act=stage-search-open]').count(),allowed?1:0,title);
   };
   for(const title of ['SYNTHETIC_PRIVATE_FULL','SYNTHETIC_PRIVATE_TASK','SYNTHETIC_PRIVATE_EVENT','SYNTHETIC_PRIVATE_EXPENSE','SYNTHETIC_PRIVATE_GOAL','SYNTHETIC_PRIVATE_FUND'])
    await search(title,personal);
   await search('Synthetic task',shared);
   await search('Synthetic event',shared);
   await page.locator('#q').fill('');
   await page.locator('[data-act=trip-archives]').click();
   assert.equal(await page.getByRole('heading',{name:'SYNTHETIC_ARCH_SHARED',exact:true}).count(),shared?1:0);
   assert.equal(await page.getByRole('heading',{name:'SYNTHETIC_ARCH_PRIVATE',exact:true}).count(),personal?1:0);
   await page.locator('[data-act=trip-archives]').click();
   await page.goto(new URL('#tasks',base).href);
   const taskPage=page.locator('#app');
   assert.equal((await taskPage.innerText()).includes('Synthetic task'),shared);
   assert.equal((await taskPage.innerText()).includes('SYNTHETIC_PRIVATE_TASK'),personal);
   await page.goto(new URL('#calendar',base).href);
   await page.locator('[data-act=cview][data-v=agenda]').click();
   await page.locator('#calendar-agenda-date').fill('2027-04-10');
   assert.equal(await page.locator('[data-act=cedit][data-id="e:trip-event"]').count(),shared?1:0);
   assert.equal(await page.locator('[data-act=cedit][data-id="e:private-event"]').count(),personal?1:0);
   const exported=await page.evaluate(()=>window.tripPublic());
   assert.equal(exported.homeItems.some(row=>row.trip),false);
   assert.equal(exported.tasks.some(row=>row.id==='trip-task'),shared);
   assert.equal(exported.events.some(row=>row.id==='trip-event'),shared);
   assert.doesNotMatch(JSON.stringify(exported),/SYNTHETIC_PRIVATE_/);
   await page.goto(new URL('#storage',base).href);
   await page.getByText(/Кошик/).first().waitFor();
   const trash=page.locator('#app').getByText('SYNTHETIC_PRIVATE_TRASH',{exact:true});
   assert.equal(await trash.count(),personal?1:0);
   await page.goto(new URL('#trips',base).href);

   await page.evaluate(()=>window.tripBackup());
   const backup=page.locator('[data-form=daily-backup]');
   const password='synthetic-travel-password';
   await backup.locator('[name=password]').fill(password);
   const [download]=await Promise.all([page.waitForEvent('download'),backup.locator('button.pri').click()]);
   const encrypted=await readFile(await download.path(),'utf8');
   assert.doesNotMatch(encrypted,/SYNTHETIC_TRIP_/);
   const restored=await page.evaluate(({encrypted,password})=>window.tripDecode(encrypted,password),{encrypted,password});
   for(const [kind,{family,personal:privateIds}] of Object.entries(financialIds)){
    const allowed=[...(shared?family:[]),...(personal?privateIds:[])].sort();
    const ids=[...family,...privateIds];
    const snapshot=rows.filter(row=>row.kind===kind&&ids.includes(row.data?.id));
    const actual=restored.state[kind].filter(row=>ids.includes(row.id)).sort((a,b)=>a.id.localeCompare(b.id));
    assert.deepEqual(snapshot.map(row=>row.data.id).sort(),allowed,kind+' snapshot');
    assert.deepEqual(actual.map(row=>row.id),allowed,kind+' backup');
    assert.deepEqual(actual,snapshot.map(row=>row.data).sort((a,b)=>a.id.localeCompare(b.id)),kind+' values');
   }
   const controlIds=['trip-task','trip-event','full-private-task','private-event','trip-expense','private-expense','trip-goal','private-goal','fund-account','private-fund','trip-trash'];
   for(const kind of ['tasks','events','finTx','finGoals','finReserves','trashItems']){
    const expected=rows.filter(row=>row.kind===kind&&controlIds.includes(row.data?.id)).map(row=>row.data.id).sort();
    const actual=restored.state[kind].filter(row=>controlIds.includes(row.id)).map(row=>row.id).sort();
    assert.deepEqual(actual,expected,kind);
   }
   if(!shared){
    assert.ok(!rows.some(row=>allTripIds.includes(row.data?.id)));
    assert.equal(await memoryImage(page).count(),0);
   }
   const tripRows=restored.state.homeItems.filter(row=>row.trip).sort((a,b)=>a.id.localeCompare(b.id));
   for(const id of ['trip-private','trip-full-private','trip-sealed','trip-arch-private']){
    assert.equal(rows.some(row=>row.id==='homeItems:'+id),personal,id+' snapshot');
    assert.equal(tripRows.some(row=>row.id===id),personal,id+' backup');
   }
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
   if(personal){
    await page.locator('[data-act=trip-open][data-id=trip-full-private]').click();
    const source=rows.find(row=>row.id==='homeItems:trip-full-private').data.trip;
    assert.equal(await memoryImage(page).getAttribute('src'),source.items[0].photo);
    assert.equal(await memoryNotes(page).innerText(),'SYNTHETIC_PRIVATE_MEMORY');
    await page.getByText('SYNTHETIC_PRIVATE_NOTES',{exact:true}).waitFor();
    const familyPhoto=rows.find(row=>row.id==='homeItems:trip-shared').data.trip.items.find(item=>item.kind==='memory').photo;
    assert.notEqual(source.items[0].photo,familyPhoto);
    const text=await page.locator('#app').innerText();
    assert.match(text,/Фактичні витрати: 13[.]00 UAH/);
    assert.match(text,/SYNTHETIC_PRIVATE_GOAL · 27[.]00 UAH/);
    assert.match(text,/SYNTHETIC_PRIVATE_FUND · 19[.]00 EUR/);
    await page.locator('[data-act=trip-back]').click();
   }
   if(shared){
    await page.locator('[data-act=trip-open][data-id=trip-shared]').click();
    const source=rows.find(row=>row.id==='homeItems:trip-shared').data.trip;
    assert.equal(await memoryImage(page).count(),1);
    assert.equal(await memoryImage(page).getAttribute('src'),source.items.find(item=>item.kind==='memory').photo);
    assert.equal(await memoryNotes(page).innerText(),'SYNTHETIC_TRIP_MEMORY');
    await page.getByText('SYNTHETIC_SHARED_NOTES',{exact:true}).waitFor();
    const detail=await page.locator('#app').innerText();
    assert.doesNotMatch(detail,/SYNTHETIC_PRIVATE_/);
    assert.match(detail,/Фактичні витрати: 120[.]00 UAH · Ліміт бюджету: 500[.]00 UAH · Залишок: 380[.]00 UAH/);
    assert.match(detail,/Накопичено · Synthetic savings · 70[.]00 UAH/);
    assert.match(detail,/Накопичено · Synthetic fund · 35[.]00 EUR/);
    assert.equal(await page.locator('[data-act=trip-edit]').count(),personal?1:0);
   }
   if(personal||rows.some(row=>row.id==='homeItems:trip-b')){
    const id=personal?'trip-shared':'trip-b';
    if(!personal){
     await page.locator('[data-act=trip-back]').click();
     await page.locator('[data-act=trip-open][data-id=trip-b]').click();
    }
    const original=read();
    const originalTrip=original.find(row=>row.id==='homeItems:'+id);
    const note=personal?'Синтетична офлайн-правка':'Самостійна правка B';
    await context.setOffline(true);
    await page.locator('[data-act=trip-edit]').click();
    const form=page.locator('[data-form=trip-save]');
    await form.locator('[name=notes]').fill(note);
    await form.locator('button.pri').click();
    assert.equal(await page.evaluate(()=>window.tripSync()),false);
    await context.setOffline(false);
    assert.equal(await page.evaluate(()=>window.tripSync()),true);
    assert.equal(await page.evaluate(()=>window.tripSync()),true);
    const current=read();
    const own=current.find(row=>row.id===originalTrip.id);
    assert.equal(own.revision,originalTrip.revision+1);
    assert.equal(own.data.trip.notes,note);
    assert.deepEqual(current.filter(row=>row.owner_id!==actor),original.filter(row=>row.owner_id!==actor));
    await page.reload();
    const fresh=transport(actor,'mp_finance_snapshot',{}).rows;
    await page.evaluate(({actor,house,rows})=>window.tripFixture(actor,house,rows),{actor,house,rows:fresh});
    assert.equal(await page.evaluate(()=>window.tripSync()),true);
    await page.locator('[data-act=trip-open][data-id="'+id+'"]').click();
    await page.getByText(note,{exact:true}).waitFor();
    assert.deepEqual(read().find(row=>row.id===own.id),own);
   }
   await context.close();
  }
 }finally{await browser.close()}
 console.log('Chromium + PostgreSQL: A/B/C/D projections, scope-filtered sums, search, public export, encrypted backup, and independent A/B RPC edits');
}
