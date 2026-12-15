import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const base=process.env.MP_TEST_URL||'http://127.0.0.1:18977/';
const shots=process.env.MP_SCREENSHOTS;
if(shots)await mkdir(shots,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.MP_CHROMIUM||'/usr/bin/chromium',args:['--no-sandbox']});
const key='miy-prostir-test-v1';
const contextOptions={timezoneId:'Europe/Kyiv'};
async function kitchen(page){
 await page.goto(base+'#supplies');
 const launch=page.locator('[data-act="inv-tab"][data-v="kitchen"]').first();
 const analytics=page.locator('[data-act="food-section"][data-v="analytics"]');
 await launch.or(analytics).first().waitFor();
 if(await launch.count())await launch.click();
 await analytics.click();
 await page.getByRole('heading',{name:'Огляд кухні'}).waitFor();
}
try{
 const context=await browser.newContext({...contextOptions,viewport:{width:1300,height:950}});
 await context.route('**/*',route=>route.request().url().startsWith(base)?route.continue():route.abort());
 await context.addInitScript(key=>{
  if(localStorage.getItem(key))return;
  const current=new Date().toLocaleDateString('sv-SE');
  const expiry=new Date(Date.now()+7*86400000).toLocaleDateString('sv-SE');
  localStorage.setItem(key,JSON.stringify({
   prefs:{cookingSuggestions:{portions:2},pins:['supplies','recipes','menu']},
   homeItems:[{id:'rice',title:'Рис',inventory:{group:'food',unit:'г',category:'Крупи',food:{ingredients:'рис'},
    moves:[{id:'opening',lot:'initial',kind:'opening',qty:'400000000',date:current,meta:{expiry}}]}},
    {id:'tea',title:'Тестовий чай',inventory:{group:'food',unit:'г',moves:[
     {id:'tea-opening',lot:'tea-initial',kind:'opening',qty:'10000000',date:current,meta:{expiry:current}}
    ]}}],
   finSet:[{id:'main',cur:'UAH',onboarded:true}],finAccounts:[{id:'wallet',name:'Тестовий гаманець',cur:'UAH',shared:true,init:250000,type:'cash',isDefault:true}]
  }));
 },key);
 const page=await context.newPage(),errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 page.setDefaultTimeout(8500);
 const state=()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)),key);
 const action=(name,value)=>page.locator('[data-act="'+name+'"]'+(value?'[data-v="'+value+'"]':'')).first();
 const form=name=>page.locator('[data-form="'+name+'"]');
 const field=(name,key)=>form(name).locator('[name="'+key+'"]');
 const submit=name=>form(name).locator('button.pri').click();
 const confirm=()=>page.locator('#askYes').click();
 await page.goto(base+'#recipes');
 await action('ri-open').click();
 const recipeSource='Тестова каша\nПорцій: 2\nІнгредієнти\nРис — 600 г\nПриготування\n1. Зварити';
 await field('ri-text','raw').fill(recipeSource);
 await submit('ri-text');
 await field('ri-review','reviewed').check();
 await submit('ri-review');
 await field('rc-editor','title').fill('Тестова каша');
 await field('rc-editor','serves').fill('2');
 assert.equal(await field('rc-editor','smin').first().inputValue(),'');
 await field('rc-editor','iqty').first().fill('600');
 await field('rc-editor','iunit').first().fill('г');
 await field('rc-editor','iproduct').first().selectOption('rice');
 await field('rc-editor','private').uncheck();
 await submit('rc-editor');
 await page.waitForFunction(key=>JSON.parse(localStorage.getItem(key))?.recipes?.length===1,key).catch(async error=>{
  throw new Error((await page.locator('#mb').innerText())+'\n'+(await page.locator('body').innerText()).slice(-300),{cause:error});
 });
 const recipe=(await state()).recipes.find(row=>row.title==='Тестова каша');
 assert.equal(recipe.book.ingredients[0].productId,'rice');
 assert.equal((await state()).prefs.recipeImportSources[recipe.id][0].original,recipeSource);
 await page.goto(base+'#cooking');
 await page.getByRole('navigation',{name:'Режими підбору'}).getByRole('button',{name:'Усі рецепти'}).click();
 await page.getByText(/Бракує: Рис · 200 г/).waitFor();
 await action('cook-menu').click();
 await field('mp-edit','private').uncheck();
 await submit('mp-edit');await confirm();
 await page.waitForFunction(()=>location.hash==='#menu');
 await action('mp-tab','need').click();
 for(let i=0;i<2;i++){await action('mp-shop').click();await submit('mp-shop')}
 const [need]= (await state()).shop.filter(row=>row.inventoryId==='rice');
 assert.equal(need.inventoryNeed,'200000000');
 assert.equal((await state()).shop.filter(row=>row.inventoryId==='rice').length,1);
 await page.goto(base+'#shop');
 await action('ss-tab','store').click();
 await page.locator('[data-act="ss-details"][data-id="'+need.id+'"]').click();
 await action('ss-acquire').click();
 await field('ss-acquire','qty').fill('200');
 await field('ss-acquire','cost').fill('20');
 await submit('ss-acquire');await confirm();
 const purchase=(await state()).shop.find(row=>row.shoppingPurchase?.sourceId===need.id);
 assert.equal(purchase.shoppingPurchase.quantity,'200000000');
 assert.equal((await state()).homeItems.find(row=>row.id==='rice').inventory.moves.length,1);
 await action('ss-tab','receipts').click();
 await action('ss-receipt-new').click();
 await form('ss-receipt').locator('[name="rows"][value="'+purchase.id+'"]').check();
 await field('ss-receipt','store').fill('Тестовий магазин');
 await submit('ss-receipt');await confirm();
 for(let i=0;i<2;i++){
  await page.locator('[data-act="ss-stock-receive"][data-id="'+purchase.id+'"]').click();
  await field('inv-move','qty').fill('100');
  await field('inv-move','expiry').fill(new Date(Date.now()+7*86400000).toLocaleDateString('sv-SE',{timeZone:'Europe/Kyiv'}));
  await submit('inv-move');await confirm();
  if(i===0){
   await kitchen(page);
   const from=await field('kitchen-analysis','start').inputValue();
   const to=await field('kitchen-analysis','end').inputValue();
   await field('kitchen-analysis','start').fill('2099-01-01');
   await field('kitchen-analysis','end').fill('2099-01-31');
   await submit('kitchen-analysis');
   await page.getByText('Підтверджені придбання · 0',{exact:true}).waitFor();
   await page.getByText('Є неоприбуткований залишок зараз · 1',{exact:true}).waitFor();
   await field('kitchen-analysis','start').fill(from);
   await field('kitchen-analysis','end').fill(to);
   await submit('kitchen-analysis');
   await action('kitchen-source','shop').click();
   await action('ss-tab','receipts').click();
  }
 }
 assert.equal((await state()).shop.find(row=>row.id===purchase.id).shoppingReceipts.length,2);
 await kitchen(page);
 await page.getByText('Підтверджені придбання · 1',{exact:true}).waitFor();
 await page.getByText('Є неоприбуткований залишок зараз · 0',{exact:true}).waitFor();
 await page.locator('.home-panel').filter({has:page.getByRole('heading',{name:'Проведені витрати на продукти'})}).getByText('Даних немає').first().waitFor();
 await action('kitchen-source','shop').click();
 await action('ss-tab','receipts').click();
 await page.locator('[data-act="ss-finance"][data-id="'+purchase.id+'"]').click();
 await page.locator('#txForm button.pri').click();
 await page.locator('#modal').waitFor({state:'hidden'});
 assert.equal((await state()).finTx.filter(row=>row.shopIds?.includes(purchase.id)).length,1);
 await kitchen(page);
 await page.getByText(/Сплачено 20.00 UAH/).waitFor();
 await action('kitchen-source','menu').click();
 await action('mp-tab','week').click();
 await action('mp-cook').click();
 await action('rc-finish').click();
 await field('rc-finish','deduct').check();
 await submit('rc-finish');await confirm();
 await page.locator('.mp-screen').waitFor();
 assert.equal((await state()).menu[0].mealPlan.status,'cooked');
 const stock=(await state()).homeItems.find(row=>row.id==='rice').inventory;
 assert.equal(stock.moves.filter(move=>['use','consume'].includes(move.kind)).reduce((total,move)=>total+BigInt(move.qty),0n),600000000n);
 await page.goto(base+'#family');
 await page.locator('#app a[href="#shop"]').first().click();
 await page.waitForFunction(()=>location.hash==='#shop');
 await page.goto(base+'#today');
 await page.locator('.stage-favourites a[href="#supplies"]').click();
 await page.waitForFunction(()=>location.hash==='#supplies');
 await kitchen(page);
 await action('food-section','all').click();
 const tea=page.locator('.kitchen-lot').filter({hasText:'Тестовий чай'});
 await tea.locator('summary').click();
 await tea.locator('[data-act="food-calendar"]').click();await confirm();
 assert.equal((await state()).events.filter(event=>event.foodStockId==='tea'&&event.foodLotId==='tea-initial').length,1);
 await page.locator('#bellBtn').click();
 const reminder=page.locator('#mb article').filter({hasText:'Перевірити продукт · Тестовий чай'});
 await reminder.locator('[data-act="reminder-open"]').click();
 await page.locator('#mb').getByText(/Контрольна дата партії/).waitFor();
 await page.keyboard.press('Escape');
 await page.locator('#q').fill('Тестова каша');
 await page.locator('#sres [data-act="stage-search-open"]').filter({hasText:'Тестова каша'}).first().click();
 await page.waitForFunction(()=>location.hash==='#recipes');
 await page.getByRole('heading',{name:'Тестова каша',exact:true}).first().waitFor();
 await kitchen(page);
 await page.getByText('Приготовано · 1',{exact:true}).waitFor();
 await page.getByText(/Використано 600 г/).waitFor();
 if(shots)await page.screenshot({path:shots+'/desktop-kitchen-analysis.png',fullPage:true});
 const final=await state();
 await page.waitForFunction(()=>navigator.serviceWorker.controller);
 await context.setOffline(true);
 await page.reload();
 await kitchen(page);
 await page.getByText('Приготовано · 1',{exact:true}).waitFor();
 await context.setOffline(false);
 assert.deepEqual((await state()).homeItems,final.homeItems);
 await page.evaluate(()=>document.querySelector('#setBtn').click());
 await page.locator('#mb [data-act="export"]').click();
 await page.locator('#mb [data-act="daily-backup"]').click();
 const passphrase='synthetic-kitchen-58-passphrase';
 await field('daily-backup','password').fill(passphrase);
 const [download]=await Promise.all([page.waitForEvent('download'),form('daily-backup').locator('button').click()]);
 const bytes=await readFile(await download.path());
 assert.ok(!bytes.includes(Buffer.from(recipeSource)));
 const clean=await browser.newContext(contextOptions);
 await clean.route('**/*',route=>route.request().url().startsWith(base)?route.continue():route.abort());
 const restored=await clean.newPage();
 await restored.goto(base+'#supplies');
 await restored.evaluate(()=>document.querySelector('#setBtn').click());
 await restored.locator('#mb [data-act="export"]').click();
 await restored.locator('#mb [data-act="daily-backup"]').click();
 const restore=restored.locator('[data-form="daily-restore"]');
 await restore.locator('[name="file"]').setInputFiles({name:'kitchen.json',mimeType:'application/json',buffer:bytes});
 await restore.locator('[name="password"]').fill(passphrase);
 await restore.locator('button').first().click();
 await restored.locator('#askYes').click();
 await restored.locator('#modal').waitFor({state:'hidden'});
 await kitchen(restored);
 await restored.getByText('Приготовано · 1',{exact:true}).waitFor();
 await restored.getByText(/Сплачено 20.00 UAH/).waitFor();
 const recovered=await restored.evaluate(key=>JSON.parse(localStorage.getItem(key)),key);
 assert.deepEqual(recovered.homeItems,final.homeItems);
 assert.deepEqual(recovered.menu,final.menu);
 assert.equal(recovered.recipes.find(row=>row.id===recipe.id).book.ingredients[0].productId,'rice');
 await clean.close();
 assert.deepEqual(errors,[]);
 await context.close();
 for(const width of [390,320]){
  const mobile=await browser.newContext({...contextOptions,viewport:{width,height:844}});
  await mobile.route('**/*',route=>route.request().url().startsWith(base)?route.continue():route.abort());
  await mobile.addInitScript(([key,data])=>{if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify(data))},[key,final]);
  const view=await mobile.newPage();
  await kitchen(view);
  assert.ok(await view.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'overflow at '+width);
  if(shots&&width===390)await view.screenshot({path:shots+'/mobile-kitchen-analysis.png',fullPage:true});
  await mobile.close();
 }
 console.log('5.8 Chromium: import → recommendation → menu → repeatable demand → acquisition → partial receipts → cooking → analytics, offline reload, encrypted restore and 390/320 px');
}finally{await browser.close()}
