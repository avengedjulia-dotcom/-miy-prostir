import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
const base=new URL(process.env.MP_TEST_URL||'http://127.0.0.1:18814/').href;
const shots=process.env.MP_SCREENSHOTS;
if(shots)await mkdir(shots,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.MP_CHROMIUM||'/usr/bin/chromium',headless:true,
 args:['--no-sandbox','--disable-dev-shm-usage','--no-zygote','--single-process']});
const key='miy-prostir-test-v1';
try{
 const context=await browser.newContext({viewport:{width:1440,height:960},acceptDownloads:true});
 await context.route('**/*',route=>route.request().url().startsWith(base)?route.continue():route.abort());
 await context.addInitScript(key=>{
  if(localStorage.getItem(key))return;
  localStorage.setItem(key,JSON.stringify({
   people:[{id:'a',name:'Олена'},{id:'b',name:'Богдан'},{id:'c',name:'Кіра'}],
   finSet:[{id:'main',cur:'UAH',monthStart:1,rates:{},onboarded:true}],
   finAccounts:[{id:'bank',name:'Готівка',cur:'UAH',shared:false,type:'cash',init:500000,isDefault:true}],
   finReserves:[{id:'bank',accId:'bank',scope:'personal',cur:'UAH',buckets:{credit:{id:'credit',title:'Для кредиту',kind:'envelope',status:'active'}},
    events:[{id:'reserve-opening',date:'2025-01-01',legs:[{id:'credit',delta:300000}]}]}]
  }));
 },key);
 const page=await context.newPage();page.setDefaultTimeout(8500);
 const errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto(base+'#fin');
 await page.evaluate(()=>navigator.serviceWorker.ready);
 await page.reload();await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
 const click=(action,value)=>page.locator(`[data-act="${action}"]${value?'[data-v="'+value+'"]':''}`).first().click();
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
 await click('ftab','debts');await click('debt-new','debt');
 await field('title').fill('Позика на ремонт');
 const date=await field('start').inputValue();
 await field('due').fill(date);await submit();
 await click('debt-open');await click('debt-payment','originate');
 await field('principal').fill('3000');await submit();
 let stored=await state();
 assert.equal(stored.finTx[0].type,'debtIn');
 assert.equal(stored.finTx[0].amount,300000);
 await click('ftab','overview');
 assert.match(await page.locator('#app').innerText(),/8[\s\u00A0]*000/);
 assert.match(await page.locator('#app').innerText(),/5[\s\u00A0]*000/);
 await shot('overview');
 await click('ftab','debts');await shot('debts');
 await click('debt-open');await click('debt-payment','repay');
 await field('principal').fill('2000');await field('interest').fill('200');await field('reserve').selectOption('credit');
 await field('reserveAmount').fill('2000');await submit();
 const payment=(await state()).finTx.find(row=>row.type==='debtOut');
 assert.equal(payment.amount,220000);assert.equal(payment.reserveParts[0].amount,200000);
 await click('debt-open');
 await page.locator('[data-act=txedit][data-id="'+payment.id+'"]').click();
 await click('debt-cancel-pay');await page.locator('#ask button').last().click();
 assert.equal((await state()).finTx.find(row=>row.id===payment.id).status,'cancelled');
 await click('ftab','loans');await click('debt-new','loan');
 await field('title').fill('Кредит на обладнання');await field('opening').fill('10000');
 await field('first').fill(date);await field('annualRate').fill('12');await submit();
 assert.ok((await state()).finDebts.find(d=>d.kind==='loan').terms.length>0);
 await shot('credits');
 await click('ftab','installments');await click('debt-new','installment');
 await field('title').fill('Розстрочка на техніку');await field('cost').fill('12000');await field('deposit').fill('2000');
 await field('first').fill(date);await field('count').fill('5');await field('method').selectOption('equal');await submit();
 const installment=(await state()).finDebts.find(d=>d.kind==='installment');
 assert.equal(installment.opening,1000000);assert.equal(installment.terms[0].principal,200000);
 await shot('installments');
 await click('ftab','shared-expenses');await click('shared-new');
 await field('title').fill('Спільна вечеря');await field('amount').fill('900');await submit();
 let shared=(await state()).finShared[0];
 assert.deepEqual(shared.shares.map(row=>row.amount),[30000,30000,30000]);
 await click('shared-open');await click('shared-pay','b');await field('amount').fill('100');await submit();
 shared=(await state()).finShared[0];
 assert.equal(shared.settlements[0].amount,10000);
 assert.equal((await state()).finTx.filter(row=>row.type==='settlementOut').length,1);
 await shot('shared-expenses');
 await page.evaluate(()=>document.querySelector('#setBtn').click());
 await page.locator('#mb [data-act=export]').click();
 const exposed=await page.locator('#expT').inputValue();
 assert.ok(!exposed.includes('Спільна вечеря'));assert.ok(!exposed.includes('Позика на ремонт'));
 await page.locator('#mb [data-act=daily-backup]').click();
 const backup=page.locator('[data-form=daily-backup]');
 await backup.locator('input').fill('fictional-stage34-backup');
 const [download]=await Promise.all([page.waitForEvent('download'),backup.locator('button').click()]);
 const encrypted=await readFile(await download.path(),'utf8');
 const decoded=await page.evaluate(async data=>window.MPProductivity.decodeBackup(data,'fictional-stage34-backup'),encrypted);
 const before=await state();
 assert.deepEqual(decoded.state.finDebts,before.finDebts);
 assert.deepEqual(decoded.state.finShared,before.finShared);
 const restore=page.locator('[data-form=daily-restore]');
 await restore.locator('input[name=file]').setInputFiles({name:'backup.json',mimeType:'application/json',buffer:Buffer.from(encrypted)});
 await restore.locator('input[name=password]').fill('fictional-stage34-backup');
 await restore.locator('button').click();await page.locator('#ask button').last().click();
 await page.locator('#modal').waitFor({state:'hidden'});
 await context.setOffline(true);await page.reload();
 await page.locator('[data-act=ftab][data-v=debts]').first().waitFor();
 assert.deepEqual((await state()).finTx,before.finTx);
 assert.deepEqual((await state()).finDebts,before.finDebts);
 assert.deepEqual(errors,[]);
 console.log('Chromium: debt, reserve repayment and cancellation, schedules, installments, shares, backup and offline reload');
}finally{await browser.close()}
