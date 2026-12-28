import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {chromium} from 'playwright-core';

const offline=process.env.MP_WRAPPED_OFFLINE==='1';
const followup=process.env.MP_WRAPPED_FOLLOWUP==='1';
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
if(followup){
 const day='2028-02-29',at=Date.parse(day+'T12:00:00Z');
 fixture.tasks.push(
  {id:'task-care',title:'План догляду',done:false,chore:{segments:[{at:0,start:day,title:'План догляду',mode:'once',every:1,unit:'day',times:[],days:[]}]},
   choreMarks:{0:{status:'done',completedOn:day},1:{status:'done',completedAt:'2028-02-28T10:00:00Z'},
    2:{status:'partial',completedOn:day},3:{status:'done',date:day,scheduled:day}}},
  {id:'task-wrong-log',title:'Без спільного доказу',done:true,due:day},
  {id:'task-cancel',title:'Скасовано',status:'cancelled',done:true,doneAt:at}
 );
 fixture.archiveItems=[{id:'wrapped-archived-task',kind:'tasks',at:Date.parse('2028-03-01T12:00:00Z'),
  item:{id:'task-archive',title:'Архівна виконана справа',done:true,doneAt:at}}];
 fixture.log.push({id:'legacy-second',k:'done',tid:'task-recurring',d:'2028-02-28'},
  {id:'wrong-private-log',k:'done',tid:'task-wrong-log',d:day,private:true});
 fixture.events.push(
  {id:'food-reminder:stock:lot',title:'Не рахувати партію',type:'remind',date:day,foodStockId:'stock',foodLotId:'lot'},
  {id:'leisure:idea:'+day,title:'Запланована зустріч дозвілля',type:'meet',allDay:true,date:day,
   leisureId:'idea',remindAt:'2028-02-28T10:00'},
  {id:'event-unknown',title:'Подія без дати',type:'meet'},
  {id:'event-outside',title:'Зустріч поза періодом',type:'meet',date:'2028-01-06'}
 );
 fixture.homeItems.push(
  {id:'birthday',title:'Картка людини',private:false,personCard:{category:'family',birthday:{month:2,day:29,year:null},birthdayCalendar:{enabled:true,lead:1}}},
  {id:'idea',title:'Ідея дозвілля',leisure:{}},
  {id:'trip-current',title:'Маршрут закінчується сьогодні',trip:{from:day,to:'2028-03-01',items:[],refs:[]}},
  {id:'trip-invalid',title:'Зворотні дати',trip:{from:'2028-03-02',to:day,items:[],refs:[]}},
  {id:'trip-unknown',title:'Маршрут без дати',trip:{from:day,items:[],refs:[]}},
  {id:'trip-outside',title:'Старий маршрут',trip:{from:'2028-01-02',to:'2028-01-06',items:[],refs:[]}},
  {id:'trip-personal',title:'Особистий маршрут',private:true,trip:{from:'2028-02-28',to:day,items:[],refs:[]}},
  {id:'book-other-owner',title:'Прихована книга',private:true,owner_id:'another-profile',media:{type:'book'}},
  {id:'media-personal:guest:book-other-owner',private:true,mediaPersonal:{item:'book-other-owner',status:'done',completed:day}}
 );
 fixture.finAccounts.push({id:'shared-kwd',name:'Контроль трьох знаків',cur:'KWD',init:0,type:'cash',shared:true});
 fixture.finTx.find(row=>row.id==='transfer').fee=3;
 fixture.finTx.push(
  {id:'fee',type:'fee',amount:2,cur:'UAH',date:day,accId:'shared-uah',status:'posted'},
  {id:'cancelled',type:'expense',amount:900,cur:'UAH',date:day,accId:'shared-uah',status:'cancelled'},
  {id:'transfer-no-fee',type:'transfer',amount:90,amountTo:2,cur:'UAH',date:day,accId:'shared-uah',accTo:'shared-eur'},
  {id:'transfer-private',type:'transfer',amount:15,amountTo:15,fee:7,cur:'UAH',date:day,accId:'personal',accTo:'shared-uah'},
  {id:'undated-income',type:'income',amount:500,cur:'UAH',accId:'shared-uah',status:'posted'},
  {id:'kwd',type:'income',amount:1234,cur:'KWD',date:day,accId:'shared-kwd',status:'posted'},
  {id:'kwd-fee',type:'fee',amount:5,cur:'KWD',date:day,accId:'shared-kwd',status:'posted'}
 );
}
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',
 args:['--no-sandbox','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost']});
