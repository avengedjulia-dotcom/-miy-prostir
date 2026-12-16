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
 if(process.env.MP_HOLIDAYS_FOCUSED==='1'){
 const raw=await readFile('index.html','utf8');
 const html=raw.replace('offl();route();Cloud.init();',`
  window.__checkHolidays=()=>({events:activeCalendarEvents(),reminders:dailyReminders(),ics:buildIcs()});
  offl();route();Cloud.init();`);
 const seed={homeItems:[
  {id:'next-birth',title:'Наступний день народження',private:false,personCard:{category:'family',birthday:{day:3,month:1,year:null}}},
  {id:'today-birth',title:'Сьогоднішній день народження',private:false,personCard:{category:'family',birthday:{day:30,month:12,year:2000},birthdayCalendar:{enabled:true,lead:7}}}
 ],events:[
  {id:'past',title:'Минуле свято',type:'holiday',date:'2027-12-29',allDay:true},
  {id:'annual',title:'Щорічне свято',type:'holiday',date:'2026-01-02',allDay:true,yearly:true,holiday:true,holidayLead:7},
  {id:'tomorrow',title:'Разове свято',type:'holiday',date:'2027-12-31',allDay:true},
  {id:'timed',title:'Подія з часом',type:'meet',date:'2027-12-31',time:'18:30'}
 ]};
 async function fixture(timezone,state){
  const context=await browser.newContext({timezoneId:timezone,serviceWorkers:'block',acceptDownloads:true});
  await localRoutes(context);
  await context.route(base,route=>route.fulfill({contentType:'text/html',body:html}));
  await context.addInitScript(([name,data])=>{if(!localStorage.getItem(name))localStorage.setItem(name,JSON.stringify(data))},[key,state]);
  return context;
 }
 const context=await fixture('Europe/Kyiv',seed),page=await context.newPage();
 const at=async instant=>{
  await page.clock.setFixedTime(new Date(instant));
  if(page.url().endsWith('#gifts'))await page.reload();else await page.goto(base+'#gifts');
 };
 const view=()=>page.evaluate(()=>window.__checkHolidays());
 const reminders=async id=>(await view()).reminders.filter(item=>item.target===id).map(item=>item.key);
 const settings=async(form,fields)=>{
  for(const [name,value] of Object.entries(fields)){
   const field=page.locator('[data-form='+form+'] [name='+name+']');
   if(await field.evaluate(node=>node.tagName)==='SELECT')await field.selectOption(value);else await field.fill(value);
  }
  await page.locator('[data-form='+form+'] button.pri').click();
  await page.locator('#modal').waitFor({state:'hidden'});
 };
 const birthday='person-birthday:today-birth';
 await at('2027-12-30T10:00:00Z');
 const upcoming=page.locator('section').filter({has:page.getByRole('heading',{name:'Свята та пам’ятні дати'})});
 assert.deepEqual(await upcoming.locator('p > b').allTextContents(),[
  'Сьогоднішній день народження','Разове свято','Щорічне свято','Наступний день народження'
 ]);
 for(const [index,label] of ['Сьогодні','1 дн.','3 дн.','4 дн.'].entries())
  assert.match(await upcoming.locator('p').nth(index).innerText(),new RegExp(label));
 await at('2027-12-23T10:00:00Z');
 assert.deepEqual(await reminders(birthday),['event:'+birthday+':2027-12-30']);
 await page.locator('article').filter({hasText:'Сьогоднішній день народження'}).getByRole('button',{name:'Відкрити',exact:true}).click();
 await page.getByRole('button',{name:'Редагувати',exact:true}).click();
 await settings('people-save',{day:'6',month:'1'});
 assert.deepEqual(await reminders(birthday),[]);
 await page.locator('#bellBtn').click();
 assert.doesNotMatch(await page.locator('#mb').innerText(),/Сьогоднішній день народження/i);
 await page.keyboard.press('Escape');
 await at('2027-12-30T10:00:00Z');
 assert.deepEqual((await view()).events.filter(event=>event.id===birthday).map(event=>event.date),['2028-01-06']);
 assert.deepEqual(await reminders(birthday),['event:'+birthday+':2028-01-06']);
 await page.locator('article').filter({hasText:'Сьогоднішній день народження'}).getByRole('button',{name:'Відкрити',exact:true}).click();
 await page.getByRole('button',{name:'Архівувати',exact:true}).click();
 assert.deepEqual(await reminders(birthday),[]);
 await page.getByRole('button',{name:'Відновити',exact:true}).click();
 assert.deepEqual(await reminders(birthday),['event:'+birthday+':2028-01-06']);
 await at('2027-12-26T10:00:00Z');
 assert.deepEqual(await reminders('annual'),['event:annual:2028-01-02']);
 await page.getByText('Щорічне свято',{exact:true}).locator('..').getByRole('button',{name:'Редагувати подію',exact:true}).click();
 await page.locator('[data-form=event-edit] details summary').click();
 await settings('event-edit',{date:'2028-01-04',endDate:'2028-01-04',holidayLead:'1'});
 assert.deepEqual(await reminders('annual'),[]);
 await at('2028-01-03T10:00:00Z');
 assert.deepEqual(await reminders('annual'),['event:annual:2028-01-04']);
 await page.getByText('Щорічне свято',{exact:true}).locator('..').getByRole('button',{name:'Редагувати подію',exact:true}).click();
 await settings('event-edit',{holidayLead:''});
 assert.deepEqual(await reminders('annual'),[]);
 const saved=await page.evaluate(k=>JSON.parse(localStorage.getItem(k)),key);
 await context.close();
 for(const [zone,date,due] of [['Europe/Kyiv','2027-12-30',true],['America/New_York','2027-12-29',false],['Pacific/Auckland','2027-12-30',true]]){
  const moved=await fixture(zone,saved),tab=await moved.newPage();
  await tab.clock.setFixedTime(new Date('2027-12-30T02:00:00Z'));
  await tab.goto(base+'#gifts');
  const state=await tab.evaluate(()=>window.__checkHolidays());
  assert.match(await tab.evaluate(()=>new Date().toLocaleDateString('en-CA')),new RegExp(date));
  assert.equal(state.events.find(item=>item.id===birthday).date,'2028-01-06');
  assert.equal(state.events.find(item=>item.id==='tomorrow').date,'2027-12-31');
  assert.equal(state.events.find(item=>item.id==='timed').time,'18:30');
  assert.match(state.ics,/DTSTART;VALUE=DATE:20271231/);
  assert.equal(state.reminders.some(item=>item.key==='event:'+birthday+':2028-01-06'),due);
  await moved.close();
 }
 console.log('Focused J02/J07/J09/J10: ordered rows, active retiming, exact keys, archive and same-profile timezone transfer');
 }else{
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

 }
}finally{await browser.close()}
