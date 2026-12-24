import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {chromium} from 'playwright-core';

const base=new URL(process.env.MP_TEST_URL||'http://127.0.0.1:18978/');
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
const key='miy-prostir-test-v1';
async function checkProjections(profiles){
 const html=(await readFile('index.html','utf8')).replace('offl();route();Cloud.init();',`
 window.loadLeisureProfile=({actor,house,rows})=>{
  Cloud.user={id:actor};Cloud.hh={id:house};Cloud.snap={};S=blank();Cloud.merge(rows);
  if(window.leisureTransport){
   CFG.financeLedger=true;Cloud.profile=Cloud.profileKey(actor,house);
   Cloud.sb={rpc:window.leisureTransport};window.leisureSync=()=>Cloud.sync();
  }
  render();
 };
 window.leisurePublicBackup=publicBackupData;
 offl();route();`);
 for(const {actor,house,rows,canSeeFamily,canSeePersonal} of profiles){
  const context=await browser.newContext({serviceWorkers:'block'});
  await context.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(url.origin!==base.origin)return route.abort();
   if(route.request().isNavigationRequest())return route.fulfill({contentType:'text/html',body:html});
   if(url.pathname==='/config.js')return route.fulfill({contentType:'application/javascript',body:'window.MP_CONFIG={};'});
   return route.continue();
  });
  const page=await context.newPage();
  if(canSeePersonal&&process.env.MP_LEISURE_BRIDGE)await page.exposeFunction('leisureTransport',async(name,args)=>{
   const response=await fetch(process.env.MP_LEISURE_BRIDGE,{method:'POST',body:JSON.stringify({name,args})});
   return response.json();
  });
  await page.clock.setFixedTime(new Date('2027-04-10T12:00:00Z'));
  await page.goto(new URL('#calendar',base).href);
  await page.evaluate(profile=>window.loadLeisureProfile(profile),{actor,house,rows});
  const main=page.locator('#app');
  assert.equal((await main.innerText()).includes('STAGE71_EVENT_shared'),canSeeFamily);
  assert.equal((await main.innerText()).includes('STAGE71_EVENT_closed'),canSeePersonal);
  for(const [title,visible] of [['STAGE71_FAMILY',canSeeFamily],['STAGE71_PRIVATE',canSeePersonal]]){
   await page.locator('#q').fill(title);
   assert.equal(await page.locator('#sres [data-act=stage-search-open]').count(),visible?1:0);
  }
  const backup=await page.evaluate(()=>window.leisurePublicBackup());
  assert.doesNotMatch(JSON.stringify(backup),/STAGE71_PRIVATE|STAGE71_EVENT_closed/);
  assert.equal(backup.events.some(event=>event.title==='STAGE71_EVENT_shared'),canSeeFamily);
  if(canSeePersonal&&process.env.MP_LEISURE_BRIDGE){
   await page.goto(new URL('#leisure',base).href);
   await page.evaluate(profile=>window.loadLeisureProfile(profile),{actor,house,rows});
   await page.locator('[data-act=leisure-open][data-id=shared]').click();
   await context.setOffline(true);
   await page.locator('[data-act=leisure-edit]').click();
   const editor=page.locator('[data-form=leisure-save]');
   await editor.locator('[name=note]').fill('Зміна без мережі');
   await editor.locator('button.pri').click();
   assert.equal(await page.evaluate(()=>window.leisureSync()),false);
   await context.setOffline(false);
   await page.waitForFunction(()=>navigator.onLine);
   assert.equal(await page.evaluate(()=>window.leisureSync()),true);
   console.log('Chromium to local PostgreSQL: offline edit synchronized on reconnect');
  }
  await context.close();
 }
 console.log('Chromium: PostgreSQL owner/member/outsider projections in calendar, global search and shared export');
}

