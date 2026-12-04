import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
const base=process.env.MP_TEST_URL||'http://127.0.0.1:18816/',shots=process.env.MP_SCREENSHOTS;
if(shots)await mkdir(shots,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.MP_CHROMIUM||'/usr/bin/chromium',headless:true,
 args:['--no-sandbox','--disable-dev-shm-usage','--no-zygote','--single-process']});
const key='miy-prostir-test-v1';
try{
 const context=await browser.newContext({viewport:{width:1440,height:960},acceptDownloads:true,timezoneId:'Europe/Kyiv'});
 await context.route('**/*',route=>route.request().url().startsWith(base)?route.continue():route.abort());
 await context.addInitScript(key=>{
  if(localStorage.getItem(key))return;
  const start=new Date().toLocaleDateString('sv-SE');
  localStorage.setItem(key,JSON.stringify({finSet:[{id:'main',cur:'UAH',monthStart:1,rates:{},onboarded:true}],
   finAccounts:[{id:'bank',name:'Особиста картка',cur:'UAH',shared:false,type:'bank',init:200000,isDefault:true},
    {id:'cash',name:'Каса',cur:'UAH',shared:false,type:'cash',init:1000000}],
   finReserves:[{id:'cash',accId:'cash',scope:'personal',cur:'UAH',buckets:{trip:{id:'trip',title:'Подорож',kind:'fund',mode:'virtual',status:'active'}},events:[]}],
   finDebts:[{id:'loan-test',kind:'loan',title:'Кредит на обладнання',scope:'personal',direction:'owed',opening:40000,cur:'UAH',status:'active',
    start,terms:[{id:start,date:start,principal:40000,interest:0,fee:0}]}]}));
 },key);
 const page=await context.newPage();page.setDefaultTimeout(9000);
 const errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto(base+'#fin');
 await page.evaluate(()=>navigator.serviceWorker.ready);
 await page.reload();await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
 const click=(action,value)=>page.locator(`[data-act="${action}"]${value?'[data-v="'+value+'"]':''}`).last().click();
 const field=name=>page.locator('#mb [name="'+name+'"]');
 const submit=()=>page.locator('#mb form button.pri').click();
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
 await click('ftab','subscriptions');await click('rec-new','sub');
 await field('title').fill('Відеосервіс Тест');await field('amount').fill('250');await field('accId').selectOption('bank');await submit();
 assert.equal((await state()).finTx.length,0);
 await shot('subscriptions');
 await click('ftab','finance-agenda');
 const occurrence=()=>page.getByRole('button',{name:'Відеосервіс Тест',exact:true}).first().click();
 await occurrence();await click('rec-confirm');await field('amount').fill('100');await submit();
 assert.equal((await state()).finTx[0].amount,10000);
 await occurrence();
 assert.match(await page.locator('#mb').innerText(),/Частково сплачено/);
 await click('rec-confirm');await submit();
 assert.equal((await state()).finTx.reduce((sum,row)=>sum+row.amount,0),25000);
 await occurrence();
 assert.match(await page.locator('#mb').innerText(),/Сплачено/);
 await page.keyboard.press('Escape');
 await click('ftab','pay');await click('rec-new','saving');
 await field('title').fill('Щомісяця на подорож');await field('amount').fill('2000');await field('reserveId').selectOption('trip');await submit();
 await shot('regular-payments');
 await click('ftab','finance-agenda');
 await page.getByRole('button',{name:'Щомісяця на подорож',exact:true}).first().click();
 await click('rec-confirm');await submit();
 assert.equal((await state()).finReserves[0].events[0].legs[0].delta,200000);
 assert.equal((await state()).finTx.length,2);
 await shot('agenda');
 await page.getByRole('button',{name:'Кредит на обладнання',exact:true}).first().click();
 await click('rec-debt-pay');await submit();
 assert.equal((await state()).finTx.filter(row=>row.debtId==='loan-test').length,1);
 await click('ftab','overview');await shot('overview');
 await page.evaluate(()=>document.querySelector('#setBtn').click());
 await page.locator('#mb [data-act=export]').click();
 assert.ok(!(await page.locator('#expT').inputValue()).includes('Відеосервіс Тест'));
 await page.locator('#mb [data-act=daily-backup]').click();
 const backup=page.locator('[data-form=daily-backup]');
 await backup.locator('input').fill('fictional-test-stage35');
 const [download]=await Promise.all([page.waitForEvent('download'),backup.locator('button').click()]);
 const encrypted=await readFile(await download.path(),'utf8');
 const before=await state();
 const decoded=await page.evaluate(async data=>window.MPProductivity.decodeBackup(data,'fictional-test-stage35'),encrypted);
 assert.deepEqual(decoded.state.finPay,before.finPay);
 const restore=page.locator('[data-form=daily-restore]');
 await restore.locator('input[name=file]').setInputFiles({name:'backup.json',mimeType:'application/json',buffer:Buffer.from(encrypted)});
 await restore.locator('input[name=password]').fill('fictional-test-stage35');
 await restore.locator('button').click();await page.locator('#ask button').last().click();
 await page.locator('#modal').waitFor({state:'hidden'});
 await context.setOffline(true);await page.reload();
 await page.locator('[data-act=ftab][data-v=subscriptions]').last().waitFor();
 assert.deepEqual((await state()).finTx,before.finTx);
 assert.deepEqual((await state()).finReserves,before.finReserves);
 assert.deepEqual(errors,[]);
 console.log('Chromium 3.5: series, partial/full payment, private export, savings, debt via agenda, encrypted restore and offline restart');
}finally{await browser.close()}
