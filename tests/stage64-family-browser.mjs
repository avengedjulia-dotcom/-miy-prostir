import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

export async function checkFamilyBudgetViews(profiles,house,transport,observe,recovery){
 const base=new URL(process.env.MP_TEST_URL||'http://127.0.0.1:18978/');
 const html=(await readFile('index.html','utf8')).replace('offl();route();Cloud.init();',`
  window.loadBudgetFixture=(actor,house,rows)=>{
   Cloud.user=actor?{id:actor}:null;
   Cloud.hh=actor?{id:house}:null;
   Cloud.snap={};S={...blank(),people:[],wishLists:[]};Cloud.merge(rows);
   CFG.financeLedger=true;window.__mpCloud=Cloud;Cloud.profile=actor?Cloud.profileKey(actor,house):null;
   if(actor)lsSet(Cloud.selectionKey(actor),house);
   Cloud.sb={rpc:(name,args)=>window.budgetTransport(name,args)};
   window.syncBudgetFixture=()=>Cloud.sync();
   render();
  };
  window.resumeBudgetFixture=async actor=>{
   Cloud.user={id:actor};CFG.financeLedger=true;window.__mpCloud=Cloud;
   Cloud.sb={rpc:(name,args)=>window.budgetTransport(name,args),
    from:()=>({select:()=>({eq:async()=>({error:{message:'Offline test transport'}})})})};
   window.syncBudgetFixture=()=>Cloud.sync();
   await Cloud.boot();
  };
  window.openBudgetBackup=()=>ACT['daily-backup']();
  window.bootRevokedBudgetProfile=async actor=>{
   Cloud.user={id:actor};CFG.financeLedger=true;window.__mpCloud=Cloud;
   Cloud.sb={from:()=>({select:()=>({eq:async()=>({data:await window.budgetMembership()})})})};
   await Cloud.boot();
  };
  window.acceptBudgetConflict=()=>ACT.syncaccept();
  window.budgetConflicts=()=>Cloud.conflicts.map(row=>row.id);
  window.openBudgetFixture=id=>ACT['holiday-budget-view'](null,id);
  window.readBudgetFixture=()=>({active:U.holidayBudget,state:S,exported:publicBackupData()});
  offl();route();
 `);
 const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
 async function openContext(){
   const context=await browser.newContext({serviceWorkers:'block'});
   const assets=new Map();
   await context.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==base.origin)return route.abort();
    if(route.request().isNavigationRequest())return route.fulfill({contentType:'text/html',body:html});
    if(url.pathname==='/config.js')return route.fulfill({contentType:'application/javascript',body:'window.MP_CONFIG={};'});
    if(!assets.has(url.href)){
     const response=await route.fetch();
     assets.set(url.href,{status:response.status(),headers:response.headers(),body:await response.body()});
    }
    return route.fulfill(assets.get(url.href));
   });
   return context;
 }
 async function editNote(page,note){
  await page.locator('[data-act=holiday-budget-edit]').click();
  const edit=page.locator('[data-form=holiday-budget-save]');
  await edit.locator('[name=note]').fill(note);
  await edit.locator('button.pri').click();
  await edit.waitFor({state:'hidden'});
 }
 try{
  for(const {role,user,rows} of profiles){
   if(process.env.MP_64_SYNC_ONLY==='1'&&role!=='A')continue;
   const context=await openContext();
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
    await editNote(page,'K64 контроль офлайн');
    assert.equal(await page.evaluate(()=>window.syncBudgetFixture()),false);
    assert.deepEqual(observe(),before);
    await page.reload();
    assert.equal(await page.evaluate(()=>navigator.onLine),false);
    await page.evaluate(user=>window.resumeBudgetFixture(user),user);
    await page.evaluate(()=>window.openBudgetFixture('k-family'));
    assert.match(await page.locator('#app').innerText(),/K64 контроль офлайн/);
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
    assert.equal(committed.budget.id,before.budget.id);
    assert.match(await page.locator('#app').innerText(),/K64 контроль офлайн/);
    console.log('K23: offline reload via Cloud.boot, restored pending note, one committed revision and unchanged ledger');
    if(process.env.MP_64_SYNC_ONLY==='1'){
     const secondContext=await openContext();
     const second=await secondContext.newPage();
     await second.exposeFunction('budgetTransport',(name,args)=>({data:transport(user,name,args)}));
     await second.goto(new URL('#gifts',base).href);
     const currentRows=transport(user,'mp_finance_snapshot',{}).rows;
     await second.evaluate(({user,house,rows})=>window.loadBudgetFixture(user,house,rows),{user,house,rows:currentRows});
     await second.evaluate(()=>window.openBudgetFixture('k-family'));
     await editNote(second,'K64 застаріла правка');
     await editNote(page,'K64 актуальна правка');
     assert.equal(await page.evaluate(()=>window.syncBudgetFixture()),true);
     const winner=observe();
     assert.equal(winner.budget.revision,committed.budget.revision+1);
     assert.equal(await second.evaluate(()=>window.syncBudgetFixture()),false);
     assert.deepEqual(await second.evaluate(()=>window.budgetConflicts()),['finBudgets:k-family']);
     assert.deepEqual(observe(),winner);
     const accept=second.evaluate(()=>window.acceptBudgetConflict());
     await second.locator('#askYes').click();
     await accept;
     for(const client of [page,second])assert.match(await client.locator('#app').innerText(),/K64 актуальна правка/);
     assert.deepEqual(observe(),winner);
     assert.deepEqual(winner.ledger,before.ledger);
     await secondContext.close();
     console.log('K23: independent owner contexts, conflict accepted via UI, winner and ledger unchanged');
    }
   }
   await context.close();
  }
  if(recovery){
   const {user,id,rows,current,revoke,read,membership}=recovery;
   const before=read();
   async function open(){
    const context=await openContext(),page=await context.newPage();
    await page.exposeFunction('budgetTransport',(name,args)=>{
     const data=transport(user,name,args);
     return data===null?{error:{code:'42501',message:'Access unavailable'}}:{data};
    });
    await page.exposeFunction('budgetMembership',membership);
    await page.goto(new URL('#gifts',base).href);
    return {context,page};
   }
   const owner=await open();
   await owner.page.evaluate(({user,house,rows})=>window.loadBudgetFixture(user,house,rows),{user,house,rows});
   await owner.page.evaluate(id=>window.openBudgetFixture(id),id);
   assert.match(await owner.page.locator('#app').innerText(),/Витрачено з урахуванням повернень: 75.00 UAH/);
   const password='synthetic-family-budget-backup';
   await owner.page.evaluate(()=>window.openBudgetBackup());
   const backup=owner.page.locator('[data-form=daily-backup]');
   await backup.locator('[name=password]').fill(password);
   const [download]=await Promise.all([owner.page.waitForEvent('download'),backup.locator('button.pri').click()]);
   const archive=await readFile(await download.path());
   await owner.page.keyboard.press('Escape');
   async function submitRestore(page){
    await page.evaluate(()=>window.openBudgetBackup());
    const form=page.locator('[data-form=daily-restore]');
    await form.locator('[name=file]').setInputFiles({name:'family.json',mimeType:'application/json',buffer:archive});
    await form.locator('[name=password]').fill(password);
    await form.locator('button').click();
   }
   const allowed=await open();
   await allowed.page.evaluate(({user,house,rows})=>window.loadBudgetFixture(user,house,rows),{user,house,rows:current()});
   await submitRestore(allowed.page);
   await allowed.page.locator('#askYes').click();
   await allowed.page.locator('#toast').filter({hasText:/відновлено/i}).waitFor();
   assert.equal(await allowed.page.evaluate(()=>window.syncBudgetFixture()),true);
   await allowed.page.evaluate(id=>window.openBudgetFixture(id),id);
   assert.match(await allowed.page.locator('#app').innerText(),/Витрачено з урахуванням повернень: 75.00 UAH/);
   assert.deepEqual(read(),before);
   await allowed.context.close();
   console.log('K24: authorized profile restored through encrypted backup and server snapshot');
   await owner.context.setOffline(true);
   await editNote(owner.page,'K64 офлайн C після відкликання');
   revoke();
   await owner.context.setOffline(false);
   assert.equal(await owner.page.evaluate(()=>window.syncBudgetFixture()),false);
   const revoked=await open();
   await revoked.page.evaluate(user=>window.bootRevokedBudgetProfile(user),user);
   await submitRestore(revoked.page);
   await revoked.page.locator('#toast').filter({hasText:'Копія іншого профілю'}).waitFor();
   await revoked.page.evaluate(id=>window.openBudgetFixture(id),id);
   const result=await revoked.page.evaluate(()=>window.readBudgetFixture());
   assert.ok(!result.active);
   assert.equal(result.state.finBudgets.length,0);
   assert.equal(result.state.finTx.length,0);
   assert.deepEqual(read(),before);
   assert.deepEqual(membership(),[]);
   await owner.context.close();await revoked.context.close();
   console.log('K24: revoked pending edit and old archive rejected, server records unchanged');
  }
 }finally{await browser.close()}
 if(process.env.MP_64_SYNC_ONLY!=='1')console.log('K16 Chromium: genuine PostgreSQL snapshots A–E, budget lists, guarded detail and family totals');
}
