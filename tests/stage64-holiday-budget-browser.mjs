import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
const base=process.env.MP_TEST_URL||'http://127.0.0.1:18978/';
const shots=process.env.MP_SCREENSHOTS;
if(shots)await mkdir(shots,{recursive:true});
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
try{
 for(const width of [1280,390,320]){
  const context=await browser.newContext({viewport:{width,height:880},serviceWorkers:'block',acceptDownloads:true});
  const routes=context=>context.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(url.origin!==new URL(base).origin)return route.abort();
   if(url.pathname==='/config.js')return route.fulfill({contentType:'application/javascript',body:'window.MP_CONFIG={};'});
   return route.continue();
  });
  await routes(context);
  const key='miy-prostir-test-v1';
  await context.addInitScript(key=>{
   if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify({
    events:[{id:'holiday',title:'Синтетичне свято',type:'holiday',date:'2027-04-10',yearly:true,allDay:true}],
    wish:[{id:'wish',title:'Тестова книга',currency:'UAH',expectedMinor:350000,status:'idea',secret:true}],
    finAccounts:[{id:'cash',name:'Тестовий рахунок',cur:'UAH',init:400000,shared:false},
     {id:'shared',name:'Спільний рахунок',cur:'UAH',init:100000,shared:true}],
    finReserves:[{id:'shared',accId:'shared',scope:'family',cur:'UAH',events:[],buckets:{common:{id:'common',title:'Спільний фонд',kind:'fund',mode:'bank',status:'active'}}},{id:'cash',accId:'cash',cur:'UAH',scope:'personal',events:[],
     buckets:{fund:{id:'fund',title:'Тестовий фонд',kind:'fund',mode:'bank',status:'active'}}}],
    finGoals:[{id:'shared-goal',title:'Спільна ціль',cur:'UAH',family:true},{id:'goal',title:'Святкові накопичення',cur:'UAH',family:false}],
    finTx:[{id:'shared-expense',type:'expense',accId:'shared',date:'2027-04-10',cur:'UAH',amount:17000,status:'posted'},
     {id:'expense',accId:'cash',type:'expense',date:'2027-04-10',cur:'UAH',amount:250000,status:'posted'},
     {id:'refund',type:'refund',refundOf:'expense',date:'2027-04-11',cur:'UAH',amount:50000,status:'posted'},
     {id:'save',type:'save',goalId:'goal',date:'2027-04-10',cur:'UAH',amount:200000,status:'posted'}]
   }));
  },key);
  const page=await context.newPage(),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.clock.setFixedTime(new Date('2027-04-09T12:00:00Z'));
  await page.goto(base+'#gifts');
  const button=action=>page.locator('[data-act='+action+']:visible').first();
  const form=page.locator('[data-form=holiday-budget-save]');
  await button('holiday-budget-open').click();
  await form.locator('[name=limit]').fill('5000');
  await form.locator('[name=wish]').selectOption('wish');
  if(process.env.MP_64_PRIVACY==='1'){
   await form.locator('[name=goal]').selectOption('shared-goal');
   await form.locator('button.pri').click();
   assert.match(await page.locator('#toast').innerText(),/Для сюрпризу виберіть особисту ціль або фонд/);
   await form.locator('[name=goal]').selectOption('');
   await form.locator('[name=fund]').selectOption('["shared","common"]');
   await form.locator('button.pri').click();
   assert.match(await page.locator('#toast').innerText(),/Для сюрпризу виберіть особисту ціль або фонд/);
   assert.equal(await page.evaluate(key=>JSON.parse(localStorage.getItem(key)).finBudgets?.length||0,key),0);
   await form.locator('[name=fund]').selectOption('["cash","fund"]');
   await form.locator('button.pri').click();
   await form.waitFor({state:'hidden'});
   assert.match(await page.locator('#app').innerText(),/Накопичено: 4000.00 UAH/);
   await button('holiday-budget-edit').click();
   await form.locator('[name=fund]').selectOption('');
   await form.locator('[name=goal]').selectOption('goal');
   await form.locator('button.pri').click();
   await form.waitFor({state:'hidden'});
   assert.match(await page.locator('#app').innerText(),/Накопичено: 2000.00 UAH/);
   console.log('K20 Chromium '+width+': shared goal and fund rejected, personal goal and fund saved');
   await context.close();
   continue;
  }
  await form.locator('[name=goal]').selectOption('goal');
  await form.locator('[name=expense]').selectOption('shared-expense');
  await form.locator('button.pri').click();
  assert.match(await page.locator('#toast').innerText(),/Для сюрпризу виберіть особисту операцію/);
  assert.equal(await page.evaluate(key=>JSON.parse(localStorage.getItem(key)).finBudgets?.length||0,key),0);
  await form.locator('[name=expense]').selectOption('expense');
  await form.locator('button.pri').click();
  await form.waitFor({state:'hidden'});
  assert.match(await page.locator('#app').innerText(),/Залишок: 3000.00 UAH/);
  assert.match(await page.locator('#app').innerText(),/Накопичено: 2000.00 UAH/);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  if(shots)await page.screenshot({path:shots+'/budget-'+width+'.png',fullPage:true});
  await button('holiday-budget-edit').click();
  await form.locator('[name=limit]').fill('1000');
  await form.locator('button.pri').click();
  await form.waitFor({state:'hidden'});
  assert.match(await page.locator('#app').innerText(),/Перевищення: 1000.00 UAH/);
  const beforeUnlink=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)),key);
  await button('holiday-budget-edit').click();
  for(const name of ['wish','expense'])await form.locator('[name='+name+']').selectOption([]);
  await form.locator('[name=goal]').selectOption('');
  await form.locator('button.pri').click();
  await form.waitFor({state:'hidden'});
  const unlinked=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)),key);
  assert.deepEqual(unlinked.finBudgets[0].wishIds,[]);
  assert.deepEqual(unlinked.finBudgets[0].expenseIds,[]);
  assert.equal(unlinked.finBudgets[0].goalId,'');
  for(const kind of ['wish','finTx','finAccounts','finGoals','finReserves'])assert.deepEqual(unlinked[kind],beforeUnlink[kind]);
  await button('holiday-budget-edit').click();
  await form.locator('[name=wish]').selectOption('wish');
  await form.locator('[name=goal]').selectOption('goal');
  await form.locator('[name=expense]').selectOption('expense');
  await form.locator('button.pri').click();
  await form.waitFor({state:'hidden'});
  await button('holiday-budget-archive').click();
  assert.match(await page.locator('#app').innerText(),/В архіві/);
  await page.reload();
  await button('holiday-budget-list').click();
  await button('holiday-budget-view').click();
  const stored=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)),key);
  assert.equal(stored.finBudgets.length,1);
  assert.deepEqual(stored.finBudgets[0].expenseIds,['expense']);
  assert.equal(stored.wish[0].id,'wish');
  assert.equal(stored.finTx.length,4);
  await page.clock.setFixedTime(new Date('2028-04-09T12:00:00Z'));
  await button('holiday-budget-back').click();
  await button('holiday-budget-open').click();
  await form.locator('[name=limit]').fill('7500');
  await form.locator('[name=fund]').selectOption('["cash","fund"]');
  assert.equal(await form.locator('[name=expense]').evaluate(select=>select.selectedOptions.length),0);
  await form.locator('button.pri').click();
  await form.waitFor({state:'hidden'});
  assert.match(await page.locator('#app').innerText(),/Накопичено: 1500.00 UAH/);
  const years=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)).finBudgets,key);
  assert.deepEqual(years.map(row=>[row.day,row.expenseIds]),[['2027-04-10',['expense']],['2028-04-10',[]]]);
  await button('holiday-budget-back').click();
  await button('eedit').click();
  const eventForm=page.locator('[data-form=event-edit]');
  await eventForm.locator('[name=date]').fill('2027-04-11');
  await eventForm.locator('button.pri').click();
  await eventForm.waitFor({state:'hidden'});
  const moved=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)),key);
  assert.equal(moved.events[0].date,'2027-04-11');
  assert.deepEqual(moved.finBudgets,years);
  await button('holiday-budget-list').click();
  await button('holiday-budget-view').click();
  await context.setOffline(true);
  await button('holiday-budget-edit').click();
  await form.locator('[name=note]').fill('K64_PRIVATE_OFFLINE_NOTE');
  await form.locator('button.pri').click();
  await form.waitFor({state:'hidden'});
  assert.match(await page.locator('#app').innerText(),/K64_PRIVATE_OFFLINE_NOTE/);
  await context.setOffline(false);
  await page.reload();
  await button('holiday-budget-list').click();
  await button('holiday-budget-view').click();
  assert.match(await page.locator('#app').innerText(),/K64_PRIVATE_OFFLINE_NOTE/);
  await button('settings').click();
  await page.locator('#mb [data-act=export]').click();
  const [download]=await Promise.all([page.waitForEvent('download'),page.locator('#mb [data-act=dl]').click()]);
  const file=await readFile(await download.path(),'utf8');
  assert.doesNotMatch(file,/K64_PRIVATE_OFFLINE_NOTE/);
  const data=JSON.parse(file).data;
  assert.deepEqual(data.finBudgets,[]);
  assert.equal(data.events[0].id,'holiday');
  if(width===1280){
   const backupPanel=async target=>{
    await target.locator('[data-act=settings]:visible').first().click();
    await target.locator('#mb [data-act=daily-backup]').click();
   };
   await page.keyboard.press('Escape');
   await backupPanel(page);
   const password='synthetic-budget-archive-password';
   const backup=page.locator('[data-form=daily-backup]');
   await backup.locator('[name=password]').fill(password);
   const [encrypted]=await Promise.all([page.waitForEvent('download'),backup.locator('button').click()]);
   const archive=await readFile(await encrypted.path());
   assert.doesNotMatch(archive.toString(),/K64_PRIVATE_OFFLINE_NOTE/);
   const clean=await browser.newContext({viewport:{width,height:880},serviceWorkers:'block'});
   await routes(clean);
   const restored=await clean.newPage();
   await restored.goto(base+'#gifts');
   await backupPanel(restored);
   const restore=restored.locator('[data-form=daily-restore]');
   await restore.locator('[name=file]').setInputFiles({name:'fixture.json',mimeType:'application/json',buffer:archive});
   await restore.locator('[name=password]').fill(password);
   await restore.locator('button').click();
   await restored.locator('#askYes').click();
   await restored.locator('#modal').waitFor({state:'hidden'});
   const recovered=await restored.evaluate(key=>JSON.parse(localStorage.getItem(key)),key);
   assert.equal(recovered.finBudgets.length,2);
   assert.deepEqual(recovered.finBudgets[0].expenseIds,['expense']);
   assert.equal(recovered.finBudgets[1].note,'K64_PRIVATE_OFFLINE_NOTE');
   assert.equal(recovered.finBudgets[1].fundId,'fund');
   assert.equal(recovered.finTx.length,4);
   await clean.close();
  }
  assert.deepEqual(errors,[]);
  await context.close();
  console.log('Chromium '+width+': create, totals, edit, archive, reload, source IDs independent annual occurrences and clean public export');
 }
}finally{await browser.close()}
