import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

export async function verifyMemoryProfiles({house,actors,snapshot,sync,read}){
 const base=new URL(process.env.MP_TEST_URL||'http://127.0.0.1:18978/');
 assert.ok(['127.0.0.1','localhost'].includes(base.hostname));
 const html=(await readFile('index.html','utf8')).replace('offl();route();Cloud.init();',`
 window.memoryFixture=(actor,house,rows)=>{
  Cloud.user={id:actor};Cloud.hh={id:house};Cloud.snap={};S={...blank(),people:[],wishLists:[]};
  Cloud.merge(rows);CFG.financeLedger=true;Cloud.profile=Cloud.profileKey(actor,house);
  Cloud.sb={rpc:(name,args)=>window.memoryTransport(name,args)};render();
 };
 window.memorySync=()=>Cloud.sync();
 window.memoryPublic=()=>{ACT.settings();ACT.export();};
 window.memoryIcs=()=>ACT.ics();
 window.memoryBackup=()=>ACT['daily-backup']();
 window.memoryDecode=Daily.decodeBackup;
 offl();route();`);
 const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
 const key=id=>'homeItems:'+id;
 const record=id=>read().find(row=>row.id===key(id));
 const local=(page,id)=>page.evaluate(id=>window.__mpFin.S.homeItems.find(row=>row.id===id),id);
 const open=async actor=>{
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
  await page.exposeFunction('memoryTransport',(name,args)=>({data:name==='mp_finance_snapshot'?snapshot(actor):sync(actor,...args.p_changes)}));
  const hydrate=()=>page.evaluate(({actor,house,rows})=>window.memoryFixture(actor,house,rows),{actor,house,rows:snapshot(actor)?.rows||[]});
  await page.goto(new URL('#memories',base).href);
  await hydrate();
  return {context,page,hydrate};
 };
 const edit=async(page,id)=>{
  await page.locator('[data-act=memory-open][data-id="'+id+'"]').click();
  await page.locator('[data-act=memory-edit][data-id="'+id+'"]').click();
  return page.locator('[data-form=memory-save]');
 };
 const save=form=>form.locator('button.pri').click();
 const back=page=>page.locator('[data-act=memory-back]').click();
 const download=async(page,action)=>{
  const [file]=await Promise.all([page.waitForEvent('download'),action()]);
  return readFile(await file.path(),'utf8');
 };
 try{
  const clients=[];
  for(const actor of actors)clients.push(await open(actor));
  const {page:owner,context}=clients[0];
  const sharedId='memory-shared';
  const followup=process.env.MP_MEMORIES_FOLLOWUP==='1';
  if(!followup){
   const original=record(sharedId);
   for(const [index,scope] of ['personal','family'].entries()){
    const form=await edit(owner,sharedId);
    await form.locator('[name=scope]').selectOption(scope);
    await save(form);await form.waitFor({state:'hidden'});
    const updated=record(sharedId),privateRow=scope==='personal';
    assert.equal(updated.revision,original.revision+index+1);
    assert.deepEqual(updated.data,{...original.data,private:privateRow});
    await back(owner);
    for(const [index,{page}] of clients.entries()){
     assert.equal(await page.evaluate(()=>window.memorySync()),index<3);
     assert.deepEqual(await local(page,sharedId),index===0||(!privateRow&&index<3)?updated.data:undefined);
    }
   }
   const baseline=read();
   const refuse=async(id,scope,message)=>{
    const before=await local(owner,id);
    const form=await edit(owner,id);
    await form.locator('[name=scope]').selectOption(scope);
    await save(form);
    await owner.locator('#toast').getByText(message,{exact:false}).waitFor();
    assert.deepEqual(await local(owner,id),before);
    assert.deepEqual(read(),baseline);
    await owner.keyboard.press('Escape');await back(owner);
   };
   await refuse('memory-a','family','Зміни не збережено');
   await context.setOffline(true);
   await refuse(sharedId,'personal','Для зміни видимості підключіться до мережі.');
   await context.setOffline(false);
   for(const [index,id] of ['memory-a','memory-b'].entries()){
    const {page,hydrate}=clients[index],before=record(id),otherId=index===0?'memory-b':'memory-a',other=record(otherId);
    const form=await edit(page,id),text='Правка власника '+index;
    await form.locator('[name=text]').fill(text);
    await save(form);await form.waitFor({state:'hidden'});
    assert.equal(await page.evaluate(()=>window.memorySync()),true);
    const changed=record(id);
    assert.equal(changed.revision,before.revision+1);
    assert.deepEqual(changed.data,{...before.data,memory:{...before.data.memory,text}});
    assert.deepEqual(record(otherId),other);
    await page.reload();await hydrate();
    assert.equal(await page.evaluate(()=>window.memorySync()),true);
    assert.deepEqual(await local(page,id),changed.data);
    assert.deepEqual(record(otherId),other);
   }
  }
  const unavailableSources=[['memory-dangling','event','Джерело, яке видалили']];
  if(followup)unavailableSources.push(['memory-dangling-trip','trip','Видалена синтетична подорож']);
  for(const [id,source,title] of unavailableSources){
   await owner.locator('[data-act=memory-open][data-id="'+id+'"]').click();
   const unavailable=owner.locator('[data-memory="'+id+'"]');
   assert.match(await unavailable.innerText(),/Джерело недоступне/);
   assert.ok(!(await unavailable.innerText()).includes(title));
   assert.equal(await unavailable.locator('[data-act=memory-source]').count(),0);
   await owner.locator('[data-act=memory-edit][data-id="'+id+'"]').click();
   const unlink=owner.locator('[data-form=memory-save]');
   const stored=record(id);
   assert.equal(await unlink.locator('[name='+source+'] option:checked').textContent(),'Поточне джерело недоступне');
   await unlink.locator('[name='+source+']').selectOption('');
   await save(unlink);await unlink.waitFor({state:'hidden'});
   assert.equal(await owner.evaluate(()=>window.memorySync()),true);
   assert.deepEqual(record(id).data,{...stored.data,memory:{...stored.data.memory,[source]:''}});
   assert.equal(record(id).revision,stored.revision+1);
   await back(owner);
  }
  if(followup){
   const hiddenId='memory-private-trip',hiddenTitle='Закрита подорож профілю B';
   await owner.locator('#q').fill(hiddenTitle);
   assert.equal(await owner.locator('#sres .sr').count(),0);
   await owner.locator('#q').fill('');
   await owner.locator('[data-act=memory-open][data-id=memory-a]').click();
   const card=owner.locator('[data-memory=memory-a]');
   assert.ok(!(await card.innerText()).includes(hiddenTitle));
   await owner.locator('[data-act=memory-edit][data-id=memory-a]').click();
   assert.equal(await owner.locator('[data-form=memory-save] [name=trip] option[value="'+hiddenId+'"]').count(),0);
   assert.ok(!(await owner.locator('[data-form=memory-save]').innerText()).includes(hiddenTitle));
   await owner.keyboard.press('Escape');
   await back(owner);
  }
  const privatePhoto=record('memory-a').data.memory.photo;
  for(const [index,{page}] of clients.entries()){
   const expected=snapshot(actors[index])?.rows||[];
   for(const [id,title,allowed] of [[sharedId,'Синтетичний сімейний спогад',index<3],
    ['memory-a','Синтетичний приватний A',index===0],['memory-b','Синтетичний приватний B',index===1]]){
    const card=page.locator('[data-memory="'+id+'"]');
    assert.equal(await card.count(),allowed?1:0);
    await page.locator('#q').fill(title);
    assert.equal(await page.locator('#sres .sr').count(),allowed?1:0);
    await page.locator('#q').fill('');
    if(followup){
     const exact=record(id).data.memory.text;
     await page.locator('#q').fill(exact);
     const results=page.locator('#sres .sr');
     assert.equal(await results.count(),allowed?1:0);
     if(allowed)assert.ok((await results.textContent()).includes(exact));
     else assert.ok(!(await page.locator('#sres').innerText()).includes(exact));
     await page.locator('#q').fill('');
    }
    if(allowed){
     await page.locator('[data-act=memory-open][data-id="'+id+'"]').click();
     const memory=expected.find(row=>row.id===key(id)).data.memory;
     assert.equal(await card.locator('.note').innerText(),memory.text);
     assert.equal(await card.locator('img').count(),memory.photo?1:0);
     if(memory.photo)assert.equal(await card.locator('img').getAttribute('src'),memory.photo);
     await back(page);
    }
   }
   await page.locator('[data-act=memory-toggle]').click();
   assert.equal(await page.locator('[data-memory=memory-archived]').count(),index<3?1:0);
   if(followup&&index<3){
    await page.locator('[data-act=memory-open][data-id=memory-archived]').click();
    const row=record('memory-archived').data,archived=page.locator('[data-memory="'+row.id+'"]');
    assert.equal(await archived.locator('h3').textContent(),row.title);
    assert.equal(await archived.locator('.note').innerText(),row.memory.text);
    assert.equal(await archived.locator('img').getAttribute('src'),row.memory.photo);
    assert.deepEqual(await local(page,row.id),row);
    await back(page);
   }

   await page.goto(new URL('#storage',base).href);
   assert.equal(await page.getByText('Синтетичний приватний A',{exact:true}).count(),index===0?1:0);
   if(followup){
    const projected=expected.find(row=>row.id==='trashItems:memory-trash')?.data;
    const trash=await page.evaluate(()=>window.__mpFin.S.trashItems.find(row=>row.id==='memory-trash'));
    assert.deepEqual(trash,projected);
    assert.equal(await page.locator('[data-act=restoreStored][data-id=memory-trash]').count(),index===0?1:0);
    if(index===0){
     assert.equal(trash.item.id,'memory-trash-entry');
     assert.equal(trash.item.memory.text,'Приватний текст A');
     assert.equal(trash.item.memory.photo,privatePhoto);
    }else{
     const storage=await page.locator('#app').innerHTML();
     for(const marker of ['memory-trash-entry','Приватний текст A',privatePhoto])assert.ok(!storage.includes(marker),marker);
    }
   }
   await page.evaluate(()=>window.memoryPublic());
   const publicJson=JSON.parse(await download(page,()=>page.locator('#expOut [data-act=dl]').click())).data;
   await page.keyboard.press('Escape');
   const ics=await download(page,()=>page.evaluate(()=>window.memoryIcs()));
   assert.equal(publicJson.events.some(row=>row.id==='memory-event'),index<3);
   assert.equal(ics.includes('Синтетична звичайна подія'),index<3);
   assert.equal(publicJson.homeItems.some(row=>row.memory),false);
   assert.doesNotMatch(JSON.stringify(publicJson)+ics,/Синтетичний приватний|Сімейний текст|Правка власника/);
   if(followup){
    const marker=privatePhoto.split(',')[1];
    const forbidden=['memory-a','memory-b','memory-trash-entry','memory-secret-event','memory-private-trip',
     'Приватний текст A','Приватний текст B','Закрита подорож профілю B',marker];
    for(const value of forbidden)for(const exported of [JSON.stringify(publicJson),ics])
     assert.ok(!exported.includes(value),value);
   }
   await page.evaluate(()=>window.memoryBackup());
   const password='synthetic-memories-backup';
   const form=page.locator('[data-form=daily-backup]');
   await form.locator('[name=password]').fill(password);
   const encrypted=await download(page,()=>save(form));
   const restored=await page.evaluate(({encrypted,password})=>window.memoryDecode(encrypted,password),{encrypted,password});
   assert.equal(JSON.stringify(restored.state).includes(privatePhoto),index===0);
   for(const [kind,match] of [['homeItems',row=>!!row.memory],['trashItems',row=>!!row.item?.memory]]){
    const sorted=rows=>rows.sort((a,b)=>a.id.localeCompare(b.id));
    assert.deepEqual(sorted(restored.state[kind].filter(match)),sorted(expected.filter(row=>row.kind===kind&&!row.deleted&&match(row.data)).map(row=>row.data)));
   }
  }
  for(const {context} of clients)await context.close();
  console.log('Stage 8.2 Chromium + PostgreSQL: fresh scope sync, own revisions, photo/text projection, actual exports and decrypted backups');
 }finally{await browser.close()}
}
