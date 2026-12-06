import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
const base=process.env.MP_TEST_URL||'http://127.0.0.1:18951/';
const shots=process.env.MP_SCREENSHOTS;
if(shots)await mkdir(shots,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.MP_CHROMIUM||'/usr/bin/chromium',args:['--no-sandbox','--disable-dev-shm-usage']});
try{
 const context=await browser.newContext({viewport:{width:1350,height:950},timezoneId:'Europe/Kyiv',acceptDownloads:true});
 await context.route('**/*',route=>route.request().url().startsWith(base)?route.continue():route.abort());
 await context.addInitScript(()=>{
  if(window.top!==window||localStorage.getItem('miy-prostir-test-v1'))return;
  const day=new Date().toLocaleDateString('sv-SE');
  const tasks=[{id:'rx-test',title:'Вигадане призначення',cat:'home',private:false,done:false,status:'todo',subs:[],
   chore:{petId:'pet',med:{rx:'rx-test',name:'Вигаданий засіб',unit:'таблетка',slots:[{time:'08:30',dose:'1/4'}]},
    segments:[{at:0,start:day,mode:'once',every:1,unit:'day',times:['08:30'],days:[],category:'Прийом ліків',title:'Вигадане призначення'}]}}];
  localStorage.setItem('miy-prostir-test-v1',JSON.stringify({tasks,stock:[{id:'legacy-milk',name:'Молоко 4.8',qty:'500 мл',status:'have'}],homeItems:[
   {id:'home',homeType:'space',title:'Тестовий дім'},{id:'room',homeType:'room',spaceId:'home',title:'Кухня'},
   {id:'place',homeType:'place',spaceId:'home',roomId:'room',title:'Шафа'},
   {id:'washer',homeType:'item',title:'Тестовий прилад',roomId:'room',appliance:{supplies:[{id:'filter',title:'Фільтр',quantity:2,unit:'шт'}]}},
   {id:'repair',title:'Тестовий ремонт',renovation:{materials:[{id:'paint',title:'Фарба',unit:'л',bought:5,used:2}]}},
   {id:'pet',title:'Тестова собака',pet:{status:'Активний',supplies:[{id:'tablets',title:'Вигадані таблетки',unit:'таблетка',quantity:'10',rx:'rx-test'}]}},
   {id:'plant',title:'Тестова рослина',plant:{status:'Активна',supplies:[{id:'soil',title:'Ґрунт',unit:'л',quantity:'5'}]}}
  ]}));
 });
 const page=await context.newPage(),errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 page.setDefaultTimeout(8000);
 const act=(name,kind)=>page.locator('[data-act="'+name+'"]'+(kind?'[data-v="'+kind+'"]':'')).first();
 const form=name=>page.locator('[data-form="'+name+'"]');
 const field=(name,key)=>form(name).locator('[name="'+key+'"]');
 const submit=name=>form(name).locator('button.pri').first().click();
 const confirm=()=>page.locator('#askYes').click();
 const store=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('miy-prostir-test-v1')));
 await page.goto(base+'#supplies');
 await act('inv-migration').click();
 for(const check of await field('inv-migration','source').all())await check.check();
 await submit('inv-migration');
 const migrated=(await store()).homeItems.filter(row=>row.inventory?.legacy);
 assert.deepEqual(migrated.map(row=>[row.inventory.legacy.kind,row.inventory.legacy.opening]).sort(),
  [['stock','500000000'],['device','2000000'],['repair','3000000'],['pet','10000000'],['plant','5000000']].sort());
 await act('inv-migration').click();
 assert.equal(await form('inv-migration').locator('[name="source"]:enabled').count(),0);
 await page.keyboard.press('Escape');
 await act('inv-new').click();
 await field('inv-item','title').fill('Тестовий рис');
 await field('inv-item','unit').selectOption('г');
 await field('inv-item','pack').fill('900');
 await field('inv-item','desired').fill('3000');
 await submit('inv-item');
 const current=async()=> (await store()).homeItems.find(row=>row.title==='Тестовий рис');
 await act('inv-move','receive').click();
 await field('inv-move','qty').fill('2');
 await field('inv-move','unit').selectOption('упак.');
 await field('inv-move','place').selectOption('room');
 await submit('inv-move');await confirm();
 assert.equal((await current()).inventory.moves[0].qty,'1800000000');
 await act('inv-move','transfer').click();
 await field('inv-move','lot').selectOption((await current()).inventory.moves[0].lot);
 await field('inv-move','qty').fill('500');
 await field('inv-move','place').selectOption('place');
 await submit('inv-move');await confirm();
 await act('inv-buy').click();
 await field('inv-buy','qty').fill('1000');
 await submit('inv-buy');
 const shop=(await store()).shop.find(item=>item.inventoryId);
 await act('inv-move','receive').click();
 await field('inv-move','qty').fill('500');
 await field('inv-move','shop').selectOption(shop.id);
 await submit('inv-move');await confirm();
 assert.equal((await store()).shop.find(item=>item.id===shop.id).inventoryNeed,'500000000');
 if(shots)await page.screenshot({path:shots+'/desktop-inventory.png'});
 await page.setViewportSize({width:390,height:844});
 await act('inv-move','reserve').click();
 await field('inv-move','qty').fill('300');
 if(shots)await page.screenshot({path:shots+'/mobile-reserve.png'});
 await page.evaluate(()=>navigator.serviceWorker.ready);
 await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
 await context.setOffline(true);
 await submit('inv-move');await confirm();
 await page.reload();
 await page.locator('.inv-space').waitFor();
 const balance=await page.evaluate(item=>{
  const state=MPInventory.project(item);
  return [state.actual,state.available,state.reserved].map(String);
 },(await current()).inventory);
 assert.deepEqual(balance,['2300000000','2000000000','300000000']);
 await context.setOffline(false);
 await page.goto(base+'#plants');
 await act('plant-open').click();
 await act('plant-care').click();
 await field('chore-rule','title').fill('Тестовий полив');
 await field('chore-rule','category').selectOption('Полив');
 await submit('chore-rule');
 await act('plant-mark').click();
 await field('plant-mark','material').selectOption('soil');
 await field('plant-mark','amount').fill('1,5');
 await field('plant-mark','unit').fill('л');
 await submit('plant-mark');
 const plantInventory=(await store()).homeItems.find(row=>row.inventory?.legacy?.id==='soil');
 assert.equal(plantInventory.inventory.moves.filter(move=>move.source==='care').length,1);
 assert.equal(await page.evaluate(item=>MPInventory.format(MPInventory.project(item).actual),plantInventory.inventory),'3,5');
 await page.goto(base+'#pets');
 await act('pet-tab','meds').click();
 await act('pet-med-mark').click();
 await submit('pet-med-mark');
 const medInventory=(await store()).homeItems.find(row=>row.inventory?.legacy?.id==='tablets');
 assert.equal(medInventory.inventory.moves.filter(move=>move.source==='care').length,1);
 assert.equal(await page.evaluate(item=>MPInventory.format(MPInventory.project(item).actual),medInventory.inventory),'9,75');
 await act('pet-med-mark').click();
 await page.getByText('Цей прийом уже відмічено',{exact:false}).waitFor();
 assert.deepEqual((await store()).homeItems.find(row=>row.id===medInventory.id),medInventory);
 await page.goto(base+'#supplies');
 await page.evaluate(()=>document.querySelector('#setBtn').click());
 await page.locator('#mb [data-act="export"]').click();
 await page.locator('#mb [data-act="daily-backup"]').click();
 const backup=form('daily-backup');
 await backup.locator('input').fill('fictional-inventory-backup');
 const [download]=await Promise.all([page.waitForEvent('download'),backup.locator('button').click()]);
 const bytes=await readFile(await download.path());
 assert.ok(!bytes.includes('Тестовий рис'));
 const clean=await browser.newContext();
 await clean.route('**/*',route=>route.request().url().startsWith(base)?route.continue():route.abort());
 const restored=await clean.newPage();
 await restored.goto(base+'#supplies');
 await restored.evaluate(()=>document.querySelector('#setBtn').click());
 await restored.locator('#mb [data-act="export"]').click();
 await restored.locator('#mb [data-act="daily-backup"]').click();
 const restore=restored.locator('[data-form="daily-restore"]');
 await restore.locator('[name="file"]').setInputFiles({name:'inventory.json',mimeType:'application/json',buffer:bytes});
 await restore.locator('[name="password"]').fill('fictional-inventory-backup');
 await restore.locator('button').first().click();
 await restored.locator('#askYes').click();
 const expected=(await store()).homeItems.filter(row=>row.inventory);
 await restored.waitForFunction(expected=>JSON.parse(localStorage.getItem('miy-prostir-test-v1')).homeItems?.filter(row=>row.inventory).length===expected,expected.length);
 const result=await restored.evaluate(()=>JSON.parse(localStorage.getItem('miy-prostir-test-v1')).homeItems.filter(row=>row.inventory));
 assert.deepEqual(result.sort((a,b)=>a.id.localeCompare(b.id)),expected.sort((a,b)=>a.id.localeCompare(b.id)));
 const legacyUrl=process.env.MP_LEGACY_URL;
 if(legacyUrl){
  const previous=await browser.newContext({acceptDownloads:true});
  await previous.route('**/*',route=>route.request().url().startsWith(legacyUrl)?route.continue():route.abort());
  await previous.addInitScript(()=>{
   if(!localStorage.getItem('miy-prostir-test-v1'))localStorage.setItem('miy-prostir-test-v1',
    JSON.stringify({stock:[{id:'oats-v48',name:'Тестове зерно 4.8',qty:'750 г',status:'have'}]}));
  });
  const older=await previous.newPage();
  await older.goto(legacyUrl+'#supplies');
  await older.evaluate(()=>document.querySelector('#setBtn').click());
  await older.locator('#mb [data-act="export"]').click();
  await older.locator('#mb [data-act="daily-backup"]').click();
  const exportOld=older.locator('[data-form="daily-backup"]');
  await exportOld.locator('[name="password"]').fill('fictional-stage48-backup');
  const [oldFile]=await Promise.all([older.waitForEvent('download'),exportOld.locator('button').click()]);
  const oldBytes=await readFile(await oldFile.path());
  await restored.evaluate(()=>document.querySelector('#setBtn').click());
  await restored.locator('#mb [data-act="export"]').click();
  await restored.locator('#mb [data-act="daily-backup"]').click();
  await restore.locator('[name="file"]').setInputFiles({name:'stage48.json',mimeType:'application/json',buffer:oldBytes});
  await restore.locator('[name="password"]').fill('fictional-stage48-backup');
  await restore.locator('button').first().click();
  await restored.locator('#askYes').click();
  await restored.waitForFunction(()=>JSON.parse(localStorage.getItem('miy-prostir-test-v1'))?.stock?.some(row=>row.id==='oats-v48'&&row.qty==='750 г'));
  await previous.close();
  console.log('Chromium 5.1: encrypted Stage 4.8 backup restores source IDs and quantities');
 }
 await clean.close();
 assert.deepEqual(errors,[]);
 console.log('Chromium 5.1: legacy migration preview and replay, package receipt, transfer, partial purchase, reservation, offline reload, linked plant care and fractional medication and encrypted backup restoration');
}finally{await browser.close()}
