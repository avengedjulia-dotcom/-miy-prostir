import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

export async function checkBudgetLifecycle({house,actors,snapshot,transport,read,ledger,sharingState,booking,replayDelivery,deliveryCount}){
 const base=new URL(process.env.MP_TEST_URL||'http://127.0.0.1:18978/');
 const html=(await readFile('index.html','utf8')).replace('offl();route();Cloud.init();',`
  window.loadLifecycle=(actor,house,rows)=>{
   Cloud.user=actor?{id:actor}:null;Cloud.hh=house?{id:house}:null;Cloud.snap={};
   S={...blank(),people:[],wishLists:[]};Cloud.merge(rows);
   CFG.financeLedger=true;window.__mpCloud=Cloud;Cloud.profile=actor?Cloud.profileKey(actor,house):null;
   Cloud.sb={rpc:(name,args)=>window.lifecycleTransport(name,args)};
   render();
  };
  window.lifecycleSync=()=>Cloud.sync();
  window.lifecycleOpen=(action,id)=>ACT[action](null,id);
  window.lifecycleGo=view=>go(view);
  window.lifecycleNumbers=()=>{
   const report=financeExportData({...exportSettings(),scope:'all',from:'',to:'2027-04-10',accounts:[],categories:[],forecast:false});
   delete report.generated;
   U.financeWidgetMemo={};
   return {report,balances:S.finAccounts.map(account=>[account.id,accBal(account)]),budgets:holidayBudgets(),
    widgets:Object.fromEntries(Object.keys(WR).filter(key=>key.startsWith('fw')).map(key=>[key,WR[key]()]))};
  };
  offl();route();
 `);
 const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
 const secret=/SYNTHETIC SECRET MARKER|K18_CLOSED_PAYEE|K17 Тиха примітка|k-life|k-secret-cost|k-goal|k-own|delivered-surprise/;
 async function open(actor,index){
  const context=await browser.newContext({serviceWorkers:'block'});
  await context.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(url.origin!==base.origin)return route.abort();
   if(route.request().isNavigationRequest())return route.fulfill({contentType:'text/html',body:html});
   if(url.pathname==='/config.js')return route.fulfill({contentType:'application/javascript',body:'window.MP_CONFIG={};'});
   return route.continue();
  });
  const page=await context.newPage();
  await page.exposeFunction('lifecycleTransport',(name,args)=>({data:transport(actor,name,args)}));
  await page.clock.setFixedTime(new Date('2027-04-10T12:00:00Z'));
  await page.goto(new URL('#gifts',base).href);
  const refresh=()=>page.evaluate(({actor,house,rows})=>window.loadLifecycle(actor,house,rows),
   {actor,house:index<3?house:null,rows:snapshot(actor)});
  await refresh();
  return {page,refresh,main:page.locator('#app'),open:(action,id)=>page.evaluate(([action,id])=>window.lifecycleOpen(action,id),[action,id]),
   numbers:()=>page.evaluate(()=>window.lifecycleNumbers()),sync:()=>page.evaluate(()=>window.lifecycleSync())};
 }
 try{
  const [owner,recipient,...others]=await Promise.all(actors.map(open));
  const money=ledger(),bookings=sharingState(),budget=read('finBudgets:k-life');
  const recipientBefore=await recipient.numbers();
  const ownerBalances=(await owner.numbers()).balances;
  async function verifyPrivacy(){
   const rows=snapshot(actors[1]);
   assert.ok(rows.some(row=>row.id==='wish:book'));
   assert.doesNotMatch(JSON.stringify(rows),secret);
   assert.ok(!JSON.stringify(rows).includes(booking));
   await recipient.refresh();
   assert.deepEqual(await recipient.numbers(),recipientBefore);
   await recipient.open('holiday-budget-view','k-family');
   assert.match(await recipient.main.innerText(),/Витрачено з урахуванням повернень: 2500.00 UAH/);
   assert.doesNotMatch(await recipient.main.innerText(),secret);

   assert.ok(snapshot(actors[0]).some(row=>row.id==='wish:surprise'));
   assert.ok(snapshot(actors[0]).some(row=>row.id==='finBudgets:k-life'));
   assert.deepEqual((await owner.numbers()).balances,ownerBalances);
   assert.equal(ledger(),money);
   assert.equal(sharingState(),bookings);
   for(const [index,client] of others.entries()){
    const visible=snapshot(actors[index+2]);
    assert.doesNotMatch(JSON.stringify(visible),secret);
    assert.ok(!JSON.stringify(visible).includes(booking));
    assert.equal(visible.some(row=>row.id==='finBudgets:k-family'),index===0);
    assert.doesNotMatch(await client.main.innerText(),secret);
   }
  }
  async function verifyBudget(){
   await owner.open('people-back');
   await owner.open('holiday-budget-view','k-life');
   assert.match(await owner.main.innerText(),/Заплановано: 671.23 UAH/);
   assert.match(await owner.main.innerText(),/Витрачено з урахуванням повернень: 3500.00 UAH/);
   assert.match(await owner.main.innerText(),/Залишок: 1500.00 UAH/);
   assert.match(await owner.main.innerText(),/Накопичено: 0.00 UAH/);
   assert.equal(read('finBudgets:k-life').revision,budget.revision);
  }
  await verifyPrivacy();
  await verifyBudget();
  await owner.page.evaluate(()=>window.lifecycleGo('wish'));
  await owner.main.locator('[data-act=gstat][data-id=surprise]').click();
  assert.equal(await owner.sync(),true);
  assert.equal(read('wish:surprise').data.status,'got');
  assert.equal(read('wish:surprise').data.giftPersonId,'k-life-card');
  await verifyPrivacy();
  await verifyBudget();
  await owner.open('people-open','k-life-card');
  await owner.main.locator('[data-act=people-delivery][data-id=surprise]').click();
  const delivery=owner.page.locator('[data-form=people-delivery-save]');
  await delivery.locator('[name=date]').fill('2027-04-10');
  await delivery.locator('[name=note]').fill('K17 Тиха примітка');
  await delivery.locator('button.pri').click();
  await delivery.waitFor({state:'hidden'});
  assert.equal(await owner.sync(),true);
  const delivered=read('homeItems:delivered-surprise');
  assert.equal(delivered.data.giftHistory.wishId,'surprise');
  assert.equal(delivered.data.giftHistory.note,'K17 Тиха примітка');
  replayDelivery();
  assert.deepEqual(read('homeItems:delivered-surprise'),delivered);
  assert.equal(deliveryCount(),'1');
  await owner.refresh();
  await verifyPrivacy();
  await verifyBudget();
  console.log('K13/K17: browser acquired and delivered, idempotent replay, recipient projections and ledger unchanged');

  await owner.open('people-open','k-life-card');
  const archiveCard=owner.main.locator('[data-act=people-archive][data-id=k-life-card]');
  await archiveCard.click();
  assert.equal(await owner.sync(),true);
  assert.equal(read('homeItems:k-life-card').data.archived,true);
  assert.deepEqual(read('finBudgets:k-life'),budget);
  await verifyBudget();
  assert.match(await owner.main.innerText(),/Недоступне свято/);
  assert.equal(await owner.main.locator('[data-act=holiday-budget-calendar]').count(),0);
  await owner.open('people-open','k-life-card');
  await archiveCard.click();
  assert.equal(await owner.sync(),true);
  assert.equal(read('homeItems:k-life-card').data.archived,false);
  await verifyBudget();
  assert.match(await owner.main.innerText(),/День народження · K21 Тестова картка/);
  const archiveBudget=owner.main.locator('[data-act=holiday-budget-archive][data-id=k-life]');
  await archiveBudget.click();
  assert.equal(await owner.sync(),true);
  assert.equal(read('finBudgets:k-life').data.archived,true);
  await archiveBudget.click();
  assert.equal(await owner.sync(),true);
  await owner.refresh();
  await owner.open('holiday-budget-view','k-life');
  const restored=read('finBudgets:k-life');
  const {archived,...details}=restored.data;
  assert.equal(archived,false);
  assert.deepEqual({...details,updated:budget.data.updated},budget.data);
  assert.equal(restored.revision,budget.revision+2);
  assert.match(await owner.main.innerText(),/Витрачено з урахуванням повернень: 3500.00 UAH/);
  assert.deepEqual(read('homeItems:delivered-surprise'),delivered);
  await verifyPrivacy();
  console.log('K21: source and budget archived and restored with stable IDs, totals, links and history');
 }finally{await browser.close()}
}
