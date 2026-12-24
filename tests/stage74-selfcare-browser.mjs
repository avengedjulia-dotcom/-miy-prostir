import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {chromium} from 'playwright-core';
const offline=process.env.MP_SELFCARE_OFFLINE==='1';
const base=new URL(process.env.MP_TEST_URL||'http://127.0.0.1:18978/');
const oldHtml=execFileSync('git',['show','20f1b7f:index.html'],{encoding:'utf8',maxBuffer:4*1024*1024});
// const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC','base64');
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost']});
try{
 for(const width of (offline?[390]:[1280,390,320])){
  const context=await browser.newContext({viewport:{width,height:880},serviceWorkers:offline?'allow':'block'});
  let previous=!offline&&width===1280;
  if(!offline)await context.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(url.origin!==base.origin)return route.abort();
   if(url.pathname==='/config.js')return route.fulfill({contentType:'application/javascript',body:'window.MP_CONFIG={};'});
   if(previous&&route.request().isNavigationRequest())return route.fulfill({contentType:'text/html',body:oldHtml});
   return route.continue();
  });
  const fixture={
   tasks:[{id:'old-task',title:'Синтетична справа',due:'2027-04-10'}],
   events:[{id:'old-event',title:'Синтетична подія',date:'2027-04-10',leisureId:'old-leisure'}],
   stock:[{id:'old-stock',name:'Синтетичний запас',qty:'2'}],
   homeItems:[{id:'old-inventory',title:'Синтетична крупа',inventory:{group:'food',unit:'г',moves:[]}},
    {id:'old-trip',title:'Попередня подорож',trip:{from:'2027-04-10',to:'2027-04-10',items:[],refs:[]}},
    {id:'old-leisure',title:'Дозвілля',leisure:{category:'places'}},
    {id:'old-media',title:'Книга',media:{type:'book'}},{id:'old-member',mediaEntry:{list:'old-list',item:'old-media'}},
    {id:'old-list',title:'Список',mediaList:true}],
   finBudgets:[{id:'travel-budget',title:'Тестовий бюджет',plan:true,scope:'family',cur:'UAH',limit:49000,carried:1000,from:'2027-04-01',to:'2027-04-30'}],
   finAccounts:[{id:'account',name:'Тестовий рахунок',cur:'UAH',init:90000,shared:true},
    {id:'fund-account',name:'Рахунок фонду',cur:'EUR',init:0,shared:true}],
   finReserves:[{id:'fund-account',accId:'fund-account',scope:'family',cur:'EUR',events:[],
    buckets:{fund:{id:'fund',title:'Резерв подорожі',kind:'fund',mode:'bank',status:'active'}}}],
   finGoals:[{id:'goal',title:'Мета подорожі',family:true,target:30000}],
   finTx:[{id:'expense',accId:'account',type:'expense',amount:10000,cur:'UAH',date:'2027-04-10',payee:'Синтетична витрата'},
    {id:'saving',type:'save',goalId:'goal',amount:5000,cur:'UAH',date:'2027-04-10',payee:'Синтетична ціль'},
    {id:'private-saving',type:'save',goalId:'goal',amount:2300,cur:'UAH',date:'2027-04-10',scope:'personal',private:true},
    {id:'fund-deposit',type:'income',accId:'fund-account',amount:2000,cur:'EUR',date:'2027-04-10',payee:'Синтетичне поповнення'}]
  };
  await context.addInitScript(fixture=>{if(!localStorage.getItem('miy-prostir-test-v1'))localStorage.setItem('miy-prostir-test-v1',JSON.stringify(fixture))},fixture);
  const page=await context.newPage(),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.clock.setFixedTime(new Date('2027-04-10T12:00:00Z'));
  const state=()=>page.evaluate(()=>window.__mpFin.S);
  if(previous){
   await page.goto(new URL('#today',base).href);
   const before=await state();
   previous=false;await page.reload();
   const after=await state();
   for(const kind of Object.keys(fixture))assert.deepEqual(after[kind],before[kind],kind);
  }
  const balance=()=>page.evaluate(()=>Object.fromEntries(window.__mpFin.S.finAccounts.map(account=>[account.id,window.__mpFin.accBal(account)])));
  await page.goto(new URL('#all',base).href);
  if(offline){await page.waitForFunction(()=>!!navigator.serviceWorker.controller);await context.setOffline(true);}
  await page.locator('#app a[href="#selfcare"]').click();
  const button=action=>page.locator('[data-act='+action+']:visible').first();
  const field=(form,name)=>form.locator('[name='+name+']');
  const form=name=>page.locator('[data-form='+name+']');
  const submit=async target=>{await target.locator('button.pri').click();await target.waitFor({state:'hidden'})};
  const before=await state(),beforeBalances=await balance();
  const rows=async()=>(await state()).homeItems.filter(row=>row.care);
  const get=async title=>(await rows()).find(row=>row.title===title);
  const card=(id,day)=>page.locator('[data-care-row="'+id+'"]'+(day===undefined?'':'[data-care-day="'+day+'"]')).first();
  const edit=(id,day)=>card(id,day).locator('[data-act=care-edit]').click();
  const add=async(kind,values,period,days=[])=>{
   await page.locator('[data-act=care-new][data-id="'+kind+'"]'+(period?'[data-v="'+period+'"]':'')).click();
   const target=form('care-save');
   for(const [name,value] of Object.entries(values)){
    if(name==='product')await field(target,name).selectOption(value);
    else await field(target,name).fill(value);
   }
   for(const day of days)await target.locator('[name=days][value="'+day+'"]').check();
   await submit(target);
   return get(values.title);
  };
  assert.match(await page.locator('#app').innerText(),/Записів поки немає/);
  const product=await add('product',{title:'Тестовий крем',brand:'Тест бренд',category:'Креми',opened:'2027-04-02',
   expires:'2027-04-11',notes:'Тестові нотатки',impressions:'Тестові враження'});
  assert.deepEqual(product.care,{kind:'product',brand:'Тест бренд',category:'Креми',opened:'2027-04-02',
   expires:'2027-04-11',notes:'Тестові нотатки',impressions:'Тестові враження'});
  assert.equal(product.private,true);
  assert.match(await card(product.id).innerText(),/Майбутня дата/);
  const other=await add('product',{title:'Тестова маска'});
  assert.match(await card(other.id).innerText(),/Невідомо/);
  await edit(other.id);
  const invalid=form('care-save');
  await field(invalid,'opened').fill('2027-04-11');
  await field(invalid,'expires').fill('2027-04-10');
  await invalid.locator('button.pri').click();
  assert.deepEqual(await get(other.title),other);
  await field(invalid,'opened').fill('2027-04-01');
  await submit(invalid);
  assert.match(await card(other.id).innerText(),/Сьогодні/);
  await edit(product.id);
  await field(form('care-save'),'expires').fill('2027-04-09');
  await field(form('care-save'),'opened').fill('2027-03-03');
  await submit(form('care-save'));
  assert.match(await card(product.id).innerText(),/Дата минула/);
  const trash=async row=>{
   await card(row.id).locator('[data-act=care-trash]').click();
   await page.locator('#askYes').click();
   assert.ok(!(await rows()).some(item=>item.id===row.id));
   assert.deepEqual((await state()).trashItems.find(entry=>entry.item.id===row.id).item,row);
  };
  await trash(await add('product',{title:'Контрольний засіб'}));
  const schedule=[];
  for(const period of ['morning','evening']){
   const one=await add('routine',{title:'Тест A '+period,description:'Перший опис',product:product.id,time:'07:25'},period,[0,2]);
   const two=await add('routine',{title:'Тест B '+period,description:'Другий опис',product:other.id},period,[0,4]);
   const order=day=>page.locator('[data-care-day="'+day+'"]').evaluateAll((elements,ids)=>elements.map(el=>el.dataset.careRow).filter(id=>ids.includes(id)),[one.id,two.id]);
   assert.deepEqual(await order(''),[one.id,two.id]);
   await card(two.id,'').locator('[data-act=care-up]').click();
   assert.deepEqual(await order(''),[two.id,one.id]);
   await card(one.id,'0').locator('[data-act=care-up]').click();
   assert.deepEqual(await order('0'),[one.id,two.id]);
   await edit(one.id,'');
   await field(form('care-save'),'time').fill('08:40');
   await field(form('care-save'),'description').fill('Уточнений опис');
   await form('care-save').locator('[name=days][value="2"]').uncheck();
   await form('care-save').locator('[name=days][value="3"]').check();
   await submit(form('care-save'));
   assert.deepEqual((await get(one.title)).care.days,[0,3]);
   assert.equal((await get(one.title)).care.time,'08:40');
   assert.equal((await get(one.title)).care.description,'Уточнений опис');
   await trash(await add('routine',{title:'Контрольна процедура '+period},period));
   schedule.push(one);
  }
  const need=await add('need',{title:'Тестова покупка',qty:'2'});
  await edit(need.id);await field(form('care-save'),'qty').fill('4');await submit(form('care-save'));
  const transfer=async()=>{
   await card(need.id).locator('[data-act=care-shop]').click();
   await submit(form('care-shop'));
  };
  await transfer();
  const linked=await get(need.title),shopId='care-need:'+need.id;
  assert.equal(linked.care.purchase,shopId);
  const purchase=(await state()).shop.find(row=>row.id===shopId);
  assert.equal(purchase.qty,'4');
  assert.equal(purchase.name,need.title);
  await card(need.id).locator('[data-act=care-detach]').click();
  await transfer();
  assert.deepEqual((await state()).shop.filter(row=>row.id===shopId),[purchase]);
  assert.deepEqual(await get(need.title),linked);
  await card(need.id).locator('[data-act=care-shop-open]').click();
  await page.locator('[data-form=shop-edit] [name=name]').waitFor({state:'visible'});
  assert.equal(await page.locator('[data-form=shop-edit] [name=name]').inputValue(),need.title);
  await page.keyboard.press('Escape');
  await trash(await add('need',{title:'Контроль для кошика',qty:'1'}));
  const current=await get(product.title);
  await card(product.id).locator('[data-act=care-archive]').click();
  for(const item of schedule)assert.match(await card(item.id,'').innerText(),/Засіб недоступний або в архіві/);
  await button('care-archive-view').click();
  await card(product.id).locator('[data-act=care-archive]').click();
  assert.deepEqual(await get(product.title),{...current,archived:false});
  await button('care-archive-view').click();
  assert.equal((await get(schedule[0].title)).care.product,product.id);
  const beforeReload=await rows();
  await page.reload();
  assert.deepEqual(await rows(),beforeReload);
  await card(schedule[0].id,'').locator('[data-act=care-detach]').click();
  assert.equal((await get(schedule[0].title)).care.product,undefined);
  const after=await state();
  for(const key of ['finTx','finAccounts','finGoals','finReserves','finBudgets','stock'])
   assert.deepEqual(after[key],before[key],key);
  assert.deepEqual(after.homeItems.filter(row=>row.inventory),before.homeItems.filter(row=>row.inventory));
  assert.deepEqual(await balance(),beforeBalances);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'page overflow');
  assert.deepEqual(errors,[]);
  console.log((offline?'Offline ZIP ': '')+'Self-care Chromium '+width+' px: upgrade when applicable, forms, independent schedules, purchase replay, archive, reload and finance invariants');
  await context.close();
 }
} finally { await browser.close() }
