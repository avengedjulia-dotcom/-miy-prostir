import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
const base=process.env.MP_TEST_URL||'http://127.0.0.1:18952/';
const shots=process.env.MP_SCREENSHOTS;
if(shots)await mkdir(shots,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.MP_CHROMIUM||'/usr/bin/chromium',args:['--no-sandbox','--disable-dev-shm-usage']});
try{
 const ctx=await browser.newContext({viewport:{width:1350,height:950},timezoneId:'Europe/Kyiv',acceptDownloads:true});
 await ctx.route('**/*',route=>route.request().url().startsWith(base)?route.continue():route.abort());
 await ctx.addInitScript(()=>{
  if(window.top!==window||localStorage.getItem('miy-prostir-test-v1'))return;
  const date=new Date().toLocaleDateString('sv-SE');
  localStorage.setItem('miy-prostir-test-v1',JSON.stringify({homeItems:[
   {id:'home',homeType:'space',title:'Тестовий дім'},{id:'room',homeType:'room',spaceId:'home',title:'Кухня'},
   ...[['fridge','Холодильник'],['freezer','Морозильна камера'],['pantry','Комора']].map(([id,title])=>({id,title,category:title,homeType:'place',roomId:'room'})),
   {id:'existing',title:'Тестове борошно',private:false,inventory:{group:'food',unit:'г',moves:[{
    id:'old',lot:'old',kind:'receive',qty:'1000000000',date,meta:{place:'pantry',date,cost:'40',currency:'UAH'}
   }]}}
  ]}));
 });
 const page=await ctx.newPage(),errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 page.setDefaultTimeout(8500);
 const field=(name,key)=>page.locator('[data-form="'+name+'"] [name="'+key+'"]');
 const submit=name=>page.locator('[data-form="'+name+'"] button.pri').first().click();
 const action=(name,kind)=>page.locator('[data-act="'+name+'"]'+(kind?'[data-v="'+kind+'"]':'')).first();
 const confirm=()=>page.locator('#askYes').click();
 const storage=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('miy-prostir-test-v1')));
 await page.goto(base+'#supplies');
 await action('inv-tab','kitchen').click();
 await action('food-new').click();
 await field('food-quick','title').fill('Тестова рикота');
 await field('food-quick','category').selectOption('Сири');
 await field('food-quick','qty').fill('750');
 await field('food-quick','unit').selectOption('г');
 await field('food-quick','place').selectOption('fridge');
 const future=await page.evaluate(()=>MPFood.plus(new Date().toLocaleDateString('sv-SE'),10));
 await field('food-quick','expiry').fill(future);
 await submit('food-quick');await confirm();
 const ricotta=()=>page.locator('.kitchen-lot').filter({hasText:'Тестова рикота'});
 await ricotta().locator('summary').click();
 await ricotta().locator('[data-act="food-lot"][data-v="open"]').click();
 await field('food-lot','qty').fill('250');
 await field('food-lot','days').fill('3');
 await submit('food-lot');await confirm();
 assert.equal(await ricotta().count(),2);
 const opened=ricotta().filter({hasText:/250 г|100 г|50 г/});
 assert.match(await opened.innerText(),/250 г/);
 assert.match(await opened.innerText(),new RegExp(future));
 if(shots)await page.screenshot({path:shots+'/desktop-kitchen.png'});
 await page.setViewportSize({width:390,height:844});
 await action('food-section','open').click();
 await opened.locator('[data-act="food-inv-move"][data-v="use"]').click();
 await field('inv-move','qty').fill('150');
 if(shots)await page.screenshot({path:shots+'/mobile-use.png'});
 await page.evaluate(()=>navigator.serviceWorker.ready);
 await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
 await ctx.setOffline(true);
 await submit('inv-move');await confirm();
 await action('food-section','pantry').click();
 const flour=page.locator('.kitchen-lot').filter({hasText:'Тестове борошно'});
 await flour.locator('summary').click();
 await flour.locator('[data-act="food-lot"][data-v="freeze"]').click();
 await field('food-lot','qty').fill('600');
 await field('food-lot','place').selectOption('freezer');
 await submit('food-lot');await confirm();
 await page.reload();
 await page.locator('.inv-space').waitFor();
 const current=(await storage()).homeItems.filter(row=>row.inventory);
 const balances=await page.evaluate(rows=>rows.map(row=>[row.id,[...MPInventory.project(row.inventory).lots.values()]
  .filter(lot=>lot.actual).map(lot=>[MPInventory.format(lot.actual),lot.food?.state||'sealed'])]),current);
 assert.deepEqual(balances.find(row=>row[0]==='existing')[1],[['400','sealed'],['600','frozen']]);
 assert.deepEqual(balances.find(row=>row[0]!=='existing')[1],[['500','sealed'],['100','open']]);
 const finance=(await storage()).finTx;
 await action('inv-tab','kitchen').click();
 await action('food-section','open').click();
 await opened.locator('[data-act="food-inv-move"][data-v="discard"]').click();
 await field('inv-move','qty').fill('50');
 await field('inv-move','foodReason').selectOption('Не використали вчасно');
 await submit('inv-move');await confirm();
 assert.deepEqual((await storage()).finTx,finance);
 assert.equal((await storage()).homeItems.find(row=>row.title==='Тестова рикота').inventory.moves.at(-1).foodReason,'Не використали вчасно');
 await ctx.setOffline(false);
 await page.evaluate(()=>document.querySelector('#setBtn').click());
 await page.locator('#mb [data-act="export"]').click();
 await page.locator('#mb [data-act="daily-backup"]').click();
 await field('daily-backup','password').fill('fictional-food-backup');
 const [download]=await Promise.all([page.waitForEvent('download'),page.locator('[data-form="daily-backup"] button').click()]);
 const bytes=await readFile(await download.path());
 assert.ok(!bytes.includes('Тестова рикота'));
 const clean=await browser.newContext();
 await clean.route('**/*',route=>route.request().url().startsWith(base)?route.continue():route.abort());
 const restored=await clean.newPage();
 await restored.goto(base+'#supplies');
 await restored.evaluate(()=>document.querySelector('#setBtn').click());
 await restored.locator('#mb [data-act="export"]').click();
 await restored.locator('#mb [data-act="daily-backup"]').click();
 await restored.locator('[data-form="daily-restore"] [name="file"]').setInputFiles({name:'kitchen.json',mimeType:'application/json',buffer:bytes});
 await restored.locator('[data-form="daily-restore"] [name="password"]').fill('fictional-food-backup');
 await restored.locator('[data-form="daily-restore"] button').first().click();
 await restored.locator('#askYes').click();
 await restored.waitForFunction(()=>JSON.parse(localStorage.getItem('miy-prostir-test-v1'))?.homeItems?.find(row=>row.id==='existing')?.inventory.moves.length===2);
 const data=await restored.evaluate(()=>JSON.parse(localStorage.getItem('miy-prostir-test-v1')).homeItems.filter(row=>row.inventory));
 const expect=(await storage()).homeItems.filter(row=>row.inventory);
 assert.deepEqual(data.sort((a,b)=>a.id.localeCompare(b.id)),expect.sort((a,b)=>a.id.localeCompare(b.id)));
 const legacyUrl=process.env.MP_LEGACY_URL;
 if(legacyUrl){
  const earlier=await browser.newContext({acceptDownloads:true});
  await earlier.route('**/*',route=>route.request().url().startsWith(legacyUrl)?route.continue():route.abort());
  await earlier.addInitScript(()=>{
   if(localStorage.getItem('miy-prostir-test-v1'))return;
   const date='2026-12-05';
   localStorage.setItem('miy-prostir-test-v1',JSON.stringify({homeItems:[{id:'food-from-51',title:'Тестова крупа 5.1',
    inventory:{group:'food',unit:'г',moves:[{id:'historic',lot:'historic',kind:'receive',qty:'750000000',date,meta:{expiry:'2026-12-22'}}]}}]}));
  });
  const old=await earlier.newPage();
  await old.goto(legacyUrl+'#supplies');
  await old.evaluate(()=>document.querySelector('#setBtn').click());
  await old.locator('#mb [data-act="export"]').click();
  await old.locator('#mb [data-act="daily-backup"]').click();
  await old.locator('[data-form="daily-backup"] input').fill('fictional-food-51');
  const [file]=await Promise.all([old.waitForEvent('download'),old.locator('[data-form="daily-backup"] button').click()]);
  const payload=await readFile(await file.path());
  await restored.evaluate(()=>document.querySelector('#setBtn').click());
  await restored.locator('#mb [data-act="export"]').click();
  await restored.locator('#mb [data-act="daily-backup"]').click();
  await restored.locator('[data-form="daily-restore"] [name="file"]').setInputFiles({name:'legacy.json',mimeType:'application/json',buffer:payload});
  await restored.locator('[data-form="daily-restore"] [name="password"]').fill('fictional-food-51');
  await restored.locator('[data-form="daily-restore"] button').first().click();
  await restored.locator('#askYes').click();
  await restored.waitForFunction(()=>JSON.parse(localStorage.getItem('miy-prostir-test-v1'))?.homeItems?.some(row=>
   row.id==='food-from-51'&&row.inventory.moves[0].lot==='historic'&&row.inventory.moves[0].qty==='750000000'));
  await earlier.close();
  console.log('Chromium 5.2: restored a real encrypted Stage 5.1 backup preserving the lot ID and quantity');
 }
 assert.deepEqual(errors,[]);
 console.log('Chromium 5.2: migrated lots, open one pack, local date, usage, freeze, waste, offline and encrypted restore');
}finally{await browser.close()}