try{
 for(const width of offline?[390]:followup?[1280]:[1280,390,320]){
  const context=await browser.newContext({viewport:{width,height:900},timezoneId:width===320?'America/Los_Angeles':'Europe/Kyiv',
   serviceWorkers:offline?'allow':'block'});
  let upgrade=!offline&&!followup&&width===1280;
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
  if(followup){
   const exact=async(scope,type,expected,unknown=0)=>{
    assert.deepEqual(await ids(scope,type),expected);
    const panel=section(scope,type);
    assert.equal(await panel.locator('[data-wrapped-count]').textContent(),String(expected.length));
    const text=await panel.textContent();
    const found=text.match(/Без підтвердженої дати: (\d+)/);
    assert.equal(Number(found?.[1]||0),unknown);
    if(!expected.length)assert.match(text,/За цей період записів немає/);
   };
   const commonEvents=['event-public','event-recurring:2028-02-29','leisure:idea:2028-02-29'];
   const exactWeek=async()=>{
    assert.equal(await range.textContent(),'2028-02-28 — 2028-03-05');
    await exact('family','tasks',['task-care:chore:0','task-log','task-recurring:log:legacy-completion','task-care:chore:1',
     'task-recurring:log:legacy-second','task-start'],3);
    await exact('personal','tasks',['task-midnight','task-archive']);
    await exact('family','books',[]);await exact('personal','books',['book'],1);
    await exact('family','trips',['trip'],2);await exact('personal','trips',['trip-personal']);
    await exact('family','events',commonEvents,1);await exact('personal','events',['event-private']);
    assert.match(await section('family','trips').innerText(),/Факт поїздки окремо не підтверджено/);
    assert.deepEqual(await amount('family','UAH'),['10.00','2.85','7.15']);
    assert.deepEqual(await amount('family','EUR'),['0.45','0.00','0.45']);
    assert.deepEqual(await amount('family','KWD'),['1.234','0.005','1.229']);
    assert.match(await section('family','finance').textContent(),/Без підтвердженої дати: 1/);
    assert.deepEqual(await amount('personal','UAH'),['0.00','0.72','-0.72']);
    assert.doesNotMatch(await page.locator('#app').textContent(),/Приватний рахунок|Прихована книга|Не рахувати партію|День народження/);
   };
   await exactWeek();
   await select('month','date','family','2028-03-01');
   await exact('family','events',['event-recurring:2028-03-28','event-recurring:2028-03-21',
    'event-recurring:2028-03-14','event-recurring:2028-03-07'],1);
   assert.equal((await ids('family','events')).includes('event-public'),false);
   await select('year','date','family','2026-01-01');
   for(const [name,unknown] of [['tasks',3],['books',0],['trips',2],['events',1],['memories',0]])
    await exact('family',name,[],unknown);
   assert.equal(await section('family','finance').locator('[data-wrapped-currency]').count(),0);
   assert.match(await section('family','finance').textContent(),/проведених доходів і витрат немає/);
   assert.match(await section('family','finance').textContent(),/Без підтвердженої дати: 1/);
   await page.reload();
   if(offline)assert.equal(await page.evaluate(()=>navigator.onLine),false);
   await exactWeek();
   assert.deepEqual(await sources(),before);
   assert.deepEqual(await balances(),initialBalances);
   assert.deepEqual(errors,[]);
   await context.close();
   console.log('Stage 8.3 follow-up '+width+' px '+(offline?'offline SW ZIP':'online')+': source-specific dates, exact controls, zero groups and currency precision');
   continue;
  }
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