try {
 if(process.env.MP_LEISURE_SNAPSHOTS)await checkProjections(JSON.parse(process.env.MP_LEISURE_SNAPSHOTS));
 else for(const width of [1280,390,320]){
  const context=await browser.newContext({viewport:{width,height:880},serviceWorkers:'block'});
  let previous=width===1280;
  const baseline=previous?execFileSync('git',['show','7c82cfb:index.html'],{encoding:'utf8',maxBuffer:4*1024*1024}):'';
  await context.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(url.origin!==base.origin)return route.abort();
   if(previous&&route.request().isNavigationRequest())return route.fulfill({contentType:'text/html',body:baseline});
   if(url.pathname==='/config.js')return route.fulfill({contentType:'application/javascript',body:'window.MP_CONFIG={};'});
   return route.continue();
  });
  const bank={finAccounts:[{id:'cash',name:'Тестовий рахунок',cur:'UAH',init:42000}],
   finTx:[{id:'existing',accId:'cash',type:'expense',amount:200,cur:'UAH',date:'2027-04-10',tags:[],splits:[],shopIds:[]}]};
  await context.addInitScript(({key,bank})=>{
   if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify(bank));
  },{key,bank});
  const page=await context.newPage(), errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.clock.setFixedTime(new Date('2027-04-10T12:00:00Z'));
  if(previous){
   await page.goto(new URL('#today',base).href);
   await page.waitForFunction(()=>window.__mpFin?.S?.finAccounts.length===1);
   const readFinance=()=>page.evaluate(()=>[window.__mpFin.S.finAccounts,window.__mpFin.S.finTx]);
   const expected=await readFinance();
   previous=false;
   await page.reload();
   assert.deepEqual(await readFinance(),expected);
  }
  await page.goto(new URL('#all',base).href);
  await page.locator('#app a[href="#leisure"]').click();
  const main=page.locator('#app'), button=act=>page.locator('[data-act='+act+']:visible').first();
  const form=name=>page.locator('[data-form='+name+']');
  const submit=target=>target.locator('button.pri').click();
  const save=()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)),key);
  await main.getByText('Немає ідей', {exact:false}).waitFor().catch(error=>{throw new Error(errors.join(' | ')||error.message)});
  assert.match(await main.innerText(),/Немає ідей/);
  const original=await save();
  await button('leisure-new').click();
  const editor=form('leisure-save');
  await editor.locator('[name=title]').fill('Тестові настільні ігри');
  await editor.locator('[name=category]').selectOption('games');
  await editor.locator('[name=season]').selectOption('winter');
  await editor.locator('[name=duration]').fill('90');
  await editor.locator('[name=budget]').fill('-10');
  await submit(editor);
  assert.match(await page.locator('#toast').innerText(),/Перевірте/);
  assert.equal((await save()).homeItems?.length||0,0);
  await editor.locator('[name=budget]').fill('125,50');
  await submit(editor);
  await button('leisure-edit').click();
  await editor.locator('[name=scope]').selectOption('family');
  await submit(editor);
  const [idea]=(await save()).homeItems;
  assert.equal(idea.private,false);
  assert.equal(idea.leisure.budget,12550);
  assert.equal(idea.leisure.minutes,90);
  await button('leisure-back').click();
  const filter=form('leisure-filter');
  await filter.locator('[name=category]').selectOption('games');
  await filter.locator('[name=mood]').selectOption('calm');
  await filter.locator('[name=season]').selectOption('winter');
  await filter.locator('[name=duration]').fill('90');
  await filter.locator('[name=budget]').fill('125');
  await submit(filter);
  await main.getByText('Немає ідей', {exact:false}).waitFor().catch(error=>{throw new Error(errors.join(' | ')||error.message)});
  assert.match(await main.innerText(),/Немає ідей/);
  await filter.locator('[name=budget]').fill('125,50');
  await submit(filter);
  await button('leisure-random').click();
  const chooseDate=async()=>{
   await button('leisure-calendar').click();
   await submit(form('leisure-event'));
   await button('leisure-open').waitFor();
  };
  await chooseDate();
  await button('leisure-open').click();
  await chooseDate();
  const first=(await save()).events;
  assert.equal(first.length,1);
  assert.equal(first[0].leisureId,idea.id);
  await button('leisure-open').click();
  await button('leisure-archive').click();
  await button('leisure-open').click();
  await button('leisure-archive').click();
  assert.deepEqual((await save()).events,first);
  assert.equal((await save()).homeItems[0].id,idea.id);
  if(width===1280){
   await page.locator('#q').fill('Тестові настільні ігри');
   await page.locator('#sres #stage-search-filter').selectOption('leisure');
   const result=page.locator('#sres [data-act=stage-search-open]');
   assert.equal(await result.count(),1);
   await result.click();
   await button('leisure-back').click();
  }
  await page.reload();
  await main.getByText('Тестові настільні ігри',{exact:true}).waitFor();
  assert.match(await main.innerText(),/Тестові настільні ігри/);
  const ending=await save();
  assert.deepEqual(ending.finAccounts,original.finAccounts);
  assert.deepEqual(ending.finTx,original.finTx);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.deepEqual(errors,[]);
  await context.close();
  console.log('Chromium '+width+' px: edit, filters, calendar replay, archive, reload, finance stable');
 }
 if(process.env.MP_LEISURE_OFFLINE_URL){
  const context=await browser.newContext();
  const page=await context.newPage();
  await page.goto(new URL('#leisure',process.env.MP_LEISURE_OFFLINE_URL).href);
  await page.evaluate(()=>navigator.serviceWorker.ready);
  await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
  await context.setOffline(true);
  await page.reload();
  await page.locator('[data-act=leisure-new]').click();
  const form=page.locator('[data-form=leisure-save]');
  await form.locator('[name=title]').fill('Ідея без мережі');
  await form.locator('button.pri').click();
  await page.reload();
  await page.getByText('Ідея без мережі',{exact:true}).first().waitFor();
  await context.close();
  console.log('Chromium: cached ZIP shell, offline reload and persistent offline write');
 }
} finally { await browser.close(); }
