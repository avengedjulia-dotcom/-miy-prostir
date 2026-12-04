import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const base=process.env.MP_TEST_URL||'http://127.0.0.1:18826/';
const shots=process.env.MP_SCREENSHOTS;
if(shots)await mkdir(shots,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.MP_CHROMIUM||'/usr/bin/chromium',args:['--no-sandbox','--disable-dev-shm-usage']});
try{
 const context=await browser.newContext({viewport:{width:1350,height:950},acceptDownloads:true,timezoneId:'Europe/Kyiv'});
 await context.route('**/*',route=>route.request().url().startsWith(base)?route.continue():route.abort());
 const profile='miy-prostir-test-v1';
 await context.addInitScript(profile=>{
  if(localStorage.getItem(profile))return;
  const date=new Date().toLocaleDateString('sv-SE');
  localStorage.setItem(profile,JSON.stringify({
   homeItems:[{id:'h',homeType:'space',title:'Тестовий дім'},{id:'r',homeType:'room',title:'Кухня',spaceId:'h'},
    {id:'c',homeType:'room',title:'Комора',spaceId:'h'},
    {id:'washer',homeType:'item',title:'Пральна машина',roomId:'r',cost:100000,currency:'UAH',txIds:['receipt']},
    {id:'dryer',homeType:'item',title:'Сушильна машина',roomId:'r',txIds:['receipt']}],
   tasks:[{id:'old-chore',title:'Стара справа',cat:'home',subs:[],chore:{segments:[{at:0,start:date,title:'Стара справа',mode:'once',every:1,unit:'day',times:[],days:[]}]},choreMarks:{0:{status:'done',completedOn:date}}}],
   finSet:[{id:'main',cur:'UAH',onboarded:true}],
   finAccounts:[{id:'account',name:'Тестовий рахунок',cur:'UAH',init:500000,shared:true,type:'cash'}],
   finTx:[{id:'receipt',type:'expense',status:'posted',date,accId:'account',cur:'UAH',amount:100000,scope:'family',tags:[],splits:[],shopIds:[]}]
  }));
 },profile);
 const page=await context.newPage(),errors=[];
 page.setDefaultTimeout(8000);page.on('pageerror',error=>errors.push(error.message));
 const store=()=>page.evaluate(profile=>JSON.parse(localStorage.getItem(profile)),profile);
 const record=async(kind,fields)=>{
  await page.locator('[data-act="device-record-edit"]').filter({visible:true}).evaluateAll((buttons,kind)=>buttons.find(button=>JSON.parse(button.dataset.id)[1]===kind).click(),kind);
  const form=page.locator('[data-form="device-record"]');
  for(const [name,value] of Object.entries(fields))await form.locator(`[name="${name}"]`).fill(value);
  await form.getByRole('button',{name:'Зберегти'}).click();
  await form.waitFor({state:'hidden'});
 };
 const from=async id=>{
  await page.locator('[data-act="home41-tab"][data-v="items"]').first().click();
  await page.locator(`.home-tile [data-act="home41-detail"][data-id="${id}"]`).click();
  await page.locator('[data-act="device-edit"]').click();
  return page.locator('[data-form="device-save"]');
 };
 const saveDevice=async(form)=>{
  await form.getByRole('button',{name:'Зберегти'}).click();
  await form.waitFor({state:'hidden'});
 };
 await page.goto(base+'#home');
 const first=await from('washer');
 await first.locator('[name="maker"]').fill('Тестова марка');
 await first.locator('[name="serial"]').fill('PRIVATE-SERIAL-TEST');
 await saveDevice(first);
 let state=await store();
 assert.equal(state.homeItems.filter(row=>row.id==='washer').length,1);
 assert.equal(state.homeItems.find(row=>row.id==='washer').cost,100000);
 const future=await page.evaluate(()=>MPChores.plus(new Date().toLocaleDateString('sv-SE'),14));
 await record('warranties',{end:future,organization:'Тестовий сервіс',document:'https://example.test/warranty'});
 await page.getByText('Скоро завершиться',{exact:false}).first().waitFor();
 await record('faults',{description:'Шум у барабані'});
 await record('repairs',{description:'Заміна підшипника',end:future,result:'Відремонтовано'});
 await record('supplies',{title:'Фільтр'});
 await page.locator('[data-act="device-record-open"]').evaluateAll(buttons=>buttons.find(button=>JSON.parse(button.dataset.id)[1]==='supplies').click());
 await page.locator('[data-act="device-shopping"]').click();
 await page.locator('[data-form="device-shopping"] button.pri').click();
 state=await store();
 assert.equal(state.shop.filter(row=>row.name==='Фільтр').length,1);
 assert.equal(state.stock.length,0);
 await page.locator('[data-act="device-service-presets"]').click();
 await page.locator('[data-act="device-service-preset"]').first().click();
 await page.locator('[data-form="chore-rule"] button.pri').click();
 state=await store();
 const root=state.tasks.find(row=>row.chore?.deviceId==='washer');
 assert.ok(root);
 await page.goto(base+'#calendar');
 const id=root.id+':chore:0';
 await page.locator(`[data-act="cedit"][data-id="t:${id}"],[data-act="tedit"][data-id="${id}"]`).first().waitFor();
 await page.goto(base+'#tasks');
 await page.locator(`[data-act="tdone"][data-id="${id}"]`).first().click();
 const service=(await store()).tasks.find(row=>row.id===root.id);
 assert.equal(service.choreMarks[0].status,'done');
 assert.equal(await page.evaluate(service=>MPChores.resolve(service,1).due,service),
  await page.evaluate(day=>MPChores.plus(day,30),service.choreMarks[0].completedOn));
 await page.goto(base+'#today');
 await page.locator('[data-act="wedit"]').first().click();
 await page.locator('[data-act="wshow"][data-id="deviceWarranty"]').click();
 await page.locator('[data-w="deviceWarranty"]').getByText('Пральна машина',{exact:false}).waitFor();
 await page.goto(base+'#home');
 await saveDevice(await from('dryer'));
 await page.keyboard.press('Escape');
 await page.locator('[data-act="home41-tab"][data-v="appliances"]').first().click();
 assert.match(await page.locator('[data-device-total]').innerText(),/1[\s\u00a0]000/);
 if(shots)await page.screenshot({path:shots+'/desktop-appliances.png',fullPage:true});
 await page.locator('[data-act="device-open"][data-id="washer"]').first().click();
 await page.locator('#mb [data-act="device-edit"]').click();
 const edit=page.locator('[data-form="device-save"]');
 await edit.locator('[name="roomId"]').selectOption('c');
 await edit.locator('[name="status"]').selectOption('Списано');
 await saveDevice(edit);
 state=await store();
 const washer=state.homeItems.find(row=>row.id==='washer');
 assert.equal(washer.roomId,'c');assert.equal(washer.appliance.repairs.length,1);
 assert.equal(washer.appliance.status,'Списано');
 assert.ok(state.tasks.find(row=>row.id==='old-chore').choreMarks[0]);
 await page.setViewportSize({width:390,height:844});
 if(shots)await page.screenshot({path:shots+'/mobile-appliance.png',fullPage:true});
 await page.locator('#mb [data-act="home41-detail"]').click();
 await page.locator('#mb [data-act="home41-archive"]').click();
 assert.ok((await store()).homeItems.find(row=>row.id==='washer').archived);
 assert.equal((await store()).finTx.find(tx=>tx.id==='receipt').amount,100000);
 await page.setViewportSize({width:1340,height:950});
 await page.locator('#q').fill('Тестова марка');
 await page.locator('#sres').getByText('Пральна машина',{exact:true}).first().waitFor();
 await page.locator('#q').fill('PRIVATE-SERIAL-TEST');
 await page.getByText('Пральна машина',{exact:true}).filter({visible:true}).first().waitFor();
 assert.equal(await page.locator('#sres [data-act="stage-search-open"]').count(),0);
 await page.locator('#q').fill('');
 await page.evaluate(()=>document.querySelector('#setBtn').click());
 await page.locator('#mb [data-act="export"]').click();
 assert.ok(!(await page.locator('#expT').inputValue()).includes('PRIVATE-SERIAL-TEST'));
 await page.locator('#mb [data-act="daily-backup"]').click();
 const backup=page.locator('[data-form="daily-backup"]');
 await backup.locator('input').fill('example-offline-test');
 const [download]=await Promise.all([page.waitForEvent('download'),backup.locator('button').click()]);
 const encrypted=await readFile(await download.path(),'utf8');
 assert.ok(!encrypted.includes('PRIVATE-SERIAL-TEST'));
 assert.equal(await page.evaluate(async encrypted=>(await MPProductivity.decodeBackup(encrypted,'example-offline-test')).state.homeItems.find(row=>row.id==='washer').appliance.serial,encrypted),'PRIVATE-SERIAL-TEST');
 await page.evaluate(()=>navigator.serviceWorker.ready);
 await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
 await context.setOffline(true);
 await page.reload();
 await page.locator('.home-hero').waitFor();
 assert.equal((await store()).homeItems.find(row=>row.id==='washer').appliance.repairs.length,1);
 assert.deepEqual(errors,[]);
 console.log('Chromium 4.3: same inventory ID, warning, task/calendar completion, repair, purchase, 1,000 UAH deduplication, move/archive status, export, encryption and offline');
}finally{await browser.close()}
