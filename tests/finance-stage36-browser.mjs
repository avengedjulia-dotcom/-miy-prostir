import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
const base=process.env.MP_TEST_URL||'http://127.0.0.1:18818/',shots=process.env.MP_SCREENSHOTS;
if(shots)await mkdir(shots,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.MP_CHROMIUM||'/usr/bin/chromium',headless:true,
 args:['--no-sandbox','--disable-dev-shm-usage','--no-zygote','--single-process']});
const key='miy-prostir-test-v1';
try{
 const context=await browser.newContext({viewport:{width:1440,height:960},acceptDownloads:true});
 await context.route('**/*',route=>route.request().url().startsWith(base)?route.continue():route.abort());
 await context.addInitScript(key=>{
  if(localStorage.getItem(key))return;
  const date=new Date().toLocaleDateString('sv-SE'),later=new Date();
  later.setDate(later.getDate()+3);
  const future=later.toLocaleDateString('sv-SE');
  const account=(id,name,init,shared=true)=>({id,name,init,shared,cur:'UAH',type:'bank'});
  const tx=(id,type,amount,extra)=>({id,type,amount,date,cur:'UAH',accId:'cash',scope:'family',...extra});
  localStorage.setItem(key,JSON.stringify({
   finSet:[{id:'main',cur:'UAH',monthStart:1,rates:{},onboarded:true}],
   finAccounts:[account('cash','Спільний рахунок',2000000),account('other','Каса',0),account('private','Особистий рахунок',100000,false)],
   finTx:[tx('salary','income',5000000,{catId:'i-salary'}),tx('purchase','expense',2000000,{catId:'e-food',payee:'Вигаданий супермаркет'}),
    tx('transfer','transfer',500000,{accTo:'other',amountTo:500000}),
    tx('repayment','debtOut',330000,{debtRole:'repay',principal:300000,interest:30000,fee:0}),
    tx('private','expense',10000,{accId:'private',scope:'personal',payee:'ПРИВАТНА ЗАКУПІВЛЯ'}),
    tx('future','expense',500000,{date:future,status:'planned',catId:'e-home'})],
   finReserves:[{id:'cash',accId:'cash',scope:'family',cur:'UAH',buckets:{trip:{id:'trip',title:'Подорож',kind:'fund',mode:'virtual',status:'active'}},
    events:[{id:'start',date,legs:[{id:'trip',delta:500000}]}]}]
  }));
 },key);
 const page=await context.newPage();page.setDefaultTimeout(10000);
 const errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto(base+'#fin');
 await page.evaluate(()=>navigator.serviceWorker.ready);
 await page.reload();await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
 const click=(action,value)=>page.locator(`[data-act="${action}"]${value?'[data-v="'+value+'"]':''}`).first().click();
 const state=()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)),key);
 const shot=async name=>{
  if(!shots)return;
  for(const [label,width,height] of [['desktop',1440,960],['mobile',390,844]]){
   await page.setViewportSize({width,height});
   await page.evaluate(()=>{
    window.scrollTo(0,0);document.querySelector('#toast')?.classList.remove('show');
    const tabs=document.querySelector('.fsub'),active=tabs?.querySelector('[aria-pressed=true]');
    if(active)tabs.scrollLeft+=active.getBoundingClientRect().left-tabs.getBoundingClientRect().left;
   });
   await page.screenshot({path:`${shots}/${label}-${name}.png`,animations:'disabled'});
  }
  await page.setViewportSize({width:1440,height:960});
 };
 await click('ftab','fana');await click('fscope','family');
 assert.match(await page.locator('#app').innerText(),/26[\s\u00A0]*700/);
 await shot('analytics');
 const report=page.locator('[data-form=analytics-filter]');
 await report.locator('[name=view]').selectOption('expense');await report.locator('button.pri').click();
 await click('analysis-category');
 assert.ok(!(await page.locator('#mb').innerText()).includes('ПРИВАТНА ЗАКУПІВЛЯ'));
 await page.keyboard.press('Escape');
 await shot('categories');
 for(const view of ['income','budget','accounts','funds','debt','subscriptions','trends','net']){
  await report.locator('[name=view]').selectOption(view);
  await report.locator('button.pri').click();
  assert.equal(await report.locator('[name=view]').inputValue(),view);
 }
 await click('ftab','forecast');
 await page.getByRole('heading',{name:'Скільки можна витрачати до зарплати?'}).waitFor();
 assert.match(await page.locator('#app').innerText(),/5[\s\u00A0]*000/);
 await shot('forecast');
 const before=await state();
 await click('ftab','scenario');await click('scenario-new');
 const form=page.locator('[data-form=scenario-save]');
 await form.locator('[name=title]').fill('Приватний сценарій покупки');await form.locator('[name=amount]').fill('20000');
 await form.locator('button.pri').click();
 await page.locator('[data-form=scenario-compare] input[type=checkbox]').check();
 await page.locator('[data-form=scenario-compare] button').last().click();
 await page.getByText('Приватний сценарій покупки',{exact:true}).first().waitFor();
 const saved=await state();
 assert.deepEqual(saved.finTx,before.finTx);
 assert.deepEqual(saved.finReserves,before.finReserves);
 assert.deepEqual(saved.finDebts,before.finDebts);
 assert.equal(saved.prefs.financeScenarios.length,1);
 await shot('scenarios');
 await click('scenario-buy');await form.locator('[name=amount]').fill('15000');await form.locator('[name=account]').selectOption('cash');
 await form.locator('button.pri').click();
 await page.getByRole('heading',{name:'Оцінка великої покупки'}).waitFor();
 await page.keyboard.press('Escape');
 await page.evaluate(()=>document.querySelector('#setBtn').click());
 await page.locator('#mb [data-act=export]').click();
 const exposed=await page.locator('#expT').inputValue();
 assert.ok(!exposed.includes('Приватний сценарій покупки'));assert.ok(!exposed.includes('ПРИВАТНА ЗАКУПІВЛЯ'));
 await page.locator('#mb [data-act=daily-backup]').click();
 const backup=page.locator('[data-form=daily-backup]');
 await backup.locator('input').fill('fictional-stage36-backup');
 const [download]=await Promise.all([page.waitForEvent('download'),backup.locator('button').click()]);
 const encrypted=await readFile(await download.path(),'utf8');
 const decoded=await page.evaluate(async data=>window.MPProductivity.decodeBackup(data,'fictional-stage36-backup'),encrypted);
 assert.equal(decoded.prefs.financeScenarios[0].title,'Приватний сценарій покупки');
 const restore=page.locator('[data-form=daily-restore]');
 await restore.locator('input[name=file]').setInputFiles({name:'backup.json',mimeType:'application/json',buffer:Buffer.from(encrypted)});
 await restore.locator('input[name=password]').fill('fictional-stage36-backup');
 await restore.locator('button').click();await page.locator('#ask button').last().click();
 await page.locator('#modal').waitFor({state:'hidden'});
 await context.setOffline(true);await page.reload();
 await page.locator('[data-act=ftab][data-v=forecast]').first().waitFor();
 assert.deepEqual((await state()).prefs.financeScenarios,saved.prefs.financeScenarios);
 assert.deepEqual(errors,[]);
 console.log('Chromium analytics, filtered source records, forecast, isolated scenario, purchase, encrypted backup and offline reload');
}finally{await browser.close()}
