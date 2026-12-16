import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

export async function checkFamilyBudgetViews(profiles,house,transport,observe){
 const base=new URL(process.env.MP_TEST_URL||'http://127.0.0.1:18978/');
 const html=(await readFile('index.html','utf8')).replace('offl();route();Cloud.init();',`
  window.loadBudgetFixture=(actor,house,rows)=>{
   Cloud.user=actor?{id:actor}:null;
   Cloud.hh=actor?{id:house}:null;
   Cloud.snap={};S={...blank(),people:[],wishLists:[]};Cloud.merge(rows);
   CFG.financeLedger=true;window.__mpCloud=Cloud;Cloud.profile=actor?'k64-fixture:'+actor:null;
   Cloud.sb={rpc:(name,args)=>window.budgetTransport(name,args)};
   window.syncBudgetFixture=()=>Cloud.sync();
   render();
  };
  window.openBudgetFixture=id=>ACT['holiday-budget-view'](null,id);
  window.readBudgetFixture=()=>({active:U.holidayBudget,state:S,exported:publicBackupData()});
  offl();route();
 `);
 const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
 try{
  for(const {role,user,rows} of profiles){
   const context=await browser.newContext({serviceWorkers:'block'});
   await context.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin!==base.origin)return route.abort();
    if(route.request().isNavigationRequest())return route.fulfill({contentType:'text/html',body:html});
    if(url.pathname==='/config.js')return route.fulfill({contentType:'application/javascript',body:'window.MP_CONFIG={};'});
    return route.continue();
   });
   const page=await context.newPage();
   let lose=role==='A',lost=false;
   await page.exposeFunction('budgetTransport',(name,args)=>{
    const data=transport(user,name,args);
    if(name==='mp_sync_items'&&lose){lose=false;lost=true;return {error:{message:'Synthetic lost response'}}}
    return {data};
   });
   await page.goto(new URL('#gifts',base).href);
   await page.evaluate(({user,house,rows})=>window.loadBudgetFixture(user,house,rows),{user,house,rows});
   await page.locator('[data-act=holiday-budget-list]').click();
   const expected=role==='A'?2:['B','C'].includes(role)?1:0;
   assert.equal(await page.locator('[data-act=holiday-budget-view]').count(),expected);
   await page.evaluate(()=>window.openBudgetFixture('k-private'));
   const {active,state,exported}=await page.evaluate(()=>window.readBudgetFixture());
   assert.deepEqual(exported.finBudgets,[]);
   if(role==='A'){
    assert.equal(active,'k-private');
    assert.ok(state.wish.some(row=>row.id==='surprise'));
   }else{
    assert.ok(!active);
    assert.doesNotMatch(JSON.stringify(state),/k-private|k-own|k-secret-cost|SYNTHETIC SECRET MARKER/);
   }
   if(['A','B','C'].includes(role)){
    await page.evaluate(()=>window.openBudgetFixture('k-family'));
    assert.match(await page.locator('#app').innerText(),/Витрачено з урахуванням повернень: 2500.00 UAH/);
    assert.ok((await page.locator('[data-act=txedit]').all()).length);
   }
   if(role==='A'){
    const before=observe();
    await context.setOffline(true);
    await page.locator('[data-act=holiday-budget-edit]').click();
    const edit=page.locator('[data-form=holiday-budget-save]');
    await edit.locator('[name=note]').fill('K64 контроль офлайн');
    await edit.locator('button.pri').click();
    await edit.waitFor({state:'hidden'});
    assert.equal(await page.evaluate(()=>window.syncBudgetFixture()),false);
    assert.deepEqual(observe(),before);
    await context.setOffline(false);
    await page.waitForFunction(()=>navigator.onLine);
    assert.equal(await page.evaluate(()=>window.syncBudgetFixture()),false);
    assert.equal(lost,true);
    const committed=observe();
    assert.equal(committed.budget.revision,before.budget.revision+1);
    assert.equal(committed.budget.data.note,'K64 контроль офлайн');
    assert.deepEqual(committed.ledger,before.ledger);
    assert.equal(await page.evaluate(()=>window.syncBudgetFixture()),true);
    assert.deepEqual(observe(),committed);
   }
   await context.close();
  }
 }finally{await browser.close()}
 console.log('K16 Chromium: genuine PostgreSQL snapshots A–E, budget lists, guarded detail and family totals');
}
