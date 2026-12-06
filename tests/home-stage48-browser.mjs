import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {chromium} from 'playwright-core';
const base=process.env.MP_TEST_URL||'http://127.0.0.1:18831/';
const shots=process.env.MP_SCREENSHOTS;
if(shots)await mkdir(shots,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.MP_CHROMIUM||'/usr/bin/chromium',args:['--no-sandbox','--disable-dev-shm-usage']});
try{
 const context=await browser.newContext({viewport:{width:1350,height:950},timezoneId:'Europe/Kyiv'});
 await context.route('**/*',route=>route.request().url().startsWith(base)?route.continue():route.abort());
 const page=await context.newPage(),errors=[];
 page.on('pageerror',err=>errors.push(err.message));
 page.setDefaultTimeout(6000);
 const act=name=>page.locator('[data-act="'+name+'"]').first();
 const form=name=>page.locator('[data-form="'+name+'"]');
 const field=(name,key)=>form(name).locator('[name="'+key+'"]');
 const submit=name=>form(name).locator('button.pri').first().click();
 const store=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('miy-prostir-test-v1')));
 await page.goto(base+'#plants');
 for(const title of ['Тестова Монстера','Тестова Орхідея']){
  await act('plant-new').click();
  await field('plant-profile','title').fill(title);
  await submit('plant-profile');
 }
 const [first,second]=(await store()).homeItems.filter(row=>row.plant);
 assert.notEqual(first.id,second.id);
 for(const title of ['Перевірка вологості ґрунту','Полив']){
  await act('plant-care').click();
  await field('chore-rule','title').fill(title);
  await field('chore-rule','category').selectOption(title);
  await field('chore-rule','every').fill('7');
  await submit('chore-rule');
 }
 const roots=(await store()).tasks.filter(row=>row.chore?.plantId);
 assert.equal(roots.length,2);
 assert.ok(roots.every(row=>row.chore.plantId===second.id));
 const tab=id=>page.locator('[data-act="plant-tab"][data-v="'+id+'"]').click();
 await tab('repot');
 await act('plant-record').click();
 await field('plant-record','title').fill('Тестова пересадка');
 await field('plant-record','oldPot').fill('12 см');
 await field('plant-record','pot').fill('16 см');
 await field('plant-record','apply').check();
 await submit('plant-record');
 const repotted=(await store()).homeItems.find(row=>row.id===second.id).plant;
 assert.equal(repotted.repot[0].oldPot,'12 см');
 assert.equal(repotted.pot,'16 см');
 await tab('propagate');
 await act('plant-record').click();
 await field('plant-record','title').fill('Тестовий живець');
 await field('plant-record','status').selectOption('Готове до посадки');
 await submit('plant-record');
 await act('plant-child').click();
 await submit('plant-profile');
 const plants=(await store()).homeItems.filter(row=>row.plant),child=plants.at(-1);
 assert.equal(child.plant.parent,second.id);
 assert.equal(plants.find(row=>row.id===second.id).plant.propagate[0].child,child.id);
 await page.locator('[data-act="plant-open"][data-id="'+second.id+'"]').count().then(async count=>{
  if(count)await page.locator('[data-act="plant-open"][data-id="'+second.id+'"]').first().click();
  else{await field('plant-filter','id').selectOption(second.id);await submit('plant-filter')}
 });
 await tab('care');
 await page.locator('[data-act="plant-mark"][data-id^="'+roots[0].id+'"]').first().click();
 await field('plant-mark','soil').selectOption('Вологий');
 if(shots)await page.screenshot({path:shots+'/desktop-care.png'});
 await page.setViewportSize({width:390,height:844});
 if(shots)await page.screenshot({path:shots+'/mobile-care.png'});
 await page.evaluate(()=>navigator.serviceWorker.ready);
 await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
 await context.setOffline(true);
 await submit('plant-mark');
 await page.reload();
 await page.locator('.plants-space').waitFor();
 const tasks=(await store()).tasks;
 assert.equal(tasks.find(row=>row.id===roots[0].id).choreMarks[0].soil,'Вологий');
 assert.equal(tasks.find(row=>row.id===roots[1].id).choreMarks,undefined);
 await context.setOffline(false);
 await page.setViewportSize({width:1350,height:950});
 if(shots)await page.screenshot({path:shots+'/desktop-plants.png'});
 await act('plant-group').click();
 await field('plant-group','rows').first().check();
 await submit('plant-group');
 assert.equal((await store()).tasks.find(row=>row.id===roots[1].id).choreMarks[0].status,'done');
 await page.goto(base+'#home');
 await page.locator('[data-act="home41-tab"][data-v="documents"]').first().click();
 await field('document-unlock','password').fill('plant-vault-test-passphrase');
 await submit('document-unlock');
 await act('document-new').waitFor();
 await page.evaluate(()=>location.hash='#plants');
 await tab('photos');
 const sample=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+pLfcAAAAASUVORK5CYII=','base64');
 for(const title of ['До пересадки','Після пересадки']){
  await page.locator('[data-act="plant-photo"][data-id="'+first.id+'"]').first().click();
  await field('document-save','title').fill(title);
  await field('document-save','files').setInputFiles({name:title+'.png',mimeType:'image/png',buffer:sample});
  await submit('document-save');
  await page.locator('#mb [data-act="document-edit"]').waitFor();
  await page.keyboard.press('Escape');
  await tab('photos');
 }
 await page.locator('[data-act="plant-photo-compare"][data-id="'+first.id+'"]').click();
 await submit('plant-photo-compare');
 await page.locator('#plant-compare img').last().waitFor();
 assert.equal(await page.locator('#plant-compare img').count(),2);
 assert.ok(!(await page.evaluate(()=>JSON.stringify(localStorage))).includes(sample.toString('base64')));
 assert.deepEqual(errors,[]);
 console.log('Chromium plants: isolated profiles, shared task IDs, wet check separate from watering, group care, repot, propagation, vault comparison, offline reload, desktop and mobile viewports');
}finally{await browser.close()}
