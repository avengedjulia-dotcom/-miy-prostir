import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const base=process.env.MP_TEST_URL||'http://127.0.0.1:18978/';
const shots=process.env.MP_SCREENSHOTS;
const key='miy-prostir-test-v1';
const browser=await chromium.launch({executablePath:process.env.MP_CHROMIUM||'/usr/bin/chromium',args:['--no-sandbox']});
const button=(page,name)=>page.getByRole('button',{name,exact:true});
const state=page=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)),key);
async function context(width){
 const profile=await browser.newContext({viewport:{width,height:900},acceptDownloads:true});
 await profile.route('**/*',route=>{
  const url=new URL(route.request().url());
  if(url.origin!==new URL(base).origin)return route.abort();
  if(url.pathname==='/config.js')return route.fulfill({contentType:'application/javascript',body:'window.MP_CONFIG={};'});
  return route.continue();
 });
 return profile;
}
async function save(page,form){
 await page.locator('[data-form="'+form+'"] button.pri').click();
 await page.locator('#modal').waitFor({state:'hidden'});
}
try{
 if(shots)await mkdir(shots,{recursive:true});
 for(const width of [1280,390,320]){
  const profile=await context(width);
  const page=await profile.newPage();
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  page.setDefaultTimeout(9000);
  await page.goto(base+'#gifts');
  await button(page,'Додати людину').click();
  const editor=page.locator('[data-form=people-save]');
  await editor.locator('[name=title]').fill('Тестова Леся');
  await editor.locator('[name=day]').fill('29');
  await editor.locator('[name=month]').fill('2');
  await editor.locator('[name=year]').fill('2023');
  await editor.locator('button.pri').click();
  await page.getByText('Вкажіть ім’я та перевірте дату народження.',{exact:true}).waitFor();
  await editor.locator('[name=year]').fill('');
  await editor.locator('[name=interests]').fill('Паперове моделювання');
  await editor.locator('[name=preferences]').fill('Книжки з ілюстраціями');
  await editor.locator('[name=photo]').setInputFiles({name:'fixture.png',mimeType:'image/png',buffer:Buffer.from(
   'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRV8AAAAASUVORK5CYII=','base64')});
  assert.ok(await editor.evaluate(form=>form.scrollWidth<=form.clientWidth+1));
  await save(page,'people-save');
  await page.getByRole('heading',{name:'Тестова Леся'}).waitFor();
  assert.match(await page.locator('#app').innerText(),/29\.02/);
  await button(page,'Редагувати').click();
  await editor.locator('[name=likes]').fill('Синтетичні головоломки');
  await save(page,'people-save');
  await button(page,'Додати ідею подарунка').click();
  const idea=page.locator('[data-form=people-idea-save]');
  await idea.locator('[name=title]').fill('Вигадана книжка');
  await idea.locator('[name=secretGift]').check();
  await save(page,'people-idea-save');
  const initial=await state(page);
  const card=initial.homeItems.find(row=>row.title==='Тестова Леся');
  const linked=initial.wish.find(row=>row.title==='Вигадана книжка');
  assert.match(card.personCard.photo,/^data:image\/jpeg;base64,/);
  assert.deepEqual(card.personCard.birthday,{day:29,month:2,year:null});
  assert.equal(linked.giftPersonId,card.id);
  assert.ok(linked.private&&linked.secret);
  assert.equal(initial.events.length,0);
  assert.equal(initial.finTx.length,0);
  await button(page,'Від’єднати').click();
  await button(page,'Вибрати наявне бажання').click();
  await save(page,'people-idea-link');
  assert.equal((await state(page)).wish.filter(row=>row.id===linked.id).length,1);
  await page.goto(base+'#wish');
  await page.locator('[data-act=gstat][data-id="'+linked.id+'"]').click();
  await page.goto(base+'#gifts');
  await button(page,'Позначити як вручений').click();
  await page.locator('[data-form=people-delivery-save] [name=occasion]').fill('Вигадана подія');
  await save(page,'people-delivery-save');
  assert.equal(await button(page,'Позначити як вручений').count(),0);
  await button(page,'Додати подарунок до історії').click();
  await page.locator('[data-form=people-delivery-save] [name=title]').fill('Подарунок із минулого');
  await save(page,'people-delivery-save');
  const saved=await state(page);
  assert.equal(saved.homeItems.filter(row=>row.giftHistory).length,2);
  assert.equal(saved.finTx.length,0);
  assert.equal(saved.wish.find(row=>row.id===linked.id).status,'got');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if(shots)await page.screenshot({path:shots+'/people-'+width+'.png',fullPage:true});
  await button(page,'Архівувати').click();
  const archived=await state(page);
  assert.deepEqual(archived.wish,saved.wish);
  assert.equal(archived.homeItems.find(row=>row.id===card.id).archived,true);
  await page.evaluate(()=>document.querySelector('#q').value='');
  await profile.setOffline(true);
  await page.reload();
  await button(page,'Архів').click();
  await button(page,'Відкрити').click();
  await page.getByText('Подарунок із минулого',{exact:true}).waitFor();
  await button(page,'Відновити').click();
  assert.equal((await state(page)).homeItems.find(row=>row.id===card.id).archived,false);
  await button(page,'Редагувати').click();
  await editor.locator('[name=dislikes]').fill('Офлайн-зміна');
  await save(page,'people-save');
  await page.reload();
  await button(page,'Відкрити').click();
  assert.match(await page.locator('#app').innerText(),/Офлайн-зміна/);
  await profile.setOffline(false);
  if(width===1280){
   await page.locator('[data-act=settings]:visible').first().click();
   await page.locator('#mb [data-act=daily-backup]').click();
   const password='synthetic-people-test-passphrase';
   await page.locator('[data-form=daily-backup] [name=password]').fill(password);
   const [archive]=await Promise.all([page.waitForEvent('download'),page.locator('[data-form=daily-backup] button').click()]);
   const bytes=await readFile(await archive.path());
   assert.ok(!bytes.includes(Buffer.from('Тестова Леся')));
   const clean=await context(width);
   const restored=await clean.newPage();
   await restored.goto(base+'#gifts');
   await restored.locator('[data-act=settings]:visible').first().click();
   await restored.locator('#mb [data-act=daily-backup]').click();
   const form=restored.locator('[data-form=daily-restore]');
   await form.locator('[name=file]').setInputFiles({name:'fixture.json',mimeType:'application/json',buffer:bytes});
   await form.locator('[name=password]').fill(password);
   await form.locator('button').click();
   await restored.locator('#askYes').click();
   await button(restored,'Відкрити').click();
   await restored.getByText('Подарунок із минулого',{exact:true}).waitFor();
   assert.equal((await state(restored)).wish.find(row=>row.id===linked.id).giftPersonId,card.id);
   await restored.goto(base+'#wish');
   await restored.locator('[data-act=gdel][data-id="'+linked.id+'"]').click();
   await restored.goto(base+'#gifts');
   await restored.getByText('Подарунок із минулого',{exact:true}).waitFor();
   assert.ok((await state(restored)).homeItems.some(row=>row.giftHistory?.wishId===linked.id));
   assert.equal(await button(restored,'Відкрити бажання').count(),0);
   await clean.close();
  }
  assert.deepEqual(errors,[]);
  await profile.close();
  console.log('Chromium '+width+' px: people, leap dates, wishlist, delivery, archive and offline');
 }
}finally{await browser.close()}
