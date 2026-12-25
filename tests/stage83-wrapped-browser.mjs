import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {chromium} from 'playwright-core';

const offline=process.env.MP_WRAPPED_OFFLINE==='1';
const base=new URL(process.env.MP_TEST_URL||'http://127.0.0.1:18978/');
assert.ok(['127.0.0.1','localhost'].includes(base.hostname));
const oldHtml=execFileSync('git',['show','59cb4c1:index.html'],{encoding:'utf8',maxBuffer:4*1024*1024});
const fixture={
 tasks:[
  {id:'task-start',title:'Спільна завершена справа',done:true,doneAt:'2028-02-28T18:00:00Z',due:'2029-02-01'},
  {id:'task-midnight',title:'Особиста опівнічна справа',private:true,done:true,doneAt:'2028-02-29T23:15:00Z'},
  {id:'task-log',title:'Справа з журналом',done:true,due:'2025-01-01'},
  {id:'task-undated',title:'Справа без дати завершення',done:true,due:'2028-02-29',created:1835366400000},
  {id:'task-recurring',title:'Повторювана завершена справа',done:false,rep:'weekly',due:'2028-03-07'},
  {id:'task-pending',title:'Невиконана справа',done:false,due:'2028-02-29'},
  {id:'task-previous',title:'Справа минулого тижня',done:true,doneAt:'2028-02-27T11:00:00Z'},
  {id:'task-other',title:'Завершено торік',done:true,doneAt:'2027-12-31T11:00:00Z'}
 ],
 log:[{id:'completed-log',k:'done',tid:'task-log',d:'2028-02-29'},
  {id:'legacy-completion',k:'done',tid:'task-recurring',d:'2028-02-29'}],
 events:[
  {id:'event-public',title:'Спільна подія',date:'2028-02-29',endDate:'2028-03-01',type:'meet'},
  {id:'event-recurring',title:'Щотижнева подія',date:'2028-02-22',frequency:'weekly',type:'meet'},
  {id:'event-private',title:'Особиста подія',date:'2028-02-29',type:'meet',private:true},
  {id:'event-derived',title:'Службове нагадування',date:'2028-02-29',type:'meet',familyArchiveId:'archive'},
  {id:'event-cancelled',title:'Скасована подія',date:'2028-02-29',status:'cancelled',type:'meet'}
 ],
 homeItems:[
  {id:'archive',title:'Запис архіву 8.1',familyArchive:{category:'document'}},
  {id:'memory',title:'Запис 8.2',memory:{category:'event',date:'2028-02-29',text:'Тестовий спогад'}},
  {id:'memory-private',title:'Особистий запис 8.2',private:true,memory:{category:'date',date:'2028-02-28'}},
  {id:'trip',title:'Подорож із минулими датами',trip:{from:'2028-02-12',to:'2028-02-29',destination:'Київ',refs:[],
   items:[{id:'old-photo',kind:'memory',title:'Спогад у подорожі',date:'2028-02-29'}]}},
  {id:'trip-next',title:'Майбутня подорож',trip:{from:'2028-03-02',to:'2028-03-05',destination:'Львів',items:[],refs:[]}},
  {id:'book',title:'Прочитана книжка',media:{type:'book'}},
  {id:'book-undated',title:'Книжка без дати',media:{type:'book'}},
  {id:'book-active',title:'Читаю',media:{type:'book'}},
  {id:'media-personal:guest:book',private:true,mediaPersonal:{item:'book',status:'done',completed:'2028-02-29'}},
  {id:'media-personal:guest:book-undated',private:true,mediaPersonal:{item:'book-undated',status:'done',completed:null}},
  {id:'media-personal:guest:book-active',private:true,mediaPersonal:{item:'book-active',status:'active',completed:null}}
 ],
 finAccounts:[
  {id:'shared-uah',name:'Спільний рахунок',cur:'UAH',init:2500,type:'cash',shared:true},
  {id:'shared-eur',name:'Спільний EUR',cur:'EUR',init:0,type:'cash',shared:true},
  {id:'personal',name:'Приватний рахунок',cur:'UAH',init:0,type:'cash',shared:false}
 ],
 finTx:[
  {id:'income',type:'income',amount:1000,cur:'UAH',accId:'shared-uah',date:'2028-02-29'},
  {id:'expense',type:'expense',amount:300,cur:'UAH',accId:'shared-uah',date:'2028-02-29',splits:[{amount:100},{amount:200}]},
  {id:'transfer',type:'transfer',amount:400,amountTo:10,fee:5,cur:'UAH',accId:'shared-uah',accTo:'shared-eur',date:'2028-02-29'},
  {id:'refund',type:'refund',amount:20,cur:'UAH',accId:'shared-uah',date:'2028-02-29'},
  {id:'eur',type:'income',amount:45,cur:'EUR',accId:'shared-eur',date:'2028-02-29'},
  {id:'personal-expense',type:'expense',amount:65,cur:'UAH',accId:'personal',date:'2028-02-29',private:true},
  {id:'planned',type:'expense',amount:900,cur:'UAH',accId:'shared-uah',date:'2028-02-29',status:'planned'},
  {id:'unpaid-debt',type:'debtOut',amount:900,cur:'UAH',accId:'shared-uah',date:'2028-02-29',status:'planned'},
  {id:'old',type:'expense',amount:800,cur:'UAH',accId:'shared-uah',date:'2028-01-01'}
 ]
};
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',
 args:['--no-sandbox','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost']});
