import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const base=process.env.MP_TEST_URL||'http://127.0.0.1:18978/';
const key='miy-prostir-test-v1';
const shots=process.env.MP_SCREENSHOTS;
if(shots)await mkdir(shots,{recursive:true});
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
async function localRoutes(context){
 await context.route('**/*',route=>{
  const url=new URL(route.request().url());
  if(url.origin!==new URL(base).origin)return route.abort();
  if(url.pathname==='/config.js')return route.fulfill({contentType:'application/javascript',body:'window.MP_CONFIG={};'});
  return route.continue();
 });
}
async function backupPanel(page){
 await page.locator('[data-act=settings]:visible').first().click();
 await page.locator('#mb [data-act=daily-backup]').click();
}
try{
 for(const [width,timezone] of [[1280,'Europe/Kyiv'],[390,'America/New_York'],[320,'Pacific/Auckland']]){
  const context=await browser.newContext({viewport:{width,height:880},timezoneId:timezone,acceptDownloads:true});
  await localRoutes(context);
  await context.addInitScript(key=>{
   if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify({homeItems:[
    {id:'family-contact',title:'Тестова картка',private:false,personCard:{category:'family',birthday:{day:29,month:2,year:null}}},
    {id:'private-contact',title:'Особистий маркер J',private:true,personCard:{category:'friends',birthday:{day:28,month:2,year:null}}}
   ],wish:[{id:'existing-linked-wish',listId:'fixture-ideas',giftPersonId:'family-contact',title:'Контрольна ідея J11',status:'idea'}],events:[]}));
  },key);
  const page=await context.newPage();
  await page.clock.setFixedTime(new Date('2027-02-28T06:00:00Z'));
  const button=name=>page.getByRole('button',{name,exact:true});
  await page.goto(base+'#gifts');
  await page.locator('article').filter({hasText:'Тестова картка'}).getByRole('button',{name:'Відкрити',exact:true}).click();
  for(const name of ['Додати до календаря','День народження в календарі']){
   await button(name).click();
   await page.locator('[data-form=people-birthday-save] [name=lead]').selectOption('0');
   await page.locator('[data-form=people-birthday-save] button.pri').click();
   await page.locator('#modal').waitFor({state:'hidden'});
  }
  assert.equal(await page.evaluate(k=>JSON.parse(localStorage.getItem(k)).events.length,key),0);
  await page.goto(base+'#calendar');
  await button('Тиждень').click();
  assert.match(await page.locator('#app').innerText(),/День народження · Тестова картка/i);
  const [download]=await Promise.all([page.waitForEvent('download'),button('Експорт .ics').click()]);
  const ics=await readFile(await download.path(),'utf8');
  assert.equal(ics.match(/BEGIN:VEVENT/g)?.length,1);
  assert.match(ics,/DTSTART;VALUE=DATE:20270228/);
  assert.match(ics,/RRULE:FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=-1/);
  assert.doesNotMatch(ics,/Особистий маркер/);
  for(const view of ['Місяць','День','Порядок денний','Тиждень']){
   await button(view).click();
   assert.match(await page.locator('#app').innerText(),/День народження · Тестова картка/i);
  }
  await page.locator('#bellBtn').click();
  assert.match(await page.locator('#mb').innerText(),/День народження · Тестова картка/i);
  await page.keyboard.press('Escape');
  await page.goto(base+'#gifts');
  await button('День народження в календарі').click();
  await page.locator('[data-form=people-birthday-save] [name=enabled]').uncheck();
  await page.locator('[data-form=people-birthday-save] button.pri').click();
  await page.locator('#modal').waitFor({state:'hidden'});
  await page.locator('#bellBtn').click();
  assert.doesNotMatch(await page.locator('#mb').innerText(),/День народження · Тестова картка/i);
  await page.keyboard.press('Escape');
  await button('Редагувати').click();
  const person=page.locator('[data-form=people-save]');
  await person.locator('[name=day]').fill('7');
  await person.locator('[name=month]').fill('3');
  await person.locator('button.pri').click();
  await page.locator('#modal').waitFor({state:'hidden'});
  await button('Додати до календаря').click();
  await page.locator('[data-form=people-birthday-save] [name=enabled]').check();
  await page.locator('[data-form=people-birthday-save] [name=lead]').selectOption('7');
  await page.locator('[data-form=people-birthday-save] button.pri').click();
  await page.locator('#modal').waitFor({state:'hidden'});
  await page.locator('#bellBtn').click();
  assert.equal((await page.locator('#mb').innerText()).split(/День народження · Тестова картка/i).length,2);
  await page.keyboard.press('Escape');

  await page.goto(base+'#gifts');
  if(await button('Усі картки').count())await button('Усі картки').click();
  await button('Додати свято').click();
  const form=page.locator('#mb [data-form=event]');
  await form.locator('[name=title]').fill('Вигадане свято');
  await form.locator('[name=date]').fill('2027-02-28');
  await form.locator('[name=private]').uncheck();
  await form.locator('[name=yearly]').check();
  await form.locator('[name=personId]').selectOption('family-contact');
  await form.locator('[name=holidayLead]').selectOption('0');
  await form.locator('button.pri').click();
  await page.locator('#modal').waitFor({state:'hidden'});
  await page.getByText('Вигадане свято',{exact:true}).waitFor();
  const startingWishes=await page.evaluate(k=>JSON.parse(localStorage.getItem(k)).wish,key);
  await page.getByText('Вигадане свято',{exact:true}).locator('..').getByRole('button',{name:'Ідеї подарунків',exact:true}).click();
  assert.match(await page.locator('#app').innerText(),/Контрольна ідея J11/);
  assert.deepEqual(await page.evaluate(k=>JSON.parse(localStorage.getItem(k)).wish,key),startingWishes);
  await button('Усі картки').click();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if(shots)await page.screenshot({path:shots+'/holidays-'+width+'.png',fullPage:true});
  if(width===1280){
   const password='synthetic-holidays-archive-password';
   await backupPanel(page);
   await page.locator('[data-form=daily-backup] [name=password]').fill(password);
   const [file]=await Promise.all([page.waitForEvent('download'),page.locator('[data-form=daily-backup] button').click()]);
   const archive=await readFile(await file.path());
   await page.keyboard.press('Escape');
   const clean=await browser.newContext({viewport:{width,height:880}});
   await localRoutes(clean);
   const restored=await clean.newPage();
   await restored.goto(base+'#gifts');
   await backupPanel(restored);
   const restore=restored.locator('[data-form=daily-restore]');
   await restore.locator('[name=file]').setInputFiles({name:'fixture.json',mimeType:'application/json',buffer:archive});
   await restore.locator('[name=password]').fill(password);
   await restore.locator('button').click();
   await restored.locator('#askYes').click();
   await restored.getByText('Тестова картка',{exact:true}).last().waitFor();
   const recovered=await restored.evaluate(k=>JSON.parse(localStorage.getItem(k)),key);
   assert.equal(recovered.homeItems.filter(row=>row.id==='family-contact').length,1);
   assert.deepEqual(recovered.homeItems.find(row=>row.id==='family-contact').personCard.birthdayCalendar,{enabled:true,lead:7});
   assert.equal(recovered.events.filter(row=>row.title==='Вигадане свято').length,1);
   assert.ok(recovered.events.every(row=>!row.id.startsWith('person-birthday:')));
   await clean.close();
  }
  await page.locator('article').filter({hasText:'Тестова картка'}).getByRole('button',{name:'Відкрити',exact:true}).click();
  await button('Архівувати').click();
  await page.goto(base+'#calendar');
  assert.doesNotMatch(await page.locator('#app').innerText(),/День народження · Тестова картка/i);
  assert.match(await page.locator('#app').innerText(),/Вигадане свято/);
  await context.setOffline(true);
  await page.reload();
  assert.match(await page.locator('#app').innerText(),/Вигадане свято/);
  await page.goto(base+'#gifts');
  const existing=page.getByText('Вигадане свято',{exact:true}).locator('..');
  await existing.getByRole('button',{name:'Редагувати подію'}).click();
  const offline=page.locator('[data-form=event-edit]');
  await offline.locator('[name=title]').fill('Офлайн свято');
  await offline.locator('button.pri').click();
  await page.locator('#modal').waitFor({state:'hidden'});
  await page.reload();
  await page.getByText('Офлайн свято',{exact:true}).waitFor();
  assert.equal(await page.evaluate(k=>JSON.parse(localStorage.getItem(k)).events.filter(e=>e.title==='Офлайн свято').length,key),1);
  await context.setOffline(false);
  await button('Архів').click();
  await page.locator('article').filter({hasText:'Тестова картка'}).getByRole('button',{name:'Відкрити',exact:true}).click();
  await button('Відновити').click();
  await page.locator('#bellBtn').click();
  assert.match(await page.locator('#mb').innerText(),/День народження · Тестова картка/i);
  await page.keyboard.press('Escape');
  await button('Редагувати').click();
  const removal=page.locator('[data-form=people-save]');
  await removal.locator('[name=day]').fill('');
  await removal.locator('[name=month]').fill('');
  await removal.locator('button.pri').click();
  await page.locator('#modal').waitFor({state:'hidden'});
  await page.locator('#bellBtn').click();
  assert.doesNotMatch(await page.locator('#mb').innerText(),/День народження · Тестова картка/i);
  await context.close();
  console.log('Chromium '+width+' px '+timezone+': birthdays, holiday forms, archive, authorized ICS');
 }
 const timeContext=await browser.newContext({timezoneId:'America/New_York'});
 await localRoutes(timeContext);
 await timeContext.addInitScript(key=>{
  if(localStorage.getItem(key))return;
  const events=[['Новорічна дата','2028-01-01'],['Весняна дата','2028-03-12'],['Осіння дата','2028-11-05']]
   .map(([title,date],index)=>({id:'clock-'+index,title,date,type:'holiday',holiday:true,allDay:true}));
  localStorage.setItem(key,JSON.stringify({events}));
 },key);
 const timed=await timeContext.newPage();
 const shows=async(instant,title,status)=>{
  await timed.clock.setFixedTime(new Date(instant));
  if(timed.url().endsWith('#gifts'))await timed.reload();else await timed.goto(base+'#gifts');
  assert.match(await timed.getByText(title,{exact:true}).locator('..').innerText(),status);
 };
 await shows('2028-01-01T04:59:00Z','Новорічна дата',/1 дн/);
 await shows('2028-01-01T05:01:00Z','Новорічна дата',/Сьогодні/);
 await shows('2028-03-12T06:59:00Z','Весняна дата',/Сьогодні/);
 await shows('2028-03-12T07:01:00Z','Весняна дата',/Сьогодні/);
 await shows('2028-11-05T05:59:00Z','Осіння дата',/Сьогодні/);
 await shows('2028-11-05T06:01:00Z','Осіння дата',/Сьогодні/);
 await timeContext.close();
 console.log('Chromium local clock: New Year at midnight and both Daylight Saving Time transitions');

}finally{await browser.close()}
