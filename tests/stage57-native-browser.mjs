import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const run=promisify(execFile);
const base=process.env.MP_TEST_URL;
const container=process.env.MP_PG_CONTAINER;
assert.ok(base&&container,'Run using the native shopping harness');
const house='20000000-0000-4000-8000-000000000001';
const actors=['10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002'];
const quote=value=>value===null?'null':typeof value==='number'?String(value):"'"+String(value).replaceAll("'","''")+"'";
async function sql(actor,statement){
 const command=(actor?'set role authenticated; select set_config(\'request.jwt.claim.sub\','+quote(actor)+',false); ':'')+statement;
 const {stdout}=await run('docker',['exec',container,'psql','-XqAt','-U','postgres','-d','shopping_restore',
  '-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose','-c',command]);
 return stdout.trim().split('\n').at(-1);
}
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(check){
 for(let tries=0;tries<120;tries++){
  if(await check())return;
  await sleep(25);
 }
 assert.fail('PostgreSQL lock barrier was not reached');
}
const snapshot=async actor=>JSON.parse(await sql(actor,'select public.mp_finance_snapshot('+quote(house)+')->\'rows\''));
const source=(await readFile('index.html','utf8')).replace('offl();route();Cloud.init();',`offl();route();
window.__cookNative=(actor,house,rows)=>{
 Cloud.user={id:actor};Cloud.hh={id:house};Cloud.profile='cook-native:'+actor;
 Cloud.sb={rpc:(name,args)=>window.__cookRpc(name,args)};
 Cloud.sync=async()=>{
  const changes=Cloud.diff();
  if(changes.length)await window.__cookRpc('mp_sync_items',{p_changes:changes});
  Cloud.merge(await window.__cookSnapshot());render();
 };
 Cloud.schedule=()=>{};
 window.__cookRefresh=Cloud.sync;
 window.__cookAcquire=id=>ACT['ss-acquire'](null,id);
 window.__cookPending=()=>Cloud.diff();
 window.__cookAcceptServer=async()=>{
  const rows=await window.__cookSnapshot();
  const ids=new Set(rows.map(row=>row.id));
  S.shop=S.shop.filter(row=>ids.has('shop:'+row.id));
  for(const row of rows)Cloud.applyRow(row);
  render();
 };
 Cloud.merge(rows);render();
};`);
const browser=await chromium.launch({executablePath:process.env.MP_CHROMIUM||'/usr/bin/chromium',args:['--no-sandbox']});
try{
 const lost=new Set(),calls=[],submitted=[],hold=new Map();
 await sql(null,await readFile('supabase-stage57-cooking-reconcile.sql','utf8'));
 const normalList='cook-native-open';
 const templates={id:'templates:'+normalList,kind:'templates',private:false,deleted:false,
  data:{id:normalList,name:'Відкриті покупки 5.7',shoppingList:{}}};
 await sql(actors[0],'select public.mp_sync_items('+quote(house)+','+quote(JSON.stringify([templates]))+')');
 const pages=await Promise.all(actors.map(async(actor,index)=>{
  const context=await browser.newContext({viewport:{width:index?390:1300,height:900},timezoneId:'UTC'});
  await context.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(url.origin!==new URL(base).origin)return route.abort();
   if(route.request().isNavigationRequest()&&url.pathname==='/')return route.fulfill({contentType:'text/html',body:source});
   if(url.pathname==='/config.js')return route.fulfill({contentType:'text/javascript',
    body:'window.MP_CONFIG={smartShopping:true,shoppingACL:true,shoppingLinks:true,shoppingFinal:true,shoppingSettlement:true,homeInventory:true,homeRecipes:true,homeMealPlans:true};'});
   return route.continue();
  });
  const page=await context.newPage();
  page.setDefaultTimeout(10000);
  await page.exposeFunction('__cookSnapshot',()=>snapshot(actor));
  await page.exposeFunction('__cookRpc',async(name,args)=>{
   const common=[house,args.p_list,args.p_menu];
   const params=name==='mp_protected_menu_review'?common:name==='mp_shopping_menu_need'?
    [...common,args.p_product,args.p_operation,args.p_list_revision,args.p_menu_revision,args.p_product_revision,args.p_quantity]:
    name==='mp_cooking_reconcile'?[house,args.p_recipe,args.p_list,JSON.stringify(args.p_revisions),JSON.stringify(args.p_changes)]:
    name==='mp_sync_items'?[house,JSON.stringify(args.p_changes)]:null;
   assert.ok(params,name);
   if(name==='mp_cooking_reconcile')submitted.push({actor,args});
   try{
    const statement='select public.'+name+'('+params.map(quote).join(',')+')';
    const held=hold.get(actor)===name;
    if(held)hold.delete(actor);
    const result=await sql(actor,held?"begin; set local application_name='mp57-browser-held'; "+statement+'; select pg_sleep(12); commit;':statement);
    calls.push({actor,name,result:'ok'});
    if(name==='mp_cooking_reconcile'&&lost.delete(actor))throw new Error('Simulated lost response after server commit');
    return {data:name==='mp_protected_menu_review'?JSON.parse(result):result};
   }catch(error){
    const code=/ERROR:\s*([0-9A-Z]{5})/.exec(error.stderr||'')?.[1]||'connection';
    calls.push({actor,name,result:code,detail:String(error.stderr||'').split('\n')[0]});
    if(code==='connection')throw error;
    return {error:{code}};
   }
  });
  await page.goto(base+'#cooking');
  await page.evaluate(([actor,house,rows])=>window.__cookNative(actor,house,rows),[actor,house,await snapshot(actor)]);
  return page;
 }));
 async function preview(page){
  await page.getByRole('navigation',{name:'Режими підбору'}).getByRole('button',{name:'Усі рецепти'}).click();
  await page.locator('[data-act="cook-buy"][data-id="cook-native-recipe"]').click();
  await page.locator('[data-form="cook-buy-preview"] [name="list"]').selectOption('cook-native');
  await page.locator('[data-form="cook-buy-preview"] button.pri').click();
  return page.locator('[data-form="ss-menu-need"] button.pri');
 }
 const submissions=await Promise.all(pages.map(preview));
 await Promise.all(submissions.map(button=>button.click()));
 await Promise.all(pages.map(page=>page.waitForFunction(()=>location.hash==='#shop')));
 const rows=(await snapshot(actors[0])).filter(row=>row.kind==='shop'&&row.data.shoppingListId==='cook-native');
 assert.equal(rows.length,1);
 assert.equal(rows[0].data.qty,'600 мл');
 console.log('5.7 Chromium + PostgreSQL 16: desktop and 390 px independently confirm the same protected need, one row remains');
 const ordinary=async(page,portions=2)=>{
  await page.keyboard.press('Escape');
  await page.goto(base+'#cooking');
  const filters=page.locator('[data-form="cook-filters"]');
  await filters.locator('[name="portions"]').fill(String(portions));
  await filters.locator('button.pri').click();
  await page.getByRole('navigation',{name:'Режими підбору'}).getByRole('button',{name:'Усі рецепти'}).click();
  await page.locator('[data-act="cook-buy"][data-id="cook-native-recipe"]').click();
  await page.locator('[data-form="cook-buy-preview"] [name="list"]').selectOption(normalList);
  await page.locator('[data-form="cook-buy-preview"] button.pri').click();
  return page.locator('[data-form="cook-buy-confirm"] button.pri');
 };
 const ordinaryRows=()=>snapshot(actors[0]).then(rows=>rows.filter(row=>row.kind==='shop'&&
  row.data.shoppingListId===normalList&&Object.values(row.data.shoppingSources||{}).some(source=>source.kind==='cooking')));
 const [first,second]=await Promise.all(pages.map(page=>ordinary(page)));
 lost.add(actors[0]);
 const holder=sql(null,"begin; select id from public.households where id="+quote(house)+" for update; select pg_sleep(4); commit;");
 await until(async()=>Number(await sql(null,"select count(*) from pg_stat_activity where wait_event='PgSleep' and query like '%pg_sleep(4)%'"))===1);
 await Promise.all([first.click(),second.click()]);
 await until(async()=>Number(await sql(null,"select count(*) from pg_stat_activity where wait_event_type='Lock' and query like '%select public.mp_cooking_reconcile(%'"))===2);
 await holder;
 await pages[0].getByText('Немає відповіді сервера. Синхронізуйте дані й перевірте список.',{exact:true}).waitFor();
 await pages[1].waitForFunction(()=>location.hash==='#shop');
 const [accepted]=await ordinaryRows();
 assert.ok(accepted);
 assert.equal(accepted.data.qty,'600 мл');
 assert.equal(accepted.revision,1);
 await first.click();
 await pages[0].waitForFunction(()=>location.hash==='#shop');
 assert.deepEqual((await ordinaryRows()).map(row=>[row.id,row.revision]),[[accepted.id,1]]);
 console.log('5.7 ordinary shopping: A and B both blocked on the same household lock, one source and one revision; A retried a lost response');
 const stale=await ordinary(pages[1],3);
 const current=await ordinary(pages[0],4);
 await current.click();
 await pages[0].waitForFunction(()=>location.hash==='#shop');
 await stale.click();
 await pages[1].getByText(/Запаси, меню або покупки змінилися/).waitFor();
 assert.deepEqual((await ordinaryRows()).map(row=>[row.id,row.data.inventoryNeed,row.revision]),[[accepted.id,'1200000000',2]]);
 await pages[1].evaluate(()=>window.__cookRefresh());
 const offline=await ordinary(pages[1],5);
 await pages[1].context().setOffline(true);
 await offline.click();
 await pages[1].getByText(/Синхронізуйте поточні зміни перед підтвердженням потреби/).waitFor();
 const change=await ordinary(pages[0],6);
 await change.click();
 await pages[0].waitForFunction(()=>location.hash==='#shop');
 const [updated]=await ordinaryRows();
 assert.equal(updated.revision,3);
 await pages[1].context().setOffline(false);
 await offline.click();
 await pages[1].getByText(/Запаси, меню або покупки змінилися/).waitFor();
 assert.equal((await ordinaryRows())[0].revision,3);
 await pages[1].evaluate(()=>window.__cookRefresh());
 const fresh=await ordinary(pages[1],5);
 await fresh.click();
 await pages[1].waitForFunction(()=>location.hash==='#shop');
 const final=await ordinaryRows();
 assert.equal(final.length,1);
 assert.equal(final[0].id,accepted.id);
 assert.equal(final[0].revision,4);
 assert.equal(final[0].data.inventoryNeed,'1500000000');
 assert.equal(calls.filter(call=>call.name==='mp_cooking_reconcile'&&call.result==='40001').length,2);
 console.log('5.7 stale portions and offline reconnect: B received 40001 twice; after a fresh snapshot A and B retained one source with the recalculated quantity');
 const reservePreview=await ordinary(pages[1],7);
 const stock=(await snapshot(actors[0])).find(row=>row.id==='homeItems:cook-native-milk');
 const stockChange={...stock,expected:stock.revision,data:structuredClone(stock.data)};
 const stockDate=stockChange.data.inventory.moves[0].date;
 stockChange.data.inventory.moves.push(
  {id:'cook-receive-second',lot:'cook-lot-second',kind:'receive',qty:'1000000',date:stockDate,actor:actors[0],
   meta:{expiry:stockChange.data.inventory.moves[0].meta.expiry}},
  {id:'cook-reserved-second',lot:'cook-lot-second',kind:'reserve',qty:'1000000',date:stockDate,actor:actors[0]});
 await sql(actors[0],'select public.mp_sync_items('+quote(house)+','+quote(JSON.stringify([stockChange]))+')');
 await reservePreview.click();
 await pages[1].getByText(/Запаси, меню або покупки змінилися/).waitFor();
 assert.deepEqual(await ordinaryRows(),final);
 await Promise.all(pages.map(page=>page.evaluate(()=>window.__cookRefresh())));
 console.log('5.7 stock-only revision: browser rejected a stale calculation after the reserved inventory changed');

 const menuDate='2099-06-15';
 const menu=async page=>{
  await page.keyboard.press('Escape');
  await page.goto(base+'#cooking');
  await page.getByRole('navigation',{name:'Режими підбору'}).getByRole('button',{name:'Усі рецепти'}).click();
  await page.locator('[data-act="cook-menu"][data-id="cook-native-recipe"]').click();
  const form=page.locator('[data-form="mp-edit"]');
  await form.locator('[name="date"]').fill(menuDate);
  await form.locator('[name="servings"]').fill('5');
  await form.locator('[name="private"]').uncheck();
  await form.locator('button.pri').click();
  return page.locator('#askYes');
 };
 const plans=await Promise.all(pages.map(menu));
 const menuLock=sql(null,"begin; select id from public.households where id="+quote(house)+" for update; select pg_sleep(4); commit;");
 await until(async()=>Number(await sql(null,"select count(*) from pg_stat_activity where wait_event='PgSleep' and query like '%pg_sleep(4)%'"))===1);
 await Promise.all(plans.map(button=>button.click()));
 await Promise.all(pages.map(page=>page.waitForFunction(()=>location.hash==='#menu')));
 const syncs=Promise.all(pages.map(page=>page.evaluate(()=>window.__cookRefresh())));
 await until(async()=>Number(await sql(null,"select count(*) from pg_stat_activity where wait_event_type='Lock' and query like '%select public.mp_sync_items(%'"))===2);
 await menuLock;
 await syncs;
 const planned=(await snapshot(actors[0])).filter(row=>row.kind==='menu'&&row.data.date===menuDate&&row.data.recipeId==='cook-native-recipe');
 assert.equal(planned.length,1);
 assert.equal(planned[0].revision,1);
 assert.equal(planned[0].data.mealPlan.servings,5);
 console.log('5.7 family menu: two browser forms and blocked independent sync connections left one plan');

 await pages[0].goto(base+'#cooking');
 await pages[0].locator('[data-act="cook-prefs"]').click();
 await pages[0].locator('[data-form="cook-prefs"] [name="allergens"]').fill('Персональний маркер А');
 await pages[0].locator('[data-form="cook-prefs"] button.pri').click();
 await pages[0].evaluate(()=>window.__cookRefresh());
 await pages[1].goto(base+'#cooking');
 await pages[1].locator('[data-act="cook-prefs"]').click();
 assert.equal(await pages[1].locator('[data-form="cook-prefs"] [name="allergens"]').inputValue(),'');
 assert.ok(!(JSON.stringify(await snapshot(actors[1]))).includes('Персональний маркер А'));
 await pages[1].keyboard.press('Escape');
 console.log('5.7 preferences: B receives neither A’s local allergen settings nor their value in the authorized server snapshot');

 const call=(actor,args)=>sql(actor,'select public.mp_cooking_reconcile('+[
  house,args.p_recipe,args.p_list,JSON.stringify(args.p_revisions),JSON.stringify(args.p_changes)
 ].map(quote).join(',')+')');
 const revisions=async actor=>Object.fromEntries((await snapshot(actor)).filter(row=>!row.deleted&&
  ['shop','menu','recipes','homeItems','templates'].includes(row.kind)).map(row=>[row.id,row.revision]));
 const latest=submitted.findLast(({args})=>args.p_changes[0].data.inventoryNeed===final[0].data.inventoryNeed).args;
 await call(actors[1],latest);
 const previous=submitted.find(event=>event.actor===actors[0]).args;
 await assert.rejects(call(actors[0],previous),error=>/40001/.test(error.stderr));
 const testRow=(id,product,qty)=>({id:'shop:'+id,kind:'shop',private:false,deleted:false,
  expected:null,data:{id,name:'Перевірка пакета',inventoryId:product,shoppingListId:normalList,inventoryNeed:qty,qty:'1 мл',list:'all'}});
 const beforeRows=await snapshot(actors[0]);
 const row=final[0],oldData=structuredClone(row.data);
 const oldKey=Object.keys(oldData.shoppingSources)[0];
 oldData.shoppingSources[oldKey].amount='0';
 Object.assign(oldData,{inventoryNeed:'0',qty:'0 мл',cookingClosed:true,list:'bought'});
 const batch={...latest,p_revisions:await revisions(actors[1]),p_changes:[
  {id:row.id,kind:'shop',private:false,deleted:false,expected:row.revision,data:oldData},
  testRow('cook-batch-new','cook-native-milk','1000000'),
  {...testRow('cook-batch-stale','cook-native-milk','1000000'),expected:99}
 ]};
 await assert.rejects(call(actors[1],batch),error=>/40001/.test(error.stderr));
 assert.deepEqual(await snapshot(actors[0]),beforeRows);
 const invalid={...batch,p_changes:[testRow('cook-batch-missing','missing-stock','1000000')]};
 await assert.rejects(call(actors[1],invalid),error=>/42501/.test(error.stderr));
 const [buyer,reviewer]=pages;
 await Promise.all(pages.map(page=>page.evaluate(()=>window.__cookAcceptServer())));
 const purchase=async()=>{
  await buyer.keyboard.press('Escape');
  await buyer.goto(base+'#shop');
  await buyer.evaluate(id=>window.__cookAcquire(id),row.data.id);
  const form=buyer.locator('[data-form="ss-acquire"]');
  await form.locator('[name="qty"]').fill('200');
  await form.locator('button.pri').click();
  await buyer.locator('#askYes').click();
  await form.waitFor({state:'hidden'});
  const pending=await buyer.evaluate(()=>window.__cookPending());
  assert.ok(pending.some(change=>change.data.shoppingPurchase?.quantity==='200000000'),'Browser did not stage the acquisition');
  assert.ok(pending.some(change=>change.id===row.id),'Browser did not stage the original line');

 };
 const acquireRows=async()=>(await snapshot(actors[0])).filter(record=>record.data.shoppingPurchase?.sourceId===row.data.id);
 const waitHeld=()=>until(async()=>Number(await sql(null,
  "select count(*) from pg_stat_activity where wait_event='PgSleep' and application_name='mp57-browser-held'"))===1);
 const waitBlocked=rpc=>until(async()=>Number(await sql(null,
  "select count(*) from pg_stat_activity where wait_event_type='Lock' and query like '%select public."+rpc+"(%'"))===1);
 const beforePurchase=await ordinary(reviewer,6);
 await purchase();
 hold.set(actors[0],'mp_sync_items');
 const acquiredFirst=buyer.evaluate(()=>window.__cookRefresh());
 await Promise.race([waitHeld(),acquiredFirst.then(()=>assert.fail(JSON.stringify(calls.at(-1))))]);
 await beforePurchase.evaluate(button=>button.click());
 await waitBlocked('mp_cooking_reconcile');
 await acquiredFirst;
 await reviewer.getByText(/Запаси, меню або покупки змінилися/).waitFor();
 const firstReceipt=(await acquireRows())[0];
 assert.equal(firstReceipt.data.shoppingPurchase.quantity,'200000000');
 assert.equal((await ordinaryRows())[0].data.inventoryNeed,'1300000000');

 await reviewer.evaluate(()=>window.__cookRefresh());
 const beforeReview=await ordinary(reviewer,6);
 await purchase();
 hold.set(actors[1],'mp_cooking_reconcile');
 await beforeReview.evaluate(button=>button.click());
 await waitHeld();
 const recalculatedFirst=buyer.evaluate(()=>window.__cookRefresh());
 await waitBlocked('mp_sync_items');
 await recalculatedFirst;
 await reviewer.waitForFunction(()=>location.hash==='#shop');
 assert.equal((await ordinaryRows())[0].data.inventoryNeed,'1600000000');
 assert.deepEqual(await acquireRows(),[firstReceipt]);
 assert.ok(calls.some(event=>event.actor===actors[0]&&event.name==='mp_sync_items'&&event.result==='40001'));
 await buyer.evaluate(()=>window.__cookAcceptServer());
 await purchase();
 await buyer.evaluate(()=>window.__cookRefresh());
 assert.equal((await acquireRows()).length,2);
 assert.equal((await ordinaryRows())[0].data.inventoryNeed,'1400000000');
 assert.equal((await snapshot(actors[0])).find(record=>record.id===stock.id).revision,stockChange.expected+1);
 const afterPurchaseRace=await ordinaryRows();
 console.log('5.7 purchase versus recalculation: both lock orders tested in Chromium; stale operation rejected, confirmed purchase preserved, fresh purchase uses the recalculated quantity');

 await sql(null,'update public.items set deleted=true where household_id='+quote(house)+" and id='recipes:cook-native-recipe'");
 await assert.rejects(call(actors[0],latest),error=>/42501/.test(error.stderr));
 await sql(null,'update public.items set deleted=false,private=true where household_id='+quote(house)+" and id='recipes:cook-native-recipe'");
 await assert.rejects(call(actors[1],latest),error=>/42501/.test(error.stderr));
 const outsider='10000000-0000-4000-8000-000000000003';
 await assert.rejects(call(outsider,latest),error=>/42501/.test(error.stderr));
 assert.deepEqual(await ordinaryRows(),afterPurchaseRace);
 console.log('5.7 ordinary RPC: stale last row rolls back a multi-row packet; invalid product and exact replay after recipe access revocation are rejected');


}finally{await browser.close()}
