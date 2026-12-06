import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
const base=process.env.MP_TEST_URL||'http://127.0.0.1:18827/';
const shots=process.env.MP_SCREENSHOTS;
if(shots)await mkdir(shots,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.MP_CHROMIUM||'/usr/bin/chromium',args:['--no-sandbox','--disable-dev-shm-usage']});
try{
 const ctx=await browser.newContext({viewport:{width:1350,height:950},acceptDownloads:true,timezoneId:'Europe/Kyiv'});
 await ctx.route('**/*',r=>r.request().url().startsWith(base)?r.continue():r.abort());
 const key='miy-prostir-test-v1';
 await ctx.addInitScript(key=>{
  if(localStorage.getItem(key))return;
  const date=new Date().toLocaleDateString('sv-SE');
  localStorage.setItem(key,JSON.stringify({
   homeItems:[{id:'home',homeType:'space',title:'Тестовий дім'},{id:'bath',homeType:'room',spaceId:'home',title:'Ванна'},
    {id:'drill',homeType:'item',title:'Дриль',roomId:'bath',appliance:{status:'Працює',repairs:[{id:'repair-old'}],warranties:[{id:'w-old'}]}}],
   tasks:[{id:'old-task',cat:'home',title:'Стара справа',subs:[],done:false}],
   finAccounts:[{id:'a',cur:'UAH',init:7000000,type:'cash',shared:true}],
   finTx:[{id:'e',type:'expense',date,cur:'UAH',accId:'a',amount:3200000,payee:'Матеріали',scope:'family',status:'posted',tags:[],splits:[],shopIds:[]}]
  }));
 },key);
 const page=await ctx.newPage(),errors=[];
 page.setDefaultTimeout(8000);page.on('pageerror',err=>errors.push(err.message));
 const state=()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)),key);
 const today=await (async()=>{await page.goto(base+'#home');return page.evaluate(()=>new Date().toLocaleDateString('sv-SE'))})();
 const loc=selector=>page.locator(selector);
 const action=name=>loc(`#mb [data-act="${name}"]`).first();
 const submit=name=>loc(`form[data-form="${name}"] button.pri`).click();
 const fill=(form,name,value)=>loc(`[data-form="${form}"] [name="${name}"]`).fill(value);
 await loc('[data-act="home41-tab"][data-v="repair"]').first().click();
 await loc('[data-act="renovation-presets"]').click();
 await action('renovation-preset').click();
 await fill('renovation-save','title','Ремонт ванної');
 await loc('[data-form="renovation-save"] [name="spaceId"]').selectOption('home');
 await loc('[data-form="renovation-save"] [name="room"][value="bath"]').check();
 await loc('[data-form="renovation-save"] [name="status"]').selectOption('У роботі');
 await fill('renovation-save','budget','50000');
 await submit('renovation-save');
 const project=async()=> (await state()).homeItems.find(row=>row.renovation);
 const id=(await project()).id;
 assert.equal((await project()).renovation.stages.length,5);
 await loc('#mb [data-act="renovation-task"]').first().click();
 await fill('renovation-task','title','Пофарбувати стелю');
 await fill('renovation-task','due',today);
 await submit('renovation-task');
 const task=(await state()).tasks.find(row=>row.title==='Пофарбувати стелю');
 assert.ok(task);
 const openPart=async kind=>loc('#mb [data-act="renovation-part"]').evaluateAll((buttons,kind)=>buttons.find(button=>{
  const key=JSON.parse(button.dataset.id);return key[1]===kind&&!key[2];
 }).click(),kind);
 await openPart('materials');
 await fill('renovation-part','title','Покриття');
 await fill('renovation-part','need','12');await fill('renovation-part','bought','8');
 await loc('[data-form="renovation-part"] [name="unit"]').selectOption('м²');
 await submit('renovation-part');
 await page.getByText('Залишилося 4 м²',{exact:false}).waitFor();
 await loc('#mb article').filter({has:page.getByRole('heading',{name:'Покриття',exact:true})}).getByRole('button',{name:'Додати до покупок'}).click();
 await submit('renovation-buy');
 assert.equal((await state()).shop.filter(row=>row.name==='Покриття').length,1);
 assert.equal((await state()).stock.length,0);
 await loc('#mb [data-act="renovation-link"][data-v="finTx"]').click();
 await loc('[data-form="renovation-link"] [name="finTx"]').selectOption('e');
 await submit('renovation-link');
 assert.match(await loc('#mb [data-renovation-actual]').innerText(),/32[\s\u00a0\u202f]000/);
 assert.match(await loc('#mb [data-renovation-remaining]').innerText(),/18[\s\u00a0\u202f]000/);
 for(const title of ['Перший','Другий','Третій']){
  await openPart('offers');await fill('renovation-part','title',title);await fill('renovation-part','amount','10000');
  await submit('renovation-part');
 }
 assert.equal((await project()).renovation.offers.length,3);
 assert.equal((await state()).finTx.length,1);
 await page.goto(base+'#tasks');
 await loc(`[data-act="tedit"][data-id="${task.id}"]`).first().waitFor();
 await page.goto(base+'#calendar');
 await loc(`[data-act="cedit"][data-id="t:${task.id}"],[data-act="tedit"][data-id="${task.id}"]`).first().waitFor();
 await page.goto(base+'#home');
 await loc('[data-act="home41-tab"][data-v="repair"]').first().click();
 if(shots)await page.screenshot({path:shots+'/desktop-renovation.png',fullPage:true});
 await loc(`[data-act="renovation-open"][data-id="${id}"]`).first().click();
 await page.setViewportSize({width:390,height:844});
 if(shots)await page.screenshot({path:shots+'/mobile-project.png',fullPage:true});
 await action('renovation-finish').click();
 await loc('[data-form="renovation-finish"] [name="item"]').selectOption('drill');
 await loc('[data-form="renovation-finish"] [name="confirm"]').check();
 await submit('renovation-finish');
 assert.equal((await project()).renovation.status,'Завершено');
 assert.equal((await project()).itemIds[0],'drill');
 assert.equal((await state()).tasks.find(row=>row.id===task.id).done,false);
 await page.keyboard.press('Escape');
 await page.evaluate(()=>document.querySelector('#setBtn').click());
 await loc('#mb [data-act="daily-backup"]').click();
 const backup=loc('[data-form="daily-backup"]');
 await backup.locator('input').fill('renovation-test-only');
 const [download]=await Promise.all([page.waitForEvent('download'),backup.locator('button').click()]);
 const encrypted=await readFile(await download.path(),'utf8');
 assert.ok(!encrypted.includes('Ремонт ванної'));
 const restored=await page.evaluate(async encrypted=>{
  const data=await MPProductivity.decodeBackup(encrypted,'renovation-test-only');
  const source=data.state.homeItems.find(row=>row.renovation);
  data.state.homeItems.push({...source,id:'restored-project',title:'Відновлений ремонт'});
  return MPProductivity.encodeBackup(data,'renovation-test-only');
 },encrypted);
 const restore=loc('[data-form="daily-restore"]');
 await restore.locator('[name="file"]').setInputFiles({name:'backup.json',mimeType:'application/json',buffer:Buffer.from(restored)});
 await restore.locator('[name="password"]').fill('renovation-test-only');
 await restore.locator('button').first().click();
 await loc('#ask button').last().click();
 await loc('#mb form[data-form="daily-restore"]').waitFor({state:'hidden'});
 assert.ok((await state()).homeItems.some(row=>row.id==='restored-project'));
 await loc(`[data-act="renovation-open"][data-id="${id}"]`).first().click();
 await page.evaluate(()=>navigator.serviceWorker.ready);
 await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
 await ctx.setOffline(true);
 await action('renovation-archive').click();
 await page.reload();await loc('.home-hero').waitFor();
 assert.equal((await project()).renovation.status,'В архіві');
 assert.equal((await project()).renovation.stages.length,5);
 assert.equal((await state()).homeItems.find(row=>row.id==='drill').appliance.repairs[0].id,'repair-old');
 assert.deepEqual(errors,[]);
 console.log('Chromium 4.4: five stages, shared task/calendar ID, 12−8 m², 50,000−32,000 UAH, three offers, finish/inventory, offline and 4.3 fixture');
}finally{await browser.close()}
