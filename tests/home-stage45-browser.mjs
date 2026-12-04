import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
const base=process.env.MP_TEST_URL||'http://127.0.0.1:18828/';
const shots=process.env.MP_SCREENSHOTS;
if(shots)await mkdir(shots,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.MP_CHROMIUM||'/usr/bin/chromium',args:['--no-sandbox','--disable-dev-shm-usage']});
try{
 const ctx=await browser.newContext({viewport:{width:1350,height:950},acceptDownloads:true,timezoneId:'Europe/Kyiv'});
 await ctx.route('**/*',route=>route.request().url().startsWith(base)?route.continue():route.abort());
 const key='miy-prostir-test-v1';
 await ctx.addInitScript(key=>{
  if(localStorage.getItem(key))return;
  const date=new Date().toLocaleDateString('sv-SE');
  localStorage.setItem(key,JSON.stringify({
   homeItems:[{id:'h',homeType:'space',title:'Квартира'},{id:'h2',homeType:'space',title:'Друга квартира'},
    {id:'r',homeType:'room',title:'Кухня',spaceId:'h'},
    {id:'old-renovation',title:'Старий ремонт',spaceId:'h',renovation:{currency:'UAH',stages:[]}},
    {id:'old-appliance',homeType:'item',title:'Стара техніка',roomId:'r',appliance:{status:'Працює'}}],
   tasks:[{id:'old-chore',title:'Стара справа',cat:'home',subs:[],chore:{segments:[{at:0,start:date,title:'Стара справа',mode:'once',every:1,unit:'day',times:[],days:[]}]},choreMarks:{0:{status:'done'}}}],
   finAccounts:[{id:'account',name:'Тестовий рахунок',cur:'UAH',init:500000,shared:true,type:'cash'}],
   finTx:[{id:'receipt',type:'expense',status:'posted',date,accId:'account',cur:'UAH',amount:120000,scope:'family',tags:[],splits:[],shopIds:[]}]
  }));
 },key);
 const page=await ctx.newPage(),errors=[];
 page.setDefaultTimeout(9000);page.on('pageerror',error=>errors.push(error.message));
 const stored=()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)),key);
 const today=await (async()=>{await page.goto(base+'#home');return page.evaluate(()=>new Date().toLocaleDateString('sv-SE'))})();
 const plus=delta=>page.evaluate(([date,n])=>MPChores.plus(date,n),[today,delta]);
 const action=name=>page.locator(`#mb [data-act="${name}"]`).first();
 const field=(form,name)=>page.locator(`[data-form="${form}"] [name="${name}"]`);
 const submit=form=>page.locator(`[data-form="${form}"] button.pri`).click();
 const service=async()=> (await stored()).homeItems.find(row=>row.utility);
 await page.locator('[data-act="home41-tab"][data-v="utility"]').first().click();
 await page.locator('[data-act="utility-new"]').click();
 await field('utility-save','title').fill('Світло');
 await field('utility-save','space').selectOption('h');
 await field('utility-save','private').uncheck();
 await field('utility-save','provider').fill('Тестовий постачальник');
 await field('utility-save','account').fill('SECRET-ACCOUNT-45');
 await submit('utility-save');
 const id=(await service()).id;
 await action('utility-meter').click();
 await field('utility-meter','title').fill('Лічильник');
 await field('utility-meter','installed').fill(await plus(-2));
 await field('utility-meter','inspection').fill(await plus(14));
 await field('utility-meter','initial').fill('1250');
 await submit('utility-meter');
 await action('utility-reading').click();
 await field('utility-reading','value').fill('1420');
 await submit('utility-reading');
 await page.getByText('Спожито 170',{exact:false}).waitFor();
 await action('utility-reading').click();
 await field('utility-reading','date').fill(await plus(1));
 await field('utility-reading','value').fill('1300');
 await submit('utility-reading');
 await page.getByText('Значення зменшилося',{exact:false}).waitFor();
 await page.keyboard.press('Escape');
 await page.locator(`[data-act="utility-open"][data-id="${id}"]`).first().click();
 await action('utility-tariff').click();
 await field('utility-tariff','zone').selectOption('Загальна');
 await field('utility-tariff','start').fill(await plus(-2));
 await field('utility-tariff','price').fill('4,32');
 await submit('utility-tariff');
 await action('utility-bill').click();
 await field('utility-bill','from').fill(await plus(-2));
 await field('utility-bill','to').fill(today);
 await field('utility-bill','official').fill('2000');
 await submit('utility-bill');
 for(let n=0;n<2;n++){
  await action('utility-allocate').click();
  await field('utility-allocate','tx').selectOption('receipt');
  await submit('utility-allocate');
 }
 assert.match(await page.locator('[data-utility-outstanding]').innerText(),/800/);
 assert.equal((await stored()).finTx.length,1);
 assert.equal((await service()).utility.bills[0].allocations.receipt,120000);
 assert.equal((await service()).utility.bills[0].estimate,73440);
 await page.locator('#mb [data-act="utility-bill"]').last().click();
 await field('utility-bill','official').fill('1000');
 await submit('utility-bill');
 await page.getByText('Переплата',{exact:true}).waitFor();
 await page.locator('#mb [data-act="utility-reminder"][data-v^="inspection:"]').click();
 await submit('utility-reminder');
 assert.ok((await stored()).tasks.some(task=>task.title.startsWith('Повірка лічильника')));
 await page.keyboard.press('Escape');
 await page.locator('[data-act="utility-new"]').click();
 await field('utility-save','title').fill('Вода');
 await field('utility-save','space').selectOption('h2');
 await field('utility-save','provider').fill('Другий постачальник');
 await submit('utility-save');
 await page.keyboard.press('Escape');
 await field('utility-filter','home').selectOption('h');
 await submit('utility-filter');
 assert.equal(await page.locator('.home-tile').getByText('Вода',{exact:true}).count(),0);
 assert.equal(await page.locator('.home-tile').getByText('Світло',{exact:true}).count(),1);
 await page.goto(base+'#today');
 await page.locator('[data-act="wedit"]').first().click();
 await page.locator('[data-act="wshow"][data-id="utilInspection"]').click();
 await page.locator('[data-w="utilInspection"]').getByText('Лічильник',{exact:false}).waitFor();
 await page.goto(base+'#home');
 await page.locator('[data-act="home41-tab"][data-v="utility"]').first().click();
 if(shots)await page.screenshot({path:shots+'/desktop-utilities.png',fullPage:true});
 const [download]=await Promise.all([page.waitForEvent('download'),page.locator('[data-act="utility-export"][data-v="json"]').click()]);
 const exported=await readFile(await download.path(),'utf8');
 assert.ok(!exported.includes('SECRET-ACCOUNT-45'));
 assert.equal(JSON.parse(exported).schema,1);
 await page.evaluate(()=>document.querySelector('#setBtn').click());
 await page.locator('#mb [data-act="daily-backup"]').click();
 const backup=page.locator('[data-form="daily-backup"]');
 await backup.locator('input').fill('utility-test-only');
 const [backupFile]=await Promise.all([page.waitForEvent('download'),backup.locator('button').click()]);
 const encrypted=await readFile(await backupFile.path(),'utf8');
 assert.ok(!encrypted.includes('SECRET-ACCOUNT-45'));
 const data=await page.evaluate(async encrypted=>{
  const payload=await MPProductivity.decodeBackup(encrypted,'utility-test-only');
  const record=payload.state.homeItems.find(row=>row.utility?.account==='SECRET-ACCOUNT-45');
  payload.state.homeItems.push({...record,id:'utility-restored',title:'Відновлена послуга',private:true,utility:{...record.utility,bills:[]}});
  return MPProductivity.encodeBackup(payload,'utility-test-only');
 },encrypted);
 const restore=page.locator('[data-form="daily-restore"]');
 await restore.locator('[name="file"]').setInputFiles({name:'utilities-backup.json',mimeType:'application/json',buffer:Buffer.from(data)});
 await restore.locator('[name="password"]').fill('utility-test-only');
 await restore.locator('button').first().click();
 await page.locator('#ask button').last().click();
 await restore.waitFor({state:'hidden'});
 assert.ok((await stored()).homeItems.some(row=>row.id==='utility-restored'));
 await page.locator(`[data-act="utility-open"][data-id="${id}"]`).first().click();
 await page.setViewportSize({width:390,height:844});
 await action('utility-reading').click();
 if(shots)await page.screenshot({path:shots+'/mobile-reading.png',fullPage:true});
 await page.evaluate(()=>navigator.serviceWorker.ready);
 await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
 await ctx.setOffline(true);
 await field('utility-reading','date').fill(await plus(1));
 await field('utility-reading','value').fill('1440');
 await submit('utility-reading');
 await page.reload();
 await page.locator('.home-hero').waitFor();
 assert.ok((await service()).utility.meters[0].readings.some(row=>row.value==='1440'));
 assert.ok((await stored()).homeItems.find(row=>row.id==='old-renovation').renovation);
 assert.ok((await stored()).tasks.find(row=>row.id==='old-chore').choreMarks[0]);
 assert.deepEqual(errors,[]);
 console.log('Chromium 4.5: 170 kWh, negative reading blocked, exact tariff, partial and repeated payment, overpayment, verification task, sanitized export, offline and 4.4 data');
}finally{await browser.close()}
