import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
const base=new URL(process.env.MP_TEST_URL||'http://127.0.0.1:18811/').href;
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
   finSet:[{id:'main',cur:'UAH',monthStart:20,rates:{},onboarded:true}],
   finAccounts:[{id:'main',name:'Сімейний рахунок',shared:true,init:5000000,cur:'UAH',type:'bank',isDefault:true},
    {id:'personal',name:'Особиста готівка',shared:false,init:0,cur:'UAH',type:'cash'}],
   finReserves:[{id:'personal',accId:'personal',scope:'personal',cur:'UAH',events:[],
    buckets:{private:{id:'private',kind:'fund',title:'ВИГАДАНИЙ-ПРИВАТНИЙ-ФОНД',target:0,status:'archive',start:'2026-11-01'}}}],
   finGoals:[{id:'legacy',title:'Стара ціль',target:500000,family:true}],
  }));
 },key);
 const page=await context.newPage();page.setDefaultTimeout(8000);
 const errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto(base+'#fin');
 await page.evaluate(()=>navigator.serviceWorker.ready);
 await page.reload();await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
 const click=(action,value)=>page.locator(`[data-act="${action}"]${value?'[data-v="'+value+'"]':''}`).first().click();
 const field=(name)=>page.locator('#mb [name="'+name+'"]');
 const submit=()=>page.locator('#mb form button.pri').click();
 const state=()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)),key);
 const snapshot=async name=>{
  for(const [label,width,height] of [['desktop',1440,960],['mobile',390,844]]){
   await page.setViewportSize({width,height});
   await page.evaluate(()=>{
    window.scrollTo(0,0);
    document.querySelector('#toast')?.classList.remove('show');
    const tabs=document.querySelector('.fsub'),active=tabs?.querySelector('[aria-pressed=true]');
    if(active)tabs.scrollLeft+=active.getBoundingClientRect().left-tabs.getBoundingClientRect().left;
   });
   if(shots)await page.screenshot({path:shots+'/'+label+'-'+name+'.png',animations:'disabled'});
  }
  await page.setViewportSize({width:1440,height:960});
 };
 await click('ftab','budget');await click('plan-template');
 await field('title').fill('Продукти на місяць');
 await field('limit').fill('12000');await field('categories').selectOption('e-food');await submit();
 assert.equal((await state()).finBudgets.find(row=>row.plan).limit,1200000);
 await click('ftab','envelopes');
 await click('reserve-new','envelope');await field('title').fill('Продукти');
 await field('catId').selectOption('e-food');await field('rule').selectOption('auto');await submit();
 await click('reserve-move');await field('amount').fill('8000');await submit();
 await click('ftab','funds');await click('reserve-new','fund');await field('title').fill('Подорож');
 await field('target').fill('30000');await field('fundType').selectOption('vacation');await field('goalId').selectOption('legacy');await submit();
 await click('reserve-move');await field('amount').fill('12000');await submit();
 const overview=()=>page.locator('#app').innerText();
 await click('ftab','overview');assert.match(await overview(),/30[\s\u00A0]*000/);
 await click('txnew','expense');await field('amount').fill('1500');
 await field('catId').selectOption('e-food');await submit();
 assert.equal((await state()).finTx[0].reserveParts[0].amount,150000);
 await click('ftab','budget');assert.match(await overview(),/1[\s\u00A0]*500/);await snapshot('budgets');
 await click('ftab','envelopes');assert.match(await overview(),/6[\s\u00A0]*500/);await snapshot('envelopes');
 await click('ftab','funds');assert.match(await overview(),/12[\s\u00A0]*000/);await snapshot('funds');
 await click('ftab','overview');await snapshot('overview');
 const before=await state();assert.equal(before.finAccounts[0].init,5000000);
 assert.equal(before.finGoals[0].id,'legacy');
 await page.evaluate(()=>document.querySelector('#setBtn').click());
 await page.locator('#mb [data-act=export]').click();
 const sharedExport=await page.locator('#expT').inputValue();
 assert.ok(sharedExport.includes('finReserves'));
 assert.ok(!sharedExport.includes('ВИГАДАНИЙ-ПРИВАТНИЙ-ФОНД'));
 await page.locator('#mb [data-act=daily-backup]').click();
 const backup=page.locator('[data-form=daily-backup]');
 await backup.locator('input').fill('fictional-reserve-test');
 const [download]=await Promise.all([page.waitForEvent('download'),backup.locator('button').click()]);
 const encrypted=await readFile(await download.path(),'utf8');
 const decoded=await page.evaluate(async value=>window.MPProductivity.decodeBackup(value,'fictional-reserve-test'),encrypted);
 assert.deepEqual(decoded.state.finReserves,before.finReserves);
 const restore=page.locator('[data-form=daily-restore]');
 await restore.locator('input[name=file]').setInputFiles({name:'backup.json',mimeType:'application/json',buffer:Buffer.from(encrypted)});
 await restore.locator('input[name=password]').fill('fictional-reserve-test');
 await restore.locator('button').click();await page.locator('#ask button').last().click();
 await context.setOffline(true);await page.reload();
 assert.match(await overview(),/30[\s\u00A0]*000/);
 const after=await state();
 assert.deepEqual(after.finReserves,before.finReserves);
 assert.deepEqual(after.finTx,before.finTx);
 assert.deepEqual(errors,[]);
 console.log('Chromium finance 3.3: budgets, linked reserve spending, funds, mobile/desktop and offline restart');
}finally{await browser.close()}
