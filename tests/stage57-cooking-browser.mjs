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
    book:{version:1,total:'20',categories:['Сніданки'],ingredients:[{id:'line',name,productId,quantity,unit:'мл',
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
     stock('unknown-stock','Суміш','300000000')]}));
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
   await action('cook-prefs').click();
   await page.locator('[data-form="cook-prefs"] [name="allergens"]').fill('Молоко, арахіс');
   await page.locator('[data-form="cook-prefs"] [name="avoid"]').fill('Молоко');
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
 console.log('5.7 Chromium: desktop and 390 px, exact shortages, combined demand, purchase repeat, menu and offline');
}finally{await browser.close()}
