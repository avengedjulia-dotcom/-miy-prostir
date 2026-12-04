import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
const base=process.env.MP_TEST_URL||'http://127.0.0.1:18820/',shots=process.env.MP_SCREENSHOTS;
if(shots)await mkdir(shots,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.MP_CHROMIUM||'/usr/bin/chromium',headless:true,
 args:['--no-sandbox','--disable-dev-shm-usage','--no-zygote','--single-process']});
const key='miy-prostir-test-v1';
try{
 const context=await browser.newContext({viewport:{width:1440,height:960},acceptDownloads:true});
 await context.route('**/*',route=>route.request().url().startsWith(base)?route.continue():route.abort());
 await context.addInitScript(key=>{
  if(localStorage.getItem(key))return;
  const date=new Date().toLocaleDateString('sv-SE');
  const dateMs=new Date().getTime();
  localStorage.setItem(key,JSON.stringify({
   finSet:[{id:'main',cur:'UAH',monthStart:1,rates:{},onboarded:true}],
   finAccounts:[{id:'common',name:'Спільний рахунок',cur:'UAH',init:2000000,shared:true,type:'bank',isDefault:true},
    {id:'cash',name:'Моя готівка',cur:'UAH',init:1000000,shared:false,type:'cash'}],
   shop:[{id:'a',name:'Продукти',price:650,list:'bought',boughtAt:dateMs,cat:'food'},
    {id:'b',name:'Побутова хімія',price:350,list:'bought',boughtAt:dateMs,cat:'home'}],
   wish:[{id:'wish',listId:'self',title:'Подорож до моря',price:'20000',expectedMinor:2000000,currency:'UAH',status:'idea'}],
   finReserves:[{id:'common',accId:'common',scope:'family',cur:'UAH',buckets:{fund:{id:'fund',title:'Фонд відпустки',kind:'fund',mode:'virtual',status:'active',target:2000000}},
    events:[{id:'start',date,legs:[{id:'fund',delta:800000}]}]}],
   finTx:[{id:'private',accId:'cash',cur:'UAH',date,amount:5000,type:'expense',status:'posted',scope:'personal',payee:'ПРИВАТНИЙ ЧЕК'}],
   notes:[{id:'note',title:'Особиста примітка',text:'Деталі покупки',private:true}]
  }));
 },key);
 const page=await context.newPage();page.setDefaultTimeout(10000);
 const errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto(base+'#fin');await page.evaluate(()=>navigator.serviceWorker.ready);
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
   if(name==='widgets')await page.locator('[data-w=fwFamily]').scrollIntoViewIfNeeded();
   await page.screenshot({path:`${shots}/${label}-${name}.png`,animations:'disabled'});
  }
  await page.setViewportSize({width:1440,height:960});
 };
 const date=await page.evaluate(()=>new Date().toLocaleDateString('sv-SE'));
 const csv='Date;Amount;Currency;Payee;ID;Type;Account\n'+[
  [date,'-125,50','UAH','=Формула','first','expense','common'],
  [date,'-300','UAH','Власний переказ','transfer-out','transfer','common'],
  [date,'300','UAH','Власний переказ','transfer-in','transfer','cash'],
  [date,'помилка','UAH','Помилкова сума','bad','expense','common']
 ].map(row=>row.join(';')).join('\n');
 const source=async()=>{
  const f=page.locator('[data-form=statement-file]');
  await f.locator('[name=file]').setInputFiles({name:'demo.csv',mimeType:'text/csv',buffer:Buffer.from(csv)});
  await f.locator('button.pri').click();
  const m=page.locator('[data-form=statement-map]');
  await m.locator('[name=source]').fill('Фіктивний банк');
  await m.locator('[name=account]').selectOption('common');
  await m.locator('button.pri').click();
  await page.getByRole('heading',{name:'Попередній перегляд виписки'}).waitFor();
 };
 await click('ftab','import');await source();
 assert.equal((await state()).finTx.length,1);
 await click('import-pair');
 const pair=page.locator('[data-form=import-pair]');
 await pair.locator('[name=out]').selectOption('3');await pair.locator('[name=in]').selectOption('4');await pair.locator('button.pri').click();
 await shot('import-preview');
 await click('import-commit');await page.locator('#ask button').last().click();
 await page.getByRole('heading',{name:'Пакет імпорту'}).waitFor();
 let txs=(await state()).finTx;
 assert.equal(txs.length,3);
 assert.equal(txs.find(x=>x.type==='transfer').amountTo,30000);
 assert.equal(txs.find(x=>x.importBatchId&&x.type==='expense').amount,12550);
 await page.keyboard.press('Escape');
 await source();
 assert.equal(await page.getByText('Точний повтор',{exact:true}).count(),3);
 await click('import-history');await click('import-batch');await click('import-undo');await page.locator('#ask button').last().click();
 await page.getByText(/Скасування:/).waitFor();
 assert.equal((await state()).finTx.filter(x=>x.status==='cancelled').length,2);
 await page.keyboard.press('Escape');
 await click('ftab','export');
 await shot('export');
 const exportForm=page.locator('[data-form=finance-exchange]');
 await exportForm.locator('[name=scope]').selectOption('family');
 const downloadPromise=page.waitForEvent('download');
 await exportForm.locator('button.pri').click();await page.locator('#ask button').last().click();
 const download=await downloadPromise,contents=await readFile(await download.path(),'utf8');
 assert.ok(!contents.includes('ПРИВАТНИЙ ЧЕК'));assert.ok(contents.includes("'=Формула"));
 await page.evaluate(()=>{location.hash='shop'});
 await page.evaluate(()=>window.location.hash);
 await page.evaluate(()=>{const button=document.createElement('button');button.dataset.act='shoptx';document.body.append(button);button.click();button.remove()});
 const shopping=page.locator('[data-form=shop-finance]');
 assert.match(await shopping.locator('[name=amount]').inputValue(),/1000/);
 await shopping.locator('button.pri').click();
 await page.locator('#txForm button.pri').click();
 const group=(await state()).finTx.filter(tx=>tx.shopIds?.length);
 assert.equal(group.length,1);assert.equal(group[0].amount,100000);assert.equal(group[0].splits.length,2);
 await page.evaluate(()=>{location.hash='wish'});
 await page.locator('[data-act=gedit][data-id=wish]').first().click();
 await click('wish-finance');
 await page.locator('[data-form=wish-finance] [name=fund]').selectOption('fund');
 await page.locator('[data-form=wish-finance] button.pri').click();
 await page.locator('[data-act=gedit][data-id=wish]').first().click();
 assert.match(await page.locator('#mb').innerText(),/40%/);
 await shot('wishlist-funding');
 await page.keyboard.press('Escape');
 await page.evaluate(()=>{location.hash='today'});
 await click('wedit');
 const widget=page.locator('[data-act=wshow][data-id=fwFamily]');
 await widget.first().click();
 await page.locator('[data-act=wshow][data-id=fwBudget]').first().click();
 await click('wedit');
 assert.match(await page.locator('[data-w=fwFamily]').innerText(),/Сімейні кошти/i);
 await shot('widgets');
 await page.evaluate(()=>{location.hash='inbox'});
 await click('inboxnew');
 await page.locator('[data-form=inbox-edit] [name=text]').fill('Додати заплановану покупку');
 await page.locator('[data-form=inbox-edit] button.pri').click();
 await click('inboxconvert');await click('inbox-finance');
 await page.locator('#txForm [name=amount]').fill('220');
 await page.locator('#txForm button.pri').click();
 let saved=await state();
 assert.ok(saved.finTx.some(tx=>tx.id.startsWith('inbox-fin-')&&tx.status==='planned'));
 assert.ok(Object.values(saved.prefs.financeLocalLinks).some(rows=>rows.some(row=>row.kind==='inbox')));
 await page.evaluate(()=>document.querySelector('#setBtn').click());
 await page.locator('#mb [data-act=daily-backup]').click();
 const backup=page.locator('[data-form=daily-backup]');
 await backup.locator('input').fill('fictional-stage37-copy');
 const [copy]=await Promise.all([page.waitForEvent('download'),backup.locator('button').click()]);
 const encrypted=await readFile(await copy.path(),'utf8');
 const decoded=await page.evaluate(async data=>window.MPProductivity.decodeBackup(data,'fictional-stage37-copy'),encrypted);
 assert.deepEqual(decoded.prefs.financeImportBatches,saved.prefs.financeImportBatches);
 assert.deepEqual(decoded.prefs.financeLocalLinks,saved.prefs.financeLocalLinks);
 const restore=page.locator('[data-form=daily-restore]');
 await restore.locator('input[name=file]').setInputFiles({name:'backup.json',mimeType:'application/json',buffer:Buffer.from(encrypted)});
 await restore.locator('input[name=password]').fill('fictional-stage37-copy');
 await restore.locator('button').click();await page.locator('#ask button').last().click();
 await page.locator('#modal').waitFor({state:'hidden'});
 await context.setOffline(true);await page.reload();
 await page.locator('#app').waitFor();
 assert.equal((await state()).finTx.filter(tx=>tx.shopIds?.length).length,1);
 assert.deepEqual(errors,[]);
 console.log('Chromium 3.7: local file, transfer pairing, repeat, undo, family CSV, one receipt, wish progress and Inbox, widgets, encrypted restore and offline');
}finally{await browser.close()}
