import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

export async function verifyMediaProfiles({profiles,transport,readRows,record,memberRecord,entries}){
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
  const rounds=[profiles[0],profiles[1],{...profiles[0],readOnly:true},profiles[2]];
  for(const {actor,house,review,canSeeShared,canSeePrivate,readOnly} of rounds){
   const context=await browser.newContext({serviceWorkers:'block',acceptDownloads:true});
   await context.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin!==base.origin)return route.abort();
    if(route.request().isNavigationRequest())return route.fulfill({contentType:'text/html',body:html});
    if(url.pathname==='/config.js')return route.fulfill({contentType:'application/javascript',body:'window.MP_CONFIG={};'});
    return route.continue();
   });
   const page=await context.newPage();
   await page.exposeFunction('mediaTransport',(name,args)=>transport(actor,name,args));
   await page.goto(new URL('#media',base).href);
   const load=()=>page.evaluate(({actor,house,rows})=>window.mediaFixture(actor,house,rows),{actor,house,rows:readRows(actor)});
   const button=(name,id)=>page.locator('[data-act='+name+']'+(id?'[data-id="'+id+'"]':'')).first();
   const form=name=>page.locator('[data-form='+name+']');
   const submit=target=>target.locator('button.pri').click();
   const sync=()=>page.evaluate(()=>window.mediaSync());
   const assertScope=(id,expected)=>{
    for(const profile of profiles){
     const allowed=profile.canSeePrivate||profile.canSeeShared&&!expected;
     assert.equal(readRows(profile.actor).some(row=>row.id==='homeItems:'+id&&!row.deleted),allowed);
    }
   };
   await load();
   if(canSeePrivate&&!readOnly){
    const setScope=async(kind,id,scope)=>{
     if(kind==='card'){
      await button('media-open',id).click();
      await button('media-edit',id).click();
     }else{
      const filters=form('media-filter');
      await filters.locator('[name=list]').selectOption(id);
      await submit(filters);
      await button('media-list-edit',id).click();
     }
     const editor=form(kind==='card'?'media-save':'media-list-new');
     await editor.locator('[name=scope]').selectOption(scope);
     await submit(editor);
     await editor.waitFor({state:'hidden'});
     if(kind==='card')await button('media-back').click();
    };
    for(const [kind,id] of [['card','private-title'],['list','scope-list']]){
     const before=record(id),linked=entries(),ownProgress=record('media-personal:'+actor+':private-title');
     await setScope(kind,id,'family');
     assertScope(id,false);
     await setScope(kind,id,'personal');
     assertScope(id,true);
     const after=record(id);
     assert.deepEqual(after.data,{...before.data,private:true});
     assert.equal(after.owner_id,before.owner_id);
     assert.equal(after.revision,before.revision+2);
     assert.deepEqual(entries(),linked);
     assert.deepEqual(record('media-personal:'+actor+':private-title'),ownProgress);
    }
    await button('media-reset').click();
   }
   if(canSeeShared&&!readOnly){
    const other=profiles.find(profile=>profile.canSeeShared&&profile.actor!==actor).actor;
    const before=memberRecord(actor),otherBefore=memberRecord(other);
    const progress=form('media-progress');
    const assertProgress=async(pageNumber,score,body)=>{
     await button('media-progress').click();
     assert.equal(await progress.locator('[name=page]').inputValue(),String(pageNumber));
     assert.equal(await progress.locator('[name=rating]').inputValue(),String(score));
     assert.equal(await progress.locator('[name=review]').inputValue(),body);
    };
    await button('media-open','public-title').click();
    const [pageNumber,score]=canSeePrivate?[30,4]:[40,3];
    const updated=canSeePrivate?'MEDIA_A_UPDATED':'MEDIA_B_UPDATED';
    await assertProgress(before.data.mediaPersonal.page,before.data.mediaPersonal.rating,review);
    await progress.locator('[name=page]').fill(String(pageNumber));
    await progress.locator('[name=rating]').selectOption(String(score));
    await progress.locator('[name=review]').fill(updated);
    await submit(progress);
    assert.equal(await sync(),true);
    const current=memberRecord(actor);
    assert.equal(current.id,before.id);
    assert.equal(current.revision,before.revision+1);
    assert.deepEqual(current.data.mediaPersonal,{...before.data.mediaPersonal,page:pageNumber,rating:score,review:updated,
     completed:null});
    assert.deepEqual(memberRecord(other),otherBefore);
    await page.reload();
    await load();
    await button('media-open','public-title').click();
    await assertProgress(pageNumber,score,updated);
    await page.keyboard.press('Escape');
    assert.equal(await page.getByText(canSeePrivate?'MEDIA_A_QUOTE':'MEDIA_B_QUOTE',{exact:true}).count(),1);
    assert.equal(await page.getByText(canSeePrivate?'MEDIA_B_QUOTE':'MEDIA_A_QUOTE',{exact:true}).count(),0);
    if(!canSeePrivate){
     for(let i=0;i<2;i++){
      await button('media-list-add').click();
      await form('media-list-add').locator('[name=list]').selectOption('list');
      await submit(form('media-list-add'));
      assert.equal(await sync(),true);
     }
     const sharedEntries=entries().filter(row=>row.data.mediaEntry.list==='list');
     const [entry]=sharedEntries;
     assert.equal(sharedEntries.length,1);
     for(const profile of profiles.filter(profile=>profile.canSeeShared)){
      const visible=readRows(profile.actor).map(row=>row.id);
      assert.ok([entry.id,'homeItems:list','homeItems:public-title'].every(id=>visible.includes(id)));
     }
     assert.ok(!readRows(profiles.find(profile=>!profile.canSeeShared).actor).some(row=>row.id===entry.id));
    }
    await button('media-back').click();
    if(!canSeePrivate){
     await button('media-open','private-b').click();
     assert.equal(await button('media-list-add').count(),0);
     await button('media-back').click();
    }
   }
   if(readOnly){
    await button('media-open','public-title').click();
    await button('media-edit','public-title').click();
    const editor=form('media-save');
    await editor.locator('[name=scope]').selectOption('personal');
    await submit(editor);
    await page.getByText('Не можна змінити видимість: наявні зв’язки мають несумісний доступ.').waitFor();
    await page.keyboard.press('Escape');
    await button('media-back').click();
   }
   assert.equal(await page.getByText('MEDIA_SHARED_MARKER',{exact:true}).count(),canSeeShared?1:0);
   assert.equal(await page.getByText('MEDIA_PRIVATE_MARKER',{exact:true}).count(),canSeePrivate?1:0);
   await page.locator('#q').fill('MEDIA_PRIVATE_MARKER');
   assert.equal(await page.locator('#sres [data-act=stage-search-open]').count(),canSeePrivate?1:0);
   await page.locator('#q').fill('MEDIA_SHARED_MARKER');
   assert.equal(await page.locator('#sres [data-act=stage-search-open]').count(),canSeeShared?1:0);
   for(const marker of ['MEDIA_A_UPDATED','MEDIA_B_UPDATED','MEDIA_A_QUOTE','MEDIA_B_QUOTE']){
    await page.locator('#q').fill(marker);
    assert.equal(await page.locator('#sres [data-act=stage-search-open]').count(),0);
   }
   await page.locator('#q').fill('');
   const exported=await page.evaluate(()=>window.mediaPublic());
   const isMedia=row=>['media','mediaPersonal','mediaList','mediaEntry'].some(key=>Object.hasOwn(row,key));
   assert.equal(exported.homeItems.some(isMedia),false);
   assert.equal(exported.tasks.some(row=>row.id==='ordinary'),canSeeShared);
   assert.doesNotMatch(JSON.stringify(exported),/MEDIA_/);
   await page.evaluate(()=>window.mediaBackup());
   const backup=page.locator('[data-form=daily-backup]');
   const password='synthetic-media-password';
   await backup.locator('[name=password]').fill(password);
   const [download]=await Promise.all([page.waitForEvent('download'),backup.locator('button.pri').click()]);
   const encrypted=await readFile(await download.path(),'utf8');
   assert.doesNotMatch(encrypted,/MEDIA_/);
   const restored=await page.evaluate(({encrypted,password})=>window.mediaDecode(encrypted,password),{encrypted,password});
   const expected=readRows(actor).filter(row=>!row.deleted&&isMedia(row.data)).map(row=>({...row.data,private:row.private}));
   const actual=restored.state.homeItems.filter(isMedia);
   const ordered=rows=>rows.sort((left,right)=>left.id.localeCompare(right.id));
   assert.deepEqual(ordered(actual),ordered(expected));
   await context.close();
  }
 }finally{await browser.close()}
 console.log('Chromium: scope transitions, independent RPC progress and quotes, one shared link, filtered search and backup');
}
