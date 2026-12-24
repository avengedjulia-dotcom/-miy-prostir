import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

export async function verifySelfcareProfiles({house,profiles,transport,read,assertAnonymousDenied}){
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
 async function openProfile(actor){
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
   return {context,page,current,hydrate};
 }
 try{
  const sessions=[];
  for(const {actor,index} of profiles){
   const {context,page,current,hydrate}=await openProfile(actor);
   sessions.push({context,page,current});
   const assertCard=async(id,title,notes,allowed)=>{
    const card=page.locator('[data-care-row="'+id+'"]');
    assert.equal(await card.count(),allowed?1:0,id);
    if(allowed){
     assert.equal(await card.locator('h3').innerText(),title);
     assert.equal(await card.locator('.note').first().innerText(),'Нотатки: '+notes);
    }else for(const marker of [title,notes])assert.ok(!(await page.locator('#app').innerText()).includes(marker),marker);
   };
   const search=async(title,allowed,notes)=>{
    await page.locator('#q').fill(title);
    const result=page.locator('#sres [data-act=stage-search-open]');
    assert.equal(await result.count(),allowed?1:0,title);
    if(allowed){
     assert.equal(await result.locator('.st').innerText(),title);
     assert.ok((await result.innerText()).includes(notes),notes);
    }else assert.ok(!(await page.locator('#sres').innerText()).includes(notes),notes);
   };
   for(const [id,title,notes,allowed] of [
    ['care-family','SYNTHETIC_CARE_FAMILY','SYNTHETIC_SHARED_NOTES',index<3],
    ['care-private','SYNTHETIC_CARE_A_UPDATED','SYNTHETIC_PRIVATE_NOTES',index===0],
    ['care-b','SYNTHETIC_CARE_B_UPDATED','SYNTHETIC_B_NOTES',index===1]
   ]){
    await assertCard(id,title,notes,allowed);
    await search(title,allowed,notes);
   }
   await page.locator('#q').fill('');
   await page.locator('[data-act=care-archive-view]').click();
   await assertCard('care-archive-family','SYNTHETIC_ARCH_SHARED','SYNTHETIC_ARCH_SHARED_NOTES',index<3);
   await assertCard('care-archive-private','SYNTHETIC_ARCH_PRIVATE','SYNTHETIC_ARCH_PRIVATE_NOTES',index===0);
   await page.locator('[data-act=care-archive-view]').click();
   await go(page,'#storage');
   for(const [label,allowed] of [['SYNTHETIC_CARE_TRASH_FAMILY',index===0],['SYNTHETIC_CARE_TRASH_PRIVATE',index===0]])
    assert.equal(await page.locator('#app').getByText(label,{exact:true}).count(),allowed?1:0);
   const trashRows=await page.evaluate(()=>window.__mpFin.S.trashItems);
   const projectedTrash=current().filter(row=>row.id.startsWith('trashItems:care-trash-')).map(row=>row.data);
   assert.deepEqual(trashRows.filter(row=>row.id.startsWith('care-trash-')),projectedTrash);
   for(const row of projectedTrash)
    assert.equal(row.item.care.notes,row.id==='care-trash-family'?'SYNTHETIC_TRASH_FAMILY_NOTES':'SYNTHETIC_TRASH_PRIVATE_NOTES');
   await go(page,'#shop');
   for(const [id,label,allowed] of [['care-shop-shared','SYNTHETIC_SHOP_SHARED',index<3],['care-shop','SYNTHETIC_CARE_SHOP',index===0]]){
    const purchase=page.locator('[data-act=sbuy][data-id="'+id+'"]');
    if(allowed)await purchase.waitFor({state:'visible'});
    assert.equal(await purchase.count(),allowed?1:0,id);
    assert.equal((await page.locator('#app').innerText()).includes(label),allowed,label);
   }
   const exported=await page.evaluate(()=>window.carePublic());
   assert.equal(exported.homeItems.some(row=>row.care||row.id.startsWith('care-')),false);
   assert.equal(exported.shop.some(row=>row.id==='care-shop'),false);
   assert.deepEqual(exported.shop.filter(row=>row.id.startsWith('care-shop')),
    current().filter(row=>row.id==='shop:care-shop-shared').map(row=>row.data));
   for(const key of ['archiveItems','trashItems'])assert.ok(!(exported[key]||[]).some(row=>row.item?.care));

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
   const allowedPurchases=['care-shop-shared',...(index===0?['care-shop']:[])].filter(()=>index<3).sort();
   const backupPurchases=sortable(decoded.state.shop.filter(row=>row.id.startsWith('care-shop')));
   assert.deepEqual(backupPurchases.map(row=>row.id),allowedPurchases);
   assert.deepEqual(backupPurchases,sortable(current().filter(row=>row.id.startsWith('shop:care-shop')).map(row=>row.data)));
   await page.keyboard.press('Escape');
   console.log('P18 profile '+ 'ABCD'[index]+': views, public export and decoded backup');
   if(process.env.MP_SELFCARE_FOLLOWUP!=='1'&&index<2){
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
  }
  const owner=sessions[0].page;
  const scopeId='care-scope';
  const original=db(scopeId);
  const getLocal=(page,id)=>page.evaluate(id=>window.__mpFin.S.homeItems.find(row=>row.id===id),id);
  const edit=async id=>{
   await owner.locator('[data-care-row="'+id+'"] [data-act=care-edit]').first().click();
   return owner.locator('[data-form=care-save]');
  };
  const changeScope=async (id,scope)=>{
   const form=await edit(id);
   await form.locator('[name=scope]').selectOption(scope);
   await form.locator('button.pri').click();
   return form;
  };
  for(const [step,scope] of ['family','personal'].entries()){
   const form=await changeScope(scopeId,scope);
   await form.waitFor({state:'hidden'});
   const privateRow=scope==='personal';
   const stored=db(scopeId);
   assert.equal(stored.id,original.id);
   assert.equal(stored.owner_id,original.owner_id);
   assert.equal(stored.private,privateRow);
   assert.equal(stored.revision,original.revision+step+1);
   assert.deepEqual(stored.data,{...original.data,private:privateRow});
   for(const [index,{page,current}] of sessions.entries()){
    assert.equal(await page.evaluate(()=>window.careSync()),index<3);
    const allowed=index===0||(index<3&&!privateRow);
    assert.deepEqual(current().find(row=>row.id===key(scopeId))?.data,allowed?stored.data:undefined);
    assert.deepEqual(await getLocal(page,scopeId),allowed?stored.data:undefined);
    assert.equal(await page.locator('[data-care-row="'+scopeId+'"]').count(),allowed?1:0);
   }
   assertAnonymousDenied();
   console.log('P17 scope '+scope+': revision '+stored.revision+' and fresh profile sync');
  }
  const baseline=read();
  for(const [id,scope,product] of [['care-family','personal'],['care-routine','family','care-private']]){
   const before=await getLocal(owner,id);
   const form=await edit(id);
   await form.locator('[name=scope]').selectOption(scope);
   if(product)await form.locator('[name=product]').selectOption(product);
   await form.locator('button.pri').click();
   await owner.getByText(/Зміни не збережено/).last().waitFor({state:'visible'});
   assert.deepEqual(await getLocal(owner,id),before);
   assert.deepEqual(read(),baseline);
   await owner.keyboard.press('Escape');
  }
  await sessions[0].context.setOffline(true);
  const offlineBefore=await getLocal(owner,scopeId);
  await changeScope(scopeId,'family');
  await owner.getByText('Для зміни видимості підключіться до мережі.',{exact:true}).waitFor({state:'visible'});
  assert.deepEqual(await getLocal(owner,scopeId),offlineBefore);
  assert.deepEqual(read(),baseline);
  await owner.keyboard.press('Escape');
  await sessions[0].context.setOffline(false);
  assert.equal(await owner.evaluate(()=>window.careSync()),true);
  assert.deepEqual(await getLocal(owner,scopeId),offlineBefore);
  assert.deepEqual(read(),baseline);
  for(const {context} of sessions)await context.close();
  console.log('Chromium test HTTP bridge and local PostgreSQL: A–D derived views, exact decoded purchases, visibility revisions, incompatible links and offline refusal');
 }finally{await browser.close()}
}
