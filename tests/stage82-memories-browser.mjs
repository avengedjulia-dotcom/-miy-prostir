import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {chromium} from 'playwright-core';

const offline=process.env.MP_MEMORIES_OFFLINE==='1';
const base=new URL(process.env.MP_TEST_URL||'http://127.0.0.1:18978/');
assert.ok(['127.0.0.1','localhost'].includes(base.hostname));
const previous=execFileSync('git',['show','657eb04:index.html'],{encoding:'utf8',maxBuffer:4*1024*1024});
const photos=[
 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC'
];
const data=value=>'data:image/png;base64,'+value;
const fixture={
 tasks:[{id:'old-task',title:'Тестова справа',due:'2028-03-20'}],
 events:[{id:'old-event',title:'Початкова подія',date:'2028-03-20',type:'meet',allDay:true}],
 shop:[{id:'old-shop',name:'Тестова покупка',qty:'2',list:'all'}],
 stock:[{id:'old-stock',name:'Тестовий запас',qty:'5'}],
 finAccounts:[{id:'old-account',cur:'UAH',init:20000,type:'cash'}],
 finTx:[{id:'old-expense',date:'2028-03-01',type:'expense',amount:500,cur:'UAH',accId:'old-account'}],
 homeItems:[
  {id:'old-archive',title:'Початковий архів',private:true,familyArchive:{category:'manual',link:{kind:'tasks',id:'old-task'}}},
  {id:'old-trip',title:'Початкова подорож',private:false,trip:{destination:'Київ',from:'2028-03-18',to:'2028-03-22',
   notes:'Початкова примітка',refs:[],items:[{id:'old-trip-memory',kind:'memory',title:'Спогад у подорожі',date:'2028-03-20',photo:data(photos[0])}]}},
  {id:'old-care',title:'Догляд',private:true,care:{kind:'need',qty:2,purchase:'old-shop'}}
 ]
};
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
  await context.addInitScript(state=>{
   const key='miy-prostir-test-v1';
   if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify(state));
  },fixture);
  const page=await context.newPage(),errors=[];
  await page.clock.setFixedTime(new Date('2028-03-18T12:00:00Z'));
  page.on('pageerror',error=>errors.push(error.message));
  const state=()=>page.evaluate(()=>window.__mpFin.S);
  const balances=()=>page.evaluate(()=>window.__mpFin.S.finAccounts.map(account=>window.__mpFin.accBal(account)));
  const go=route=>page.goto(new URL('#'+route,base).href);
  const act=(action,id)=>page.locator('[data-act="'+action+'"]'+(id?'[data-id="'+id+'"]':'')).first();
  const form=name=>page.locator('[data-form="'+name+'"]');
  const field=(name,key)=>form(name).locator('[name="'+key+'"]');
  const submit=name=>form(name).locator('button.pri').click();
  if(upgrade){
   await go('all');
   const old=await state();
   upgrade=false;
   await page.reload();
   assert.deepEqual(await state(),old);
  }else await go('all');
  if(offline){
   await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
   await context.setOffline(true);
  }
  await page.locator('#app a[href="#memories"]').first().click();
  const before=await state(),beforeBalances=await balances();
  const memoryRows=async()=>(await state()).homeItems.filter(row=>row.memory);
  const byId=async id=>(await memoryRows()).find(row=>row.id===id);
  const card=id=>page.locator('[data-memory="'+id+'"]');
  const edit='memory-save';
  const controls=[];
  for(const [index,category] of ['date','event','achievement','tradition','anniversary','travel'].entries()){
   await act('memory-new').click();
   const original='Початковий спогад '+index,date='2028-03-'+String(18+index);
   await field(edit,'title').fill(original);
   await field(edit,'category').selectOption(category);
   await field(edit,'date').fill(date);
   await submit(edit);
   const first=(await memoryRows()).find(row=>row.title===original);
   assert.ok(first?.id);
   assert.deepEqual(first,{id:first.id,title:original,private:true,memory:{category,date,text:'',event:'',trip:'',photo:''}});
   const title='Оновлений спогад '+index,text='Точний текст '+index;
   await act('memory-edit',first.id).click();
   await field(edit,'title').fill(title);
   await field(edit,'text').fill(text);
   await submit(edit);
   const current={...first,title,memory:{...first.memory,text}};
   assert.deepEqual(await byId(first.id),current);
   controls.push(current);
   if(width===1280||offline){
    await act('memory-trash',current.id).click();
    await page.locator('#askYes').click();
    assert.equal(await byId(current.id),undefined);
    const stored=(await state()).trashItems.find(entry=>entry.item.id===current.id);
    assert.deepEqual(stored.item,current);
    await go('storage');
    await act('restoreStored',stored.id).click();
    assert.deepEqual(await byId(current.id),current);
    await go('memories');
   }else await act('memory-back').click();
  }
  const timeline=()=>page.locator('[data-memory]').evaluateAll(cards=>cards.map(card=>card.dataset.memory));
  assert.deepEqual(await timeline(),controls.map(row=>row.id).reverse());
  await field('memory-filter','category').selectOption('travel');
  await field('memory-filter','from').fill('2028-03-23');
  await field('memory-filter','to').fill('2028-03-23');
  await submit('memory-filter');
  const primary=controls.at(-1),id=primary.id;
  assert.deepEqual(await timeline(),[id]);
  await field('memory-filter','category').selectOption('');
  await field('memory-filter','from').fill('');
  await field('memory-filter','to').fill('');
  await submit('memory-filter');
  await act('memory-open',id).click();
  const assertPhoto=async value=>{
   assert.equal((await byId(id)).memory.photo,value);
   if(!value){assert.equal(await card(id).locator('img').count(),0);return}
   const photo=card(id).locator('img');
   assert.equal(await photo.getAttribute('src'),value);
   assert.ok(await photo.evaluate(image=>image.complete&&image.naturalWidth===1));
  };
  const setPhoto=async value=>{
   await act('memory-edit',id).click();
   await field(edit,'photo').setInputFiles({name:'fixture.png',mimeType:'image/png',buffer:Buffer.from(value,'base64')});
   await submit(edit);
   await form(edit).waitFor({state:'hidden'});
  };
  await setPhoto(photos[0]);
  await assertPhoto(data(photos[0]));
  await setPhoto(photos[1]);
  await assertPhoto(data(photos[1]));
  if(width===1280||offline){
   await page.reload();
   await act('memory-open',id).click();
   await assertPhoto(data(photos[1]));
  }
  await act('memory-edit',id).click();
  await field(edit,'removePhoto').check();
  await submit(edit);
  await assertPhoto('');
  if(width===1280||offline){
   await page.reload();
   await act('memory-open',id).click();
   await assertPhoto('');
  }
  await setPhoto(photos[0]);
  await act('memory-edit',id).click();
  await field(edit,'event').selectOption('old-event');
  await field(edit,'trip').selectOption('old-trip');
  await submit(edit);
  Object.assign(primary.memory,{photo:data(photos[0]),event:'old-event',trip:'old-trip'});
  assert.deepEqual(await byId(id),primary);
  await card(id).locator('[data-act=memory-source][data-v=event]').click();
  assert.equal(await field('event-edit','title').inputValue(),'Початкова подія');
  assert.equal(await field('event-edit','id').inputValue(),'old-event');
  await page.keyboard.press('Escape');
  await card(id).locator('[data-act=memory-source][data-v=trip]').click();
  assert.match(await page.locator('#app').textContent(),/Початкова подорож/);
  await go('memories');
  await act('memory-archive',id).click();
  assert.deepEqual(await byId(id),{...primary,archived:true});
  await act('memory-archive',id).click();
  primary.archived=false;
  assert.deepEqual(await byId(id),primary);
  await act('memory-trash',id).click();
  await page.locator('#askYes').click();
  assert.equal(await byId(id),undefined);
  const trash=(await state()).trashItems.find(entry=>entry.item.id===id);
  assert.deepEqual(trash.item,primary);
  await go('storage');
  await act('restoreStored',trash.id).click();
  assert.deepEqual(await byId(id),primary);
  await go('memories');
  await page.reload();
  if(offline)assert.equal(await page.evaluate(()=>navigator.onLine),false);
  for(const row of controls)assert.deepEqual(await byId(row.id),row);
  await act('memory-open',id).click();
  await assertPhoto(data(photos[0]));
  assert.match(await card(id).innerText(),/Подія: Початкова подія/);
  await act('memory-edit',id).click();
  await field(edit,'event').selectOption('');
  await submit(edit);
  assert.deepEqual(await byId(id),{...primary,memory:{...primary.memory,event:''}});
  const after=await state();
  for(const key of ['events','tasks','stock','shop',...Object.keys(before).filter(key=>key.startsWith('fin'))])
   assert.deepEqual(after[key],before[key],key);
  assert.deepEqual(after.homeItems.filter(row=>!row.memory),before.homeItems);
  assert.deepEqual(await balances(),beforeBalances);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.deepEqual(errors,[]);
  console.log('Stage 8.2 Chromium '+width+' px '+(offline?'offline ZIP':'online')+': exact chronology, image bytes, links, archive, reload and original records');
  await context.close();
 }
}finally{await browser.close()}
