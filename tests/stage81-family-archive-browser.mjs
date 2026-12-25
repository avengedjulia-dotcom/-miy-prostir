import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {chromium} from 'playwright-core';

const offline=process.env.MP_ARCHIVE_OFFLINE==='1';
const base=new URL(process.env.MP_TEST_URL||'http://127.0.0.1:18978/');
assert.ok(['127.0.0.1','localhost'].includes(base.hostname));
const previous=execFileSync('git',['show','4f60e1a:index.html'],{encoding:'utf8',maxBuffer:4*1024*1024});
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',
 args:['--no-sandbox','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost']});
try{
 for(const width of offline?[390]:[1280,390,320]){
  const context=await browser.newContext({viewport:{width,height:900},serviceWorkers:offline?'allow':'block'});
  let upgrade=!offline&&width===1280;
  if(!offline)await context.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(url.origin!==base.origin)return route.abort();
   if(url.pathname==='/config.js')return route.fulfill({contentType:'application/javascript',body:'window.MP_CONFIG={};'});
   if(upgrade&&route.request().isNavigationRequest())return route.fulfill({contentType:'text/html',body:previous});
   return route.continue();
  });
  await context.addInitScript(()=>{
   const key='miy-prostir-test-v1';
   if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify({
    tasks:[{id:'archive-task',title:'Тестове джерело',due:'2028-03-20'}],
    shop:[{id:'archive-shop',name:'Тестовий чек',list:'all',qty:'3'}],
    stock:[{id:'archive-stock',name:'Тестовий запас',qty:'5'}],
    homeItems:[{id:'archive-appliance',title:'Тестова техніка',homeType:'item',appliance:{status:'Працює'}}],
    finAccounts:[{id:'archive-account',cur:'UAH',init:20000,type:'cash'}],
    finTx:[{id:'archive-expense',date:'2028-03-01',type:'expense',amount:500,cur:'UAH',accId:'archive-account'}]
   }));
  });
  const page=await context.newPage();
  await page.clock.setFixedTime(new Date('2028-03-18T12:00:00Z'));
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const state=()=>page.evaluate(()=>window.__mpFin.S);
  const act=(name,id)=>page.locator('[data-act="'+name+'"]'+(id?'[data-id="'+id+'"]':'')).first();
  const form=name=>page.locator('[data-form="'+name+'"]');
  const field=(name,key)=>form(name).locator('[name="'+key+'"]');
  const submit=name=>form(name).locator('button.pri').click();
  const password='synthetic-vault-passphrase';
  const go=route=>page.goto(new URL('#'+route,base).href);
  const openVault=async()=>{
   await go('home');
   await page.locator('[data-act=home41-tab][data-v=documents]').first().click();
   await field('document-unlock','password').fill(password);
   await submit('document-unlock');
   await act('document-new').waitFor();
  };
  const vault=()=>page.evaluate(()=>MPDocumentVault.read('guest'));
  let encrypted;
  if(upgrade){
   await openVault();
   await act('document-new').click();
   await field('document-save','title').fill('SYNTHETIC_VAULT_TITLE');
   await field('document-save','number').fill('SYNTHETIC_VAULT_NUMBER');
   await field('document-save','files').setInputFiles({name:'fixture.txt',mimeType:'text/plain',buffer:Buffer.from('SYNTHETIC_VAULT_BYTES')});
   await submit('document-save');
   await page.getByText('Версія 1',{exact:false}).waitFor();
   encrypted=await vault();
   assert.equal(Object.keys(encrypted.files).length,1);
   const oldState=await state();
   upgrade=false;
   await page.reload();
   assert.deepEqual(await state(),oldState);
   assert.deepEqual(await vault(),encrypted);
  }
  await go('all');
  if(offline){
   await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
   await context.setOffline(true);
  }
  await page.locator('#app a[href="#storage"]').first().click();
  const before=await state();
  const edit='family-archive-save';
  const rows=async()=>(await state()).homeItems.filter(item=>item.familyArchive);
  const byId=async id=>(await rows()).find(row=>row.id===id);
  const node=id=>page.locator('[data-family-archive="'+id+'"]');
  const expected=[];
  for(const [index,category] of ['warranty','receipt','manual','contact','document'].entries()){
   await act('family-archive-new').click();
   const original='Тестова картка '+index;
   await field(edit,'title').fill(original);
   await field(edit,'category').selectOption(category);
   if(index===0)await field(edit,'date').fill('2028-02-29');
   await submit(edit);
   const initial=(await rows()).find(row=>row.title===original);
   assert.deepEqual(initial.familyArchive,{category,date:index===0?'2028-02-29':'',expires:'',reminder:'',note:''});
   assert.equal(initial.private,true);
   assert.equal((await state()).events.length,before.events.length);
   await act('family-archive-edit',initial.id).click();
   const title=original+' оновлена',note='Безпечна тестова нотатка '+index;
   await field(edit,'title').fill(title);
   await field(edit,'note').fill(note);
   await field(edit,'expires').fill('2028-03-20');
   await submit(edit);
   const next={...initial,title,familyArchive:{...initial.familyArchive,expires:'2028-03-20',note}};
   assert.deepEqual(await byId(next.id),next);
   await act('family-archive-trash',next.id).click();
   await page.locator('#askYes').click();
   assert.equal(await byId(next.id),undefined);
   const trash=(await state()).trashItems.find(entry=>entry.item.id===next.id);
   assert.deepEqual(trash.item,next);
   await act('restoreStored',trash.id).click();
   assert.deepEqual(await byId(next.id),next);
   expected.push(next);
  }
  const target=expected[0],id=target.id,eventId='family-archive:'+id;
  const events=async()=>(await state()).events.filter(event=>event.id===eventId);
  const link={kind:'tasks',id:'archive-task'};
  await act('family-archive-edit',id).click();
  await field(edit,'link').selectOption(JSON.stringify(link));
  await field(edit,'reminder').fill('2028-03-19');
  await submit(edit);
  Object.assign(target.familyArchive,{link,reminder:'2028-03-19'});
  assert.match(await node(id).innerText(),/Джерело: Тестове джерело/);
  await act('family-archive-source',id).click();
  assert.equal(await field('task-edit','title').inputValue(),'Тестове джерело');
  await page.keyboard.press('Escape');
  await go('tasks');
  await act('tdel','archive-task').click();
  await go('storage');
  assert.match(await node(id).innerText(),/Джерело: Недоступне/);
  assert.equal(await node(id).locator('[data-act=family-archive-source]').count(),0);
  const taskTrash=(await state()).trashItems.find(row=>row.item.id==='archive-task');
  await act('restoreStored',taskTrash.id).click();
  assert.match(await node(id).innerText(),/Джерело: Тестове джерело/);
  if(width<=760)await act('msearch').click();
  await page.locator('#q').fill(target.title);
  assert.ok((await page.locator('#sres').innerText()).includes(target.familyArchive.note));
  await page.locator('#q').fill('');
  for(const date of ['2028-03-19','2028-03-20','2028-03-20','']){
   await act('family-archive-edit',id).click();
   await field(edit,'reminder').fill(date);
   await submit(edit);
   target.familyArchive.reminder=date;
   assert.deepEqual(await events(),date?[{id:eventId,title:'Нагадування сімейного архіву',type:'meet',date,
    allDay:true,private:true,familyArchiveId:id}]:[]);
  }
  await act('family-archive-edit',id).click();
  await field(edit,'link').selectOption('');
  await field(edit,'reminder').fill('2028-03-20');
  await submit(edit);
  target.familyArchive.reminder='2028-03-20';
  delete target.familyArchive.link;
  const beforeArchive=await events();
  await act('family-archive-state',id).click();
  assert.deepEqual(await byId(id),{...target,archived:true});
  assert.deepEqual(await events(),[]);
  await act('family-archive-toggle').click();
  await act('family-archive-state',id).click();
  target.archived=false;
  assert.deepEqual(await byId(id),target);
  assert.deepEqual(await events(),beforeArchive);
  await act('family-archive-toggle').click();
  await page.reload();
  if(offline)assert.equal(await page.evaluate(()=>navigator.onLine),false);
  for(const record of expected){
   assert.deepEqual(await byId(record.id),record);
   assert.equal(await node(record.id).locator('h3').innerText(),record.title);
   assert.equal(await node(record.id).locator('.note').innerText(),record.familyArchive.note);
  }
  assert.deepEqual(await events(),beforeArchive);
  const after=await state();
  for(const key of ['stock','shop','tasks','finAccounts','finTx'])assert.deepEqual(after[key],before[key],key);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if(encrypted){
   assert.deepEqual(await vault(),encrypted);
   assert.doesNotMatch(JSON.stringify(await state()),/SYNTHETIC_VAULT_/);
   await page.locator('#q').fill('SYNTHETIC_VAULT_TITLE');
   assert.equal(await page.locator('#sres .sr').count(),0);
   await page.locator('#q').fill('');
   await openVault();
   assert.equal(await page.getByRole('heading',{name:'SYNTHETIC_VAULT_TITLE'}).count(),1);
  }
  assert.deepEqual(errors,[]);
  console.log('Stage 8.1 Chromium '+width+' px '+(offline?'offline ZIP':'online')+': five categories, reminders, links, archives, exact reload, finance and inventory');
  await context.close();
 }
}finally{await browser.close()}
