import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
const base=process.env.MP_TEST_URL||'http://127.0.0.1:18956/',shots=process.env.MP_SCREENSHOTS;
if(shots)await mkdir(shots,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.MP_CHROMIUM||'/usr/bin/chromium',args:['--no-sandbox','--disable-dev-shm-usage']});
try{
 const context=await browser.newContext({viewport:{width:1350,height:950},timezoneId:'Europe/Kyiv',acceptDownloads:true});
 await context.route('**/*',route=>route.request().url().startsWith(base)?route.continue():route.abort());
 await context.addInitScript(()=>{
  if(window.top!==window||localStorage.getItem('miy-prostir-test-v1'))return;
  const date=new Date().toLocaleDateString('sv-SE'),expiry=new Date(Date.now()+86400000*22).toLocaleDateString('sv-SE');
  const recipe=(id,title,quantity)=>({id,title,serves:4,private:false,ingredients:[{name:'Борошно',qty:quantity+' г'}],
   steps:['Змішати'],book:{version:1,ingredients:[{id:'flour-line',name:'Борошно',quantity,unit:'г',productId:'flour'}],steps:[{id:'mix',text:'Змішати'}]}});
  const milkRecipe=recipe('m','Молочна каша','600');
  Object.assign(milkRecipe.book.ingredients[0],{productId:'milk',unit:'мл',name:'Молоко'});
  const store={recipes:[recipe('a','Пиріг','400'),recipe('b','Хліб','250'),milkRecipe],
   people:[{id:'p1',name:'Олена'},{id:'p2',name:'Іван'}],
   menu:[{id:'old-menu',date,meal:'snack',note:'Стара нотатка'}],
   homeItems:[
    {id:'milk',title:'Тестове молоко',private:false,inventory:{unit:'мл',group:'food',moves:[]}},
    {id:'flour',title:'Тестове борошно',private:false,inventory:{unit:'г',group:'food',moves:[
     {id:'opening',lot:'available',kind:'receive',qty:'400000000',date,meta:{expiry}}]}},
    {id:'soup',title:'Готовий суп',private:false,inventory:{unit:'порція',category:'Готові страви',group:'food',moves:[
     {id:'soup-opening',lot:'soup-lot',kind:'receive',qty:'2000000',date,meta:{expiry}}]}}
   ]};
  localStorage.setItem('miy-prostir-test-v1',JSON.stringify(store));
 });
 const page=await context.newPage(),errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 page.setDefaultTimeout(8500);
 const field=(form,key)=>page.locator('[data-form="'+form+'"] [name="'+key+'"]');
 const submit=form=>page.locator('[data-form="'+form+'"] button.pri').first().click();
 const act=(name,kind)=>page.locator('[data-act="'+name+'"]'+(kind?'[data-v="'+kind+'"]':'')).first();
 const confirm=()=>page.locator('#askYes').click();
 const state=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('miy-prostir-test-v1')));
 const byDish=title=>page.locator('.mp-dish').filter({hasText:title});
 await page.goto(base+'#menu');
 await page.locator('[data-menu-id="old-menu"]').waitFor();
 for(const [recipe,count,priority] of [['a','3','2'],['b','4','0']]){
  await act('mp-new').click();
  await field('mp-edit','recipe').selectOption(recipe);
  await field('mp-edit','servings').fill(count);
  await field('mp-edit','priority').selectOption(priority);
  await field('mp-edit','private').uncheck();
  await submit('mp-edit');await confirm();
 }
 assert.equal(await page.locator('.mp-dish').count(),3);
 if(shots)await page.screenshot({path:shots+'/desktop-menu.png'});
 await act('mp-tab','need').click();
 await page.getByText(/Потрібно 550 г.*Бракує 150 г/).waitFor();
 await act('mp-reserve').click();
 await submit('mp-reserve');await confirm();
 let flour=(await state()).homeItems.find(row=>row.id==='flour');
 assert.equal(flour.inventory.moves.filter(move=>move.kind==='reserve').length,2);
 await act('mp-reserve').click();await submit('mp-reserve');
 await page.getByText('Нових підтверджених партій для резерву немає').waitFor();
 await page.keyboard.press('Escape');
 for(let attempt=0;attempt<2;attempt++){await act('mp-shop').click();await submit('mp-shop')}
 assert.equal((await state()).shop.filter(row=>row.inventoryId==='flour').length,1);
 await act('mp-tab','week').click();
 await byDish('Хліб').locator('[data-act="mp-more"]').click();
 await act('mp-cancel').click();await confirm();
 flour=(await state()).homeItems.find(row=>row.id==='flour');
 assert.equal(flour.inventory.moves.filter(move=>move.kind==='release').length,1);
 await byDish('Пиріг').locator('[data-act="mp-more"]').click();
 await act('mp-prep').click();
 await field('mp-prep','action').selectOption('Дістати з морозилки');
 await submit('mp-prep');
 const first=(await state()).menu.find(row=>row.recipeId==='a');
 assert.ok((await state()).tasks.some(row=>row.mealPlanId===first.id));
 await page.goto(base+'#calendar');
 await page.locator('[data-act="mp-edit"][data-id="'+first.id+'"]').first().waitFor();
 await page.goto(base+'#menu');
 await byDish('Пиріг').locator('[data-act="mp-cook"]').click();
 await page.locator('.rc-cooking').waitFor();
 await act('rc-finish').click();
 await field('rc-finish','deduct').check();
 await submit('rc-finish');await confirm();
 await page.locator('.mp-screen').waitFor();
 const finished=(await state()).menu.find(row=>row.id===first.id);
 assert.equal(finished.mealPlan.status,'cooked');
 assert.ok((await state()).homeItems.some(row=>row.id===finished.mealPlan.sessionId&&row.cook.menuId===first.id&&row.cook.completedAt));
 flour=(await state()).homeItems.find(row=>row.id==='flour');
 assert.equal(flour.inventory.moves.filter(move=>move.kind==='consume').length,1);
 await act('mp-new').click();
 await field('mp-edit','stock').selectOption('soup');await field('mp-edit','servings').fill('1');
 await submit('mp-edit');await confirm();
 await byDish('Готовий суп').locator('[data-act="mp-serving"]').click();
 await field('mp-serving','lot').selectOption('soup-lot');await submit('mp-serving');await confirm();
 const soup=(await state()).homeItems.find(row=>row.id==='soup');
 assert.equal(soup.inventory.moves.at(-1).kind,'use');
 assert.equal((await state()).recipes.length,3);
 await act('mp-tab','templates').click();
 await act('mp-template-new').click();await field('mp-template-new','name').fill('Мій тестовий тиждень');
 await submit('mp-template-new');
 await act('mp-template-apply').click();
 const monday=await page.evaluate(()=>MPMealPlans.shift(MPMealPlans.week(new Date().toLocaleDateString('sv-SE')),7));
 await field('mp-template-apply','date').fill(monday);
 await submit('mp-template-apply');await confirm();
 assert.ok((await state()).menu.some(row=>row.date===monday&&row.id.startsWith('menu-template:')));
 await act('mp-new').click();
 await field('mp-edit','recipe').selectOption('m');
 await field('mp-edit','private').uncheck();
 await submit('mp-edit');await confirm();
 await act('mp-tab','need').click();
 await page.getByText(/Тестове молоко/).first().waitFor();
 await act('mp-shop').click();await submit('mp-shop');
 const milkShop=(await state()).shop.find(row=>row.inventoryId==='milk');
 assert.equal(milkShop.inventoryNeed,'600000000');
 await page.goto(base+'#shop');
 await page.locator('[data-act="sbuy"][data-id="'+milkShop.id+'"]').first().click();
 await field('inv-move','qty').fill('400');
 const expiry=await page.evaluate(date=>MPMealPlans.shift(date,2),monday);
 await field('inv-move','expiry').fill(expiry);
 await submit('inv-move');await confirm();
 assert.equal((await state()).shop.find(row=>row.id===milkShop.id).inventoryNeed,'200000000');
 await page.goto(base+'#menu');
 await page.getByText(/Потрібно 600 мл.*Бракує 200 мл/).waitFor();
 await act('mp-reserve').click();await submit('mp-reserve');await confirm();
 const milkDish=(await state()).menu.find(row=>row.recipeId==='m');
 await act('mp-tab','week').click();
 await page.locator('[data-menu-id="'+milkDish.id+'"] [data-act="mp-edit"]').click();
 await field('mp-edit','servings').fill('2');await field('mp-edit','rehold').check();
 await submit('mp-edit');await confirm();
 const milkBalance=async()=>page.evaluate(()=>MPInventory.format(MPInventory.project(
  JSON.parse(localStorage.getItem('miy-prostir-test-v1')).homeItems.find(row=>row.id==='milk').inventory).reserved));
 assert.equal(await milkBalance(),'300');
 await page.locator('[data-menu-id="'+milkDish.id+'"] [data-act="mp-edit"]').click();
 const later=await page.evaluate(date=>MPMealPlans.shift(date,4),monday);
 await field('mp-edit','date').fill(later);await field('mp-edit','rehold').check();
 await submit('mp-edit');await confirm();
 assert.equal(await milkBalance(),'0');
 await act('mp-new').click();await field('mp-edit','title').fill('Гості');
 await field('mp-edit','person').nth(0).check();await field('mp-edit','person').nth(1).check();
 await field('mp-edit','guests').fill('1');await submit('mp-edit');await confirm();
 assert.equal((await state()).menu.find(row=>row.note==='Гості').mealPlan.servings,3);
 assert.equal((await state()).finTx.length,0);
 await page.setViewportSize({width:390,height:844});
 if(shots)await page.screenshot({path:shots+'/mobile-menu.png'});
 await page.evaluate(()=>navigator.serviceWorker.ready);
 await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
 await context.setOffline(true);
 await act('mp-new').click();await field('mp-edit','title').fill('Вечеря офлайн');
 await submit('mp-edit');await confirm();
 const currentMonday=await page.evaluate(()=>MPMealPlans.week(new Date().toLocaleDateString('sv-SE')));
 for (let index=0;index<7;index++){
  const day=await page.evaluate(([date,offset])=>MPMealPlans.shift(date,offset),[currentMonday,index]);
  await act('mp-new').click();
  await field('mp-edit','title').fill('Тестовий день '+(index+1));
  await field('mp-edit','date').fill(day);
  await field('mp-edit','meal').selectOption(['breakfast','second','lunch','afternoon','dinner','snack','other'][index]);
  await submit('mp-edit');await confirm();
 }
 const prior=await state();
 await act('mp-copy').click();
 await field('mp-copy','from').fill(currentMonday);
 await field('mp-copy','to').fill(await page.evaluate(date=>MPMealPlans.shift(date,6),currentMonday));
 await field('mp-copy','target').fill(await page.evaluate(date=>MPMealPlans.shift(date,14),currentMonday));
 await submit('mp-copy');await confirm();
 const copied=await state();
 assert.ok(copied.menu.filter(row=>row.id.startsWith('menu-copy:')).length>=7);
 assert.equal(copied.recipes.length,prior.recipes.length);
 assert.deepEqual(copied.homeItems.filter(row=>row.inventory),prior.homeItems.filter(row=>row.inventory));
 await page.reload();
 await page.locator('.mp-screen').waitFor();
 const offline=await state();
 assert.ok(offline.menu.some(row=>row.note==='Вечеря офлайн'));
 assert.equal(new Set(offline.menu.filter(row=>row.note?.startsWith('Тестовий день')&&!row.id.startsWith('menu-copy:')).map(row=>row.date)).size,7);
 await context.setOffline(false);
 await page.evaluate(()=>document.querySelector('#setBtn').click());
 await page.locator('#mb [data-act="export"]').click();
 await page.locator('#mb [data-act="daily-backup"]').click();
 await field('daily-backup','password').fill('fictional-meal-backup');
 const [download]=await Promise.all([page.waitForEvent('download'),page.locator('[data-form="daily-backup"] button').click()]);
 const bytes=await readFile(await download.path());
 const clean=await browser.newContext();
 await clean.route('**/*',route=>route.request().url().startsWith(base)?route.continue():route.abort());
 const restored=await clean.newPage();await restored.goto(base+'#menu');
 await restored.evaluate(()=>document.querySelector('#setBtn').click());
 await restored.locator('#mb [data-act="export"]').click();
 await restored.locator('#mb [data-act="daily-backup"]').click();
 await restored.locator('[data-form="daily-restore"] [name="file"]').setInputFiles({name:'menu.json',mimeType:'application/json',buffer:bytes});
 await restored.locator('[data-form="daily-restore"] [name="password"]').fill('fictional-meal-backup');
 await restored.locator('[data-form="daily-restore"] button').first().click();await restored.locator('#askYes').click();
 await restored.waitForFunction(id=>JSON.parse(localStorage.getItem('miy-prostir-test-v1'))?.menu?.find(row=>row.id===id)?.mealPlan?.sessionId,first.id);
 const data=await restored.evaluate(()=>JSON.parse(localStorage.getItem('miy-prostir-test-v1')));
 assert.ok(data.templates.some(item=>item.name==='Мій тестовий тиждень'));
 assert.ok(data.homeItems.find(row=>row.id==='flour').inventory.moves.some(move=>move.kind==='reserve'));
 assert.deepEqual(errors,[]);
 console.log('Chromium 5.5: legacy ID, two dishes, combined need, reservation, cancellation, partial shopping, portion change, move, participants, prep/calendar, cooking, prepared serving, template, offline and backup');
}finally{await browser.close()}