try{
 for(const width of offline?[390]:[1280,390,320]){
  const context=await browser.newContext({viewport:{width,height:900},timezoneId:width===320?'America/Los_Angeles':'Europe/Kyiv',
   serviceWorkers:offline?'allow':'block'});
  let upgrade=!offline&&width===1280;
  if(!offline)await context.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(url.origin!==base.origin)return route.abort();
   if(url.pathname==='/config.js')return route.fulfill({contentType:'application/javascript',body:'window.MP_CONFIG={};'});
   if(upgrade&&route.request().isNavigationRequest())return route.fulfill({contentType:'text/html',body:oldHtml});
   return route.continue();
  });
  await context.addInitScript(fixture=>{
   const key='miy-prostir-test-v1';
   if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify(fixture));
  },fixture);
  const page=await context.newPage();
  await page.clock.setFixedTime(new Date('2028-03-01T10:00:00Z'));
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const sources=()=>page.evaluate(()=>window.__mpFin.S);
  const balances=()=>page.evaluate(()=>window.__mpFin.S.finAccounts.map(account=>window.__mpFin.accBal(account)));
  await page.goto(new URL('#all',base).href);
  const before=await sources(),initialBalances=await balances();
  if(upgrade){upgrade=false;await page.reload();assert.deepEqual(await sources(),before);}
  if(offline){
   await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
   await context.setOffline(true);
  }
  await page.locator('#app a[href="#stats"]').first().click();
  assert.ok((await page.locator('#app').textContent()).includes('Підсумки'));
  const range=page.locator('[data-wrapped-range]');
  const group=scope=>page.locator('[data-wrapped-group="'+scope+'"]');
  const section=(scope,type)=>group(scope).locator('[data-wrapped-section="'+type+'"]');
  const ids=(scope,type)=>section(scope,type).locator('[data-wrapped-id]').evaluateAll(rows=>rows.map(row=>row.dataset.wrappedId));
  const select=async(unit,when,scope,date='')=>{
   const form=page.locator('[data-form=wrapped-filter]');
   for(const [name,value] of Object.entries({unit,when,scope}))
    await form.locator('[name='+name+']').selectOption(value);
   await form.locator('[name=date]').fill(date);
   await form.locator('button.pri').click();
  };
  const amount=async(scope,cur)=>section(scope,'finance').locator('[data-wrapped-currency="'+cur+'"] [data-wrapped-income],'+
   '[data-wrapped-currency="'+cur+'"] [data-wrapped-expense],'+
   '[data-wrapped-currency="'+cur+'"] [data-wrapped-net]').allTextContents();
  assert.equal(await range.textContent(),'2028-02-28 — 2028-03-05');
  assert.deepEqual(await ids('family','tasks'),['task-log','task-recurring:log:legacy-completion','task-start']);
  assert.deepEqual(await ids('family','events'),['event-public','event-recurring:2028-02-29']);
  assert.deepEqual(await ids('family','trips'),['trip']);
  assert.deepEqual(await ids('family','memories'),['memory','trip:old-photo']);
  assert.deepEqual(await ids('personal','books'),['book']);
  assert.deepEqual(await ids('family','books'),[]);
  assert.match(await section('family','tasks').innerText(),/Без підтвердженої дати: 1/);
  assert.match(await section('personal','books').innerText(),/Без підтвердженої дати: 1/);
  assert.match(await section('family','trips').innerText(),/Факт поїздки окремо не підтверджено/);
  assert.deepEqual(await amount('family','UAH'),['10.00','2.85','7.15']);
  assert.deepEqual(await amount('family','EUR'),['0.45','0.00','0.45']);
  assert.deepEqual(await amount('personal','UAH'),['0.00','0.65','-0.65']);
  await select('week','previous','family');
  assert.equal(await range.textContent(),'2028-02-21 — 2028-02-27');
  assert.deepEqual(await ids('family','tasks'),['task-previous']);
  assert.equal(await group('personal').count(),0);
  await select('month','previous','personal');
  assert.equal(await range.textContent(),'2028-02-01 — 2028-02-29');
  assert.deepEqual(await ids('personal','tasks'),width===320?['task-midnight']:[]);
  assert.deepEqual(await ids('family','events'),['event-public','event-recurring:2028-02-29','event-recurring:2028-02-22']);
  await select('year','date','family','2027-12-31');
  assert.equal(await range.textContent(),'2027-01-01 — 2027-12-31');
  assert.deepEqual(await ids('family','tasks'),['task-other']);
  await select('year','date','family','2026-01-01');
  assert.equal(await range.textContent(),'2026-01-01 — 2026-12-31');
  assert.deepEqual(await ids('family','tasks'),[]);
  assert.match(await section('family','finance').innerText(),/проведених доходів і витрат немає/);
  await page.reload();
  if(offline)assert.equal(await page.evaluate(()=>navigator.onLine),false);
  assert.equal(await range.textContent(),'2028-02-28 — 2028-03-05');
  assert.deepEqual(await ids('family','events'),['event-public','event-recurring:2028-02-29']);
  assert.deepEqual(await amount('family','UAH'),['10.00','2.85','7.15']);
  assert.deepEqual(await sources(),before);
  assert.deepEqual(await balances(),initialBalances);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.deepEqual(errors,[]);
  await context.close();
  console.log('Stage 8.3 Chromium '+width+' px '+(offline?'offline ZIP':'online')+': periods, exact per-section IDs, amounts and source invariants');
 }
}finally{await browser.close()}
