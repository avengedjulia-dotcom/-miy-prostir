import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const base=process.env.MP_TEST_URL||'http://127.0.0.1:18977/';
const shots=process.env.MP_SCREENSHOTS;
if(shots)await mkdir(shots,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.MP_CHROMIUM||'/usr/bin/chromium',args:['--no-sandbox']});
try{
 for(const viewport of [{width:1300,height:950},{width:390,height:844},{width:320,height:740}]){
  const context=await browser.newContext({viewport,acceptDownloads:true,timezoneId:'Europe/Kyiv'});
  await context.route('**/*',route=>route.request().url().startsWith(base)?route.continue():route.abort());
  await context.addInitScript(()=>{
   if(localStorage.getItem('miy-prostir-test-v1'))return;
   const date=new Date().toLocaleDateString('sv-SE'),expiry=new Date(Date.now()+172800000).toLocaleDateString('sv-SE');
   const recipe=(id,title,quantity,productId='milk',name='Молоко')=>({id,title,serves:4,
    book:{version:1,total:id==='pancakes'?'10':'20',categories:['Сніданки'],ingredients:[{id:'line',name,productId,quantity,unit:'мл',
     substitutes:productId==='milk'?['Йогурт']:[]}],steps:[{id:'step',text:'Змішати'}]}});
   const stock=(id,title,amount,food)=>({id,title,inventory:{unit:'мл',group:'food',food,moves:[
    {id:'opening',lot:'lot',kind:'receive',qty:amount,date,meta:{expiry}}]}});
   localStorage.setItem('miy-prostir-test-v1',JSON.stringify({prefs:{cookingSuggestions:{portions:4}},
    recipes:[recipe('porridge','Молочна каша','600'),recipe('pancakes','Млинці','200'),
     recipe('sauce','Соус','100','sauce-stock','Суміш для соусу'),
     recipe('traces','Крекер','100','trace-stock','Суміш для крекера'),
     recipe('unknown','Десерт','100','unknown-stock','Суміш для десерту')],
    homeItems:[stock('milk','Молоко','400000000',{ingredients:'молоко'}),stock('yogurt','Йогурт','700000000',{ingredients:'соєва основа'}),
     stock('sauce-stock','Соус','300000000',{ingredients:'вода, арахіс'}),stock('trace-stock','Крекер','300000000',{ingredients:'борошно',traces:'арахіс'}),
     stock('unknown-stock','Суміш','300000000'),stock('oat-stock','Вівсяний напій','100000000',{ingredients:'овес, вода'})]}));
  });
  const page=await context.newPage(),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.setDefaultTimeout(8500);
  const state=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('miy-prostir-test-v1')));
  const action=(name,id)=>page.locator('[data-act="'+name+'"]'+(id?'[data-id="'+id+'"]':'')).first();
  await page.goto(base+'#cooking');
  await page.getByRole('heading',{name:'Що приготувати'}).first().waitFor();
  const tabs=page.getByRole('navigation',{name:'Режими підбору'});
  await page.getByRole('heading',{name:'Млинці',exact:true}).waitFor();
  assert.equal(await page.getByRole('heading',{name:'Десерт',exact:true}).count(),0);
  await tabs.getByRole('button',{name:'Майже готово'}).click();
  await page.getByRole('heading',{name:'Молочна каша',exact:true}).waitFor();
  await tabs.getByRole('button',{name:'Використати першими'}).click();
  await page.getByRole('heading',{name:'Млинці',exact:true}).waitFor();
  await tabs.getByRole('button',{name:'Усі рецепти'}).click();
  const card=page.locator('.cook-result').filter({has:page.getByRole('heading',{name:'Молочна каша'})});
  await card.getByText(/Бракує.*200 мл/).waitFor();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if(viewport.width===320){await context.close();continue}
  if(shots){
   await page.evaluate(()=>window.scrollTo(0,0));
   await page.screenshot({animations:'disabled',path:shots+(viewport.width===390?'/mobile-cooking.png':'/desktop-cooking.png')});
  }
  await action('cook-select','porridge').click();
  await action('cook-select','pancakes').click();
  await action('cook-combine').click();
  await page.locator('#mb').getByText(/бракує 400 мл/i).waitFor();
  await page.keyboard.press('Escape');
  await action('cook-buy','porridge').click();
  await page.locator('[data-form="cook-buy-preview"] button.pri').click();
  await page.locator('#mb').getByText(/Залишилося придбати: 200 мл/).waitFor();
  if(shots&&viewport.width===390)await page.screenshot({animations:'disabled',path:shots+'/mobile-cooking-purchase.png'});
  await page.locator('[data-form="cook-buy-confirm"] button.pri').click();
  await page.waitForFunction(()=>location.hash==='#shop');
  assert.equal((await state()).shop.filter(row=>row.inventoryId==='milk').length,1);
  await page.goto(base+'#cooking');
  await tabs.getByRole('button',{name:'Усі рецепти'}).click();
  await action('cook-buy','porridge').click();
  await page.locator('[data-form="cook-buy-preview"] button.pri').click();
  await page.locator('#mb').getByText(/Попередня потреба: 200 мл.*200 мл → 200 мл/).waitFor();
  await page.locator('[data-form="cook-buy-confirm"] button.pri').click();
  assert.equal((await state()).shop.filter(row=>row.inventoryId==='milk').length,1);
  await page.keyboard.press('Escape');
  if(viewport.width>390){
   const source=(await state()).shop.find(row=>row.inventoryId==='milk').id;
   for(const [portions,quantity] of [[6,500],[3,50],[4,200]]){
    await action('cook-portions').click();
    await page.locator('[data-form="cook-portions"] [name="portions"]').fill(String(portions));
    await page.locator('[data-form="cook-portions"] button.pri').click();
    await action('cook-buy','porridge').click();
    await page.locator('[data-form="cook-buy-preview"] button.pri').click();
    await page.locator('#mb').getByText(new RegExp('Залишилося придбати: '+quantity+' мл')).waitFor();
    await page.locator('[data-form="cook-buy-confirm"] button.pri').click();
    await page.waitForFunction(()=>location.hash==='#shop');
    assert.deepEqual((await state()).shop.filter(row=>row.inventoryId==='milk').map(row=>[row.id,row.qty]),[[source,quantity+' мл']]);
    await page.goto(base+'#cooking');
    await tabs.getByRole('button',{name:'Усі рецепти'}).click();
   }
  }
  if(viewport.width>390){
   const source=(await state()).shop.find(row=>row.inventoryId==='milk').id;
   const pick=async(id,amount='0,6',unit='л')=>{
    await action('cook-options','porridge').click();
    const form=page.locator('[data-form="cook-options"]');
    await form.locator('[name="choice:line"]').selectOption(id);
    if(id){
     await form.locator('[name="manual:line"]').check();
     await form.locator('[name="choice-qty:line"]').fill(amount);
     await form.locator('[name="choice-unit:line"]').fill(unit);
    }
    await form.locator('button.pri').click();
    await page.keyboard.press('Escape');
   };
   const preview=async()=>{
    await action('cook-buy','porridge').click();
    await page.locator('[data-form="cook-buy-preview"] button.pri').click();
   };
   const confirm=()=>page.locator('[data-form="cook-buy-confirm"] button.pri').click();
   const returnToCooking=async()=>{
    await page.goto(base+'#cooking');
    await tabs.getByRole('button',{name:'Усі рецепти'}).click();
   };
   const before=await state();
   const original=structuredClone(before.recipes.find(row=>row.id==='porridge'));
   await pick('oat-stock');
   await preview();
   await page.locator('#mb').getByText(/200 мл → 0 мл/).waitFor();
   await page.locator('#mb').getByText(/Залишилося придбати: 500 мл/).waitFor();
   if(shots)await page.screenshot({animations:'disabled',path:shots+'/desktop-cooking-replacement.png'});
   await page.keyboard.press('Escape');
   assert.deepEqual((await state()).shop,before.shop);
   await preview();
   await confirm();
   await page.waitForFunction(()=>location.hash==='#shop');
   const replaced=(await state()).shop;
   const replacement=replaced.find(row=>row.inventoryId==='oat-stock');
   assert.equal(replacement.inventoryNeed,'500000000');
   assert.equal(replaced.find(row=>row.id===source).inventoryNeed,'0');
   await returnToCooking();
   await pick('oat-stock');
   await preview();
   await confirm();
   assert.deepEqual((await state()).shop,replaced);
   await page.keyboard.press('Escape');
   await action('cook-portions').click();
   await page.locator('[data-form="cook-portions"] [name="portions"]').fill('6');
   await page.locator('[data-form="cook-portions"] button.pri').click();
   await preview();
   await page.locator('#mb').getByText(/Залишилося придбати: 800 мл/).waitFor();
   await page.keyboard.press('Escape');
   await action('cook-menu','porridge').click();
   const planForm=page.locator('[data-form="mp-edit"]');
   const mealDate=await planForm.locator('[name="date"]').inputValue();
   await planForm.locator('[name="date"]').fill(new Date(Date.parse(mealDate)+86400000).toISOString().slice(0,10));
   await planForm.locator('button.pri').click();
   await page.locator('#askYes').click();
   await page.waitForFunction(()=>location.hash==='#menu');
   const saved=(await state()).menu.find(row=>row.recipeId==='porridge');
   assert.equal(saved.mealPlan.servings,6);
   assert.deepEqual(saved.mealPlan.choices.line,{productId:'oat-stock',amount:'0,9',unit:'л'});
   await page.reload();
   await page.locator('[data-menu-id="'+saved.id+'"] [data-act="mp-edit"]').click();
   assert.equal(await page.locator('[data-form="mp-edit"] [name="servings"]').inputValue(),'6');
   assert.deepEqual((await state()).recipes.find(row=>row.id==='porridge'),original);
   await page.keyboard.press('Escape');
   await returnToCooking();
   await pick('');
   await action('cook-portions').click();
   await page.locator('[data-form="cook-portions"] [name="portions"]').fill('4');
   await page.locator('[data-form="cook-portions"] button.pri').click();
   await preview();
   await confirm();
   await page.waitForFunction(()=>location.hash==='#shop');
   assert.equal((await state()).shop.find(row=>row.id===source).inventoryNeed,'200000000');
   assert.equal((await state()).shop.find(row=>row.id===replacement.id).inventoryNeed,'0');
   await returnToCooking();
   await action('cook-buy','porridge').click();
   await page.locator('[data-form="cook-buy-preview"] [name="cancel"]').check();
   await page.locator('[data-form="cook-buy-preview"] button.pri').click();
   await page.locator('#mb').getByText(/200 мл → 0 мл/).waitFor();
   await page.locator('[data-form="cook-buy-confirm"] button.pri').click();
   await page.waitForFunction(()=>location.hash==='#shop');
   const cancelled=(await state()).shop.find(row=>row.id===source);
   assert.equal(cancelled.inventoryNeed,'0');
   assert.equal(cancelled.cookingClosed,true);
   await page.goto(base+'#cooking');
   await tabs.getByRole('button',{name:'Усі рецепти'}).click();
   await page.evaluate(source=>{
    const key='miy-prostir-test-v1',data=JSON.parse(localStorage.getItem(key));
    const line=data.shop.find(row=>row.id===source),recipeSource=Object.keys(line.shoppingSources)[0];
    line.shoppingSources[recipeSource].amount='200000000';
    line.shoppingSources.other={key:'other',kind:'meal-plan',productId:'milk',amount:'120000000'};
    Object.assign(line,{list:'all',inventoryNeed:'370000000',qty:'370 мл',cookingClosed:false});
    data.shop.push({id:'synthetic-buy',name:'Молоко',inventoryId:'milk',qty:'50 мл',list:'bought',
     shoppingReceiptId:'synthetic-receipt',shoppingPurchase:{id:'synthetic-acquisition',sourceId:source,quantity:'50000000',
      cover:'50000000',deferred:true},shoppingReceipts:[{id:'synthetic-stock-movement',quantity:'20000000'}]});
    localStorage.setItem(key,JSON.stringify(data));
   },source);
   await page.reload();
   await tabs.getByRole('button',{name:'Усі рецепти'}).click();
   const partial=await state(),acquired=partial.shop.find(row=>row.id==='synthetic-buy');
   await pick('oat-stock');
   await preview();
   await page.locator('#mb').getByText(/Уже придбано: 50 мл.*370 мл → 220 мл/).waitFor();
   await page.locator('#mb').getByText(/Ручна кількість · 100 мл/).waitFor();
   await page.locator('#mb').getByText(/Інша страва з меню · 120 мл/).waitFor();
   await confirm();
   await page.waitForFunction(()=>location.hash==='#shop');
   const reconciled=await state();
   assert.deepEqual(reconciled.shop.find(row=>row.id===acquired.id),acquired);
   assert.deepEqual(reconciled.homeItems,partial.homeItems);
   assert.equal(reconciled.shop.find(row=>row.id===source).inventoryNeed,'220000000');
   assert.equal(reconciled.shop.find(row=>row.id===source).cookingCredits[acquired.id][0].quantity,'50000000');
   await returnToCooking();
   await pick('');
  }
  await action('cook-menu','pancakes').click();
  assert.equal(await page.locator('[data-form="mp-edit"] [name="servings"]').inputValue(),'4');
  await page.locator('[data-form="mp-edit"] button.pri').click();
  await page.locator('#askYes').click();
  await page.waitForFunction(()=>location.hash==='#menu');
  assert.equal((await state()).menu.find(row=>row.recipeId==='pancakes').mealPlan.servings,4);
  await page.goto(base+'#cooking');
  await tabs.getByRole('button',{name:'Усі рецепти'}).click();
  await card.getByText(/Бракує.*400 мл/).waitFor();
  await page.waitForFunction(()=>navigator.serviceWorker.controller);
  await context.setOffline(true);
  await page.reload();
  await tabs.getByRole('button',{name:'Усі рецепти'}).click();
  await card.getByText(/Бракує.*400 мл/).waitFor();
  await context.setOffline(false);
  if(viewport.width>390){
   const filters=page.locator('[data-form="cook-filters"]');
   await filters.locator('[name="sort"]').selectOption('time');
   await filters.locator('button.pri').click();
   assert.equal(await page.locator('.cook-result h3').first().innerText(),'Млинці');
   await tabs.getByRole('button',{name:'Майже готово'}).click();
   await card.waitFor();
   await filters.locator('[name="buy"]').uncheck();
   await filters.locator('button.pri').click();
   assert.equal(await card.count(),0);
   await filters.locator('[name="buy"]').check();
   await filters.locator('button.pri').click();
   await tabs.getByRole('button',{name:'Усі рецепти'}).click();
   await action('cook-prefs').click();
   await page.locator('[data-form="cook-prefs"] [name="avoid"]').fill('Молоко');
   await page.locator('[data-form="cook-prefs"] [name="hidden"][value="unknown"]').check();
   await page.locator('[data-form="cook-prefs"] button.pri').click();
   await card.getByText(/Уподобання: Молоко/).waitFor();
   await page.getByText(/Рецепт виключено з рекомендацій/).waitFor();
   assert.equal(await card.getByText(/Містить виключений алерген/).count(),0);
   await action('cook-prefs').click();
   await page.locator('[data-form="cook-prefs"] [name="allergens"]').fill('Молоко, арахіс');
   await page.locator('[data-form="cook-prefs"] button.pri').click();
   await card.getByText(/Уподобання: Молоко/).waitFor();
   await card.getByText(/Містить виключений алерген/).waitFor();
   const byTitle=title=>page.locator('.cook-result').filter({has:page.getByRole('heading',{name:title,exact:true})});
   await byTitle('Соус').getByText(/Містить виключений алерген/).waitFor();
   await byTitle('Крекер').getByText(/Може містити сліди алергену/).waitFor();
   await byTitle('Десерт').getByText(/Склад потребує перевірки/).waitFor();
   await tabs.getByRole('button',{name:'Використати першими'}).click();
   assert.equal(await card.count(),0);
   await tabs.getByRole('button',{name:'Усі рецепти'}).click();
   await action('cook-options','porridge').click();
   await page.locator('[data-form="cook-options"] [name="choice:line"]').selectOption('yogurt');
   await page.locator('[data-form="cook-options"] [name="choice-qty:line"]').fill('0,6');
   await page.locator('[data-form="cook-options"] [name="choice-unit:line"]').fill('л');
   await page.locator('[data-form="cook-options"] button.pri').click();
   await page.locator('#mb').getByText(/Йогурт.*0,6.*л.*Є вдома/).waitFor();
   await page.locator('[data-form="cook-options"] [name="choice:line"]').selectOption('sauce-stock');
   await page.locator('[data-form="cook-options"] [name="manual:line"]').check();
   await page.locator('[data-form="cook-options"] [name="choice-qty:line"]').fill('100');
   await page.locator('[data-form="cook-options"] [name="choice-unit:line"]').fill('мл');
   await page.locator('[data-form="cook-options"] button.pri').click();
   await page.locator('#mb').getByText(/Соус.*100 мл|Соус.*100.*мл/).waitFor();
   await page.keyboard.press('Escape');
   await card.getByText(/Соус.*Містить виключений алерген/).waitFor();
   assert.equal(await card.locator('[data-act="cook-menu"]').count(),0);
   for(const [product,warning] of [['trace-stock','Може містити сліди алергену'],['unknown-stock','Склад потребує перевірки']]){
    await action('cook-options','porridge').click();
    const options=page.locator('[data-form="cook-options"]');
    await options.locator('[name="choice:line"]').selectOption(product);
    await options.locator('[name="manual:line"]').check();
    await options.locator('[name="choice-qty:line"]').fill('100');
    await options.locator('[name="choice-unit:line"]').fill('мл');
    await options.locator('button.pri').click();
    await page.keyboard.press('Escape');
    await card.getByText(new RegExp(warning)).waitFor();
    if(shots&&product==='trace-stock')await page.screenshot({animations:'disabled',path:shots+'/desktop-cooking-allergens.png'});
   }
   await action('cook-options','porridge').click();
   await page.locator('[data-form="cook-options"] [name="choice:line"]').selectOption('');
   await page.locator('[data-form="cook-options"] button.pri').click();
   await page.keyboard.press('Escape');
   await page.evaluate(()=>document.querySelector('#setBtn').click());
   await page.locator('#mb [data-act="export"]').click();
   await page.locator('#mb [data-act="daily-backup"]').click();
   await page.locator('[data-form="daily-backup"] [name="password"]').fill('fixture-cooking-passphrase');
   const [download]=await Promise.all([page.waitForEvent('download'),page.locator('[data-form="daily-backup"] button').click()]);
   const bytes=await readFile(await download.path());
   assert.ok(!bytes.includes(Buffer.from('Молоко')));
   const clean=await browser.newContext();
   try{
    await clean.route('**/*',route=>route.request().url().startsWith(base)?route.continue():route.abort());
    const restored=await clean.newPage();
    await restored.goto(base+'#cooking');
    await restored.evaluate(()=>document.querySelector('#setBtn').click());
    await restored.locator('#mb [data-act="export"]').click();
    await restored.locator('#mb [data-act="daily-backup"]').click();
    await restored.locator('[data-form="daily-restore"] [name="file"]').setInputFiles({name:'cooking.json',mimeType:'application/json',buffer:bytes});
    await restored.locator('[data-form="daily-restore"] [name="password"]').fill('fixture-cooking-passphrase');
    await restored.locator('[data-form="daily-restore"] button').first().click();
    await restored.locator('#askYes').click();
    await restored.locator('#modal').waitFor({state:'hidden'});
    await restored.getByRole('navigation',{name:'Режими підбору'}).getByRole('button',{name:'Усі рецепти'}).click();
    await restored.getByText(/Уподобання: Молоко/).first().waitFor();
    const recovered=await restored.evaluate(()=>JSON.parse(localStorage.getItem('miy-prostir-test-v1')));
    assert.equal(recovered.prefs.cookingSuggestions.avoid,'Молоко');
    assert.equal(recovered.prefs.cookingSuggestions.allergens,'Молоко, арахіс');
    assert.ok(recovered.recipes.some(row=>row.id==='porridge'));
    assert.ok(recovered.homeItems.some(row=>row.id==='milk'));
   }finally{await clean.close()}
  }
  assert.deepEqual(errors,[]);
  await context.close();
 }
 console.log('5.7 Chromium: desktop, 390/320 px, purchase replacement and partial history, manual units in menu, allergen warnings, offline reload and encrypted restore');
}finally{await browser.close()}
