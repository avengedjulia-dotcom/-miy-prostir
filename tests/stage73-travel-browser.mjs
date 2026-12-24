import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {chromium} from 'playwright-core';
const base=new URL(process.env.MP_TEST_URL||'http://127.0.0.1:18978/');
const oldHtml=execFileSync('git',['show','b4b4dd5:index.html'],{encoding:'utf8',maxBuffer:4*1024*1024});
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC','base64');
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
try{
 for(const width of [1280,390,320]){
  const context=await browser.newContext({viewport:{width,height:880},serviceWorkers:'block'});
  let previous=width===1280;
  await context.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(url.origin!==base.origin)return route.abort();
   if(url.pathname==='/config.js')return route.fulfill({contentType:'application/javascript',body:'window.MP_CONFIG={};'});
   if(previous&&route.request().isNavigationRequest())return route.fulfill({contentType:'text/html',body:oldHtml});
   return route.continue();
  });
  const fixture={
   tasks:[{id:'old-task',title:'Синтетична справа',due:'2027-04-10'}],
   events:[{id:'old-event',title:'Синтетична подія',date:'2027-04-10',leisureId:'old-leisure'}],
   homeItems:[{id:'old-leisure',title:'Дозвілля',leisure:{category:'places'}},
    {id:'old-media',title:'Книга',media:{type:'book'}},{id:'old-member',mediaEntry:{list:'old-list',item:'old-media'}},
    {id:'old-list',title:'Список',mediaList:true}],
   finBudgets:[{id:'travel-budget',title:'Тестовий бюджет',plan:true,scope:'family',cur:'UAH',limit:49000,carried:1000,from:'2027-04-01',to:'2027-04-30'}],
   finAccounts:[{id:'account',name:'Тестовий рахунок',cur:'UAH',init:90000,shared:true},
    {id:'fund-account',name:'Рахунок фонду',cur:'EUR',init:3500,shared:true}],
   finReserves:[{id:'fund-account',accId:'fund-account',scope:'family',cur:'EUR',events:[],
    buckets:{fund:{id:'fund',title:'Резерв подорожі',kind:'fund',mode:'bank',status:'active'}}}],
   finGoals:[{id:'goal',title:'Мета подорожі',family:true,target:30000}],
   finTx:[{id:'expense',accId:'account',type:'expense',amount:12000,cur:'UAH',date:'2027-04-10',payee:'Синтетична витрата'},
    {id:'saving',type:'save',goalId:'goal',amount:7000,cur:'UAH',date:'2027-04-10'}]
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
  await page.goto(new URL('#all',base).href);
  await page.locator('#app a[href="#trips"]').click();
  const button=action=>page.locator('[data-act='+action+']:visible').first();
  const field=(form,name)=>form.locator('[name='+name+']');
  const form=name=>page.locator('[data-form='+name+']');
  const submit=async target=>{await target.locator('button.pri').click();await target.waitFor({state:'hidden'})};
  const before=await state(), read=async()=>(await state()).homeItems.find(row=>row.trip);
  await button('trip-new').click();
  const trip=form('trip-save');
  await field(trip,'title').fill('Сімейна тестова подорож');
  await field(trip,'destination').fill('Тестовий Львів');
  await field(trip,'from').fill('2027-04-10');
  await field(trip,'to').fill('2027-04-11');
  await field(trip,'notes').fill('Синтетичний опис');
  await field(trip,'scope').selectOption('family');
  await submit(trip);
  const start=await read();
  assert.deepEqual({title:start.title,private:start.private,...start.trip},{
   title:'Сімейна тестова подорож',private:false,destination:'Тестовий Львів',from:'2027-04-10',to:'2027-04-11',
   notes:'Синтетичний опис',items:[],refs:[]});
  const part=form('trip-part');
  const partButton=(action,id)=>page.locator('[data-trip-entry="'+id+'"] [data-act='+action+']');
  async function add(kind,title,values={}){
   await page.locator('[data-trip-section='+kind+'] [data-act=trip-part]').click();
   await field(part,'title').fill(title);
   for(const [key,value] of Object.entries(values)){
    if(['route','day','status','cur','expense'].includes(key))await field(part,key).selectOption(value);
    else await field(part,key).fill(value);
   }
   await submit(part);
   return (await read()).trip.items.find(item=>item.title===title);
  }
  const route1=await add('route','Вокзал'),route2=await add('route','Площа');
  await partButton('trip-up',route2.id).click();
  assert.deepEqual((await read()).trip.items.map(item=>item.id),[route2.id,route1.id]);
  const day1=await add('days','Перший день',{date:'2027-04-10',route:route1.id});
  const day2=await add('days','Другий день',{date:'2027-04-11',route:route2.id});
  const place=await add('places','Музей',{location:'Синтетична адреса',day:day2.id,route:route2.id,notes:'Вхід'});
  assert.deepEqual([day1.route,day2.route,place.day,place.route],[route1.id,route2.id,day2.id,route2.id]);
  await partButton('trip-part-edit',place.id).click();
  await field(part,'notes').fill('Оновлена нотатка');
  await submit(part);
  assert.equal((await read()).trip.items.find(item=>item.id===place.id).notes,'Оновлена нотатка');
  await button('trip-edit').click();
  await field(trip,'to').fill('2027-04-10');
  const beforeConflict=await read();
  await trip.locator('button.pri').click();
  await page.getByText('Перевірте дати, зв’язки та значення. Зміни не збережено.',{exact:true}).waitFor();
  assert.deepEqual(await read(),beforeConflict);
  await page.keyboard.press('Escape');
  const bag=await add('packing','Рюкзак',{qty:'2'});
  await partButton('trip-pack',bag.id).click();
  await page.getByText('Зібрано 1 з 1',{exact:true}).waitFor();
  await partButton('trip-pack',bag.id).click();
  assert.deepEqual((await read()).trip.items.filter(item=>item.kind==='packing').map(item=>[item.id,item.qty,item.packed]),[[bag.id,2,false]]);
  for(const [kind,id,bucket] of [['finBudgets','travel-budget'],['finTx','expense'],['finTx','expense'],['finGoals','goal'],['finReserves','fund-account','fund']]){
   await button('trip-ref').click();
   const ref=form('trip-ref');
   await field(ref,'ref').selectOption(JSON.stringify({kind,id,bucket}));
   await submit(ref);
  }
  const booking=await add('booking','Бронювання залу',{date:'2027-04-10',cost:'100',cur:'UAH',expense:'expense'});
  const ticket=await add('ticket','Квиток',{date:'2027-04-10',end:'2027-04-10',time:'08:00',endTime:'10:00',location:'Вокзал А',endLocation:'Вокзал Б',cost:'25',cur:'EUR',expense:'expense'});
  const stay=await add('stay','Готель',{date:'2027-04-10',end:'2027-04-11',status:'confirmed'});
  assert.deepEqual([booking.cost,ticket.endTime,ticket.endLocation,ticket.cur,stay.end,stay.status],[10000,'10:00','Вокзал Б','EUR','2027-04-11','confirmed']);
  const rendered=await page.locator('#app').innerText();
  assert.match(rendered,/План бронювань: 100[.]00 UAH · Фактичні витрати: 120[.]00 UAH · Ліміт бюджету: 500[.]00 UAH · Залишок: 380[.]00 UAH/);
  assert.match(rendered,/План бронювань: 25[.]00 EUR/);
  assert.match(rendered,/Накопичено · Мета подорожі · 70[.]00 UAH/);
  assert.match(rendered,/Накопичено · Резерв подорожі · 35[.]00 EUR/);
  for(const [kind,title] of [['tasks','Підготувати маршрут'],['events','Початок подорожі']]){
   for(let round=0;round<2;round++){
    await page.locator('[data-act=trip-create-link][data-v='+kind+']').click();
    const create=form('trip-create-link');
    await field(create,'title').fill(title);
    await submit(create);
   }
   const rows=(await state())[kind].filter(row=>row.title===title);
   assert.equal(rows.length,1);
   const index=(await read()).trip.refs.findIndex(ref=>ref.kind===kind&&ref.id===rows[0].id);
   assert.ok(index>=0);
   await page.locator('[data-act=trip-target][data-v="'+index+'"]').click();
   await page.locator('#modal [data-act=trip-open][data-id="'+start.id+'"]').click();
  }
  await page.locator('[data-trip-section=memory] [data-act=trip-part]').click();
  await field(part,'title').fill('Спогад');
  await field(part,'date').fill('2027-04-11');
  await field(part,'location').fill('Площа');
  await field(part,'notes').fill('Синтетичний текст');
  await field(part,'photo').setInputFiles({name:'bad.png',mimeType:'image/png',buffer:Buffer.from('bad')});
  await part.locator('button.pri').click();
  await page.getByText('Оберіть справжнє фото PNG, JPEG або WebP до 1 МіБ.',{exact:true}).waitFor();
  await field(part,'photo').setInputFiles({name:'ok.png',mimeType:'image/png',buffer:png});
  await submit(part);
  const memory=(await read()).trip.items.find(item=>item.kind==='memory');
  assert.equal(memory.photo,'data:image/png;base64,'+png.toString('base64'));
  assert.deepEqual([memory.notes,memory.location,memory.date],['Синтетичний текст','Площа','2027-04-11']);
  const complete=await read();
  await button('trip-archive').click();
  assert.equal((await read()).archived,true);
  await button('trip-archive').click();
  assert.deepEqual(await read(),{...complete,archived:false});
  await page.reload();
  await page.getByRole('heading',{name:start.title,exact:true}).waitFor();
  assert.deepEqual(await read(),{...complete,archived:false});
  const after=await state();
  for(const key of ['finTx','finAccounts','finBudgets','finGoals','finReserves','stock'])assert.deepEqual(after[key],before[key],key);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.deepEqual(errors,[]);
  await context.close();
  console.log('Chromium '+width+': complete family trip, '+complete.trip.items.length+' items, '+complete.trip.refs.length+' links, 120 UAH actual, 380 UAH remaining, 70 UAH savings');
 }
}finally{await browser.close()}
