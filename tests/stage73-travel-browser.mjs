import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {chromium} from 'playwright-core';
const base=new URL(process.env.MP_TEST_URL||'http://127.0.0.1:18978/');
const oldHtml=execFileSync('git',['show','b4b4dd5:index.html'],{encoding:'utf8',maxBuffer:4*1024*1024});
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC','base64');
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
try{
 for(const width of (process.env.MP_TRAVEL_FOLLOWUP==='1'?[1280]:[1280,390,320])){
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
  await page.locator('#app a[href="#trips"]').click();
  const button=action=>page.locator('[data-act='+action+']:visible').first();
  const field=(form,name)=>form.locator('[name='+name+']');
  const form=name=>page.locator('[data-form='+name+']');
  const submit=async target=>{await target.locator('button.pri').click();await target.waitFor({state:'hidden'})};
  const beforeTrip=await state(), read=async()=>(await state()).homeItems.find(row=>row.trip);
  await button('trip-new').click();
  const trip=form('trip-save');
  await field(trip,'title').fill('Сімейна тестова подорож');
  await field(trip,'destination').fill('Тестовий Львів');
  await field(trip,'from').fill('2027-04-10');
  await field(trip,'to').fill('2027-04-11');
  await field(trip,'notes').fill('Синтетичний опис');
  await field(trip,'scope').selectOption('family');
  await submit(trip);
  let start=await read();
  assert.deepEqual({title:start.title,private:start.private,...start.trip},{
   title:'Сімейна тестова подорож',private:false,destination:'Тестовий Львів',from:'2027-04-10',to:'2027-04-11',
   notes:'Синтетичний опис',items:[],refs:[]});
  const edited={title:'Уточнена сімейна подорож',destination:'Тестовий Ужгород',notes:'Уточнений опис',from:'2027-04-09',to:'2027-04-12'};
  await button('trip-edit').click();
  for(const [name,value] of Object.entries(edited))await field(trip,name).fill(value);
  await submit(trip);
  const {title,...details}=edited;
  assert.deepEqual(await read(),{...start,title,trip:{...start.trip,...details}});
  start=await read();
  await page.reload();
  await button('trip-open').click();
  assert.deepEqual(await read(),start);
  await button('trip-edit').click();
  await field(trip,'to').fill('2027-04-08');
  await trip.locator('button.pri').click();
  await page.getByText('Перевірте дати, зв’язки та значення. Зміни не збережено.',{exact:true}).waitFor();
  assert.deepEqual(await read(),start);
  await page.keyboard.press('Escape');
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
  const findItem=async id=>(await read()).trip.items.find(item=>item.id===id);
  const editPart=async(item,values,expected=values)=>{
   await partButton('trip-part-edit',item.id).click();
   for(const [key,value] of Object.entries(values)){
    if(['route','day','status','cur','expense'].includes(key))await field(part,key).selectOption(value);
    else await field(part,key).fill(String(value));
   }
   await submit(part);
   const after=await findItem(item.id);
   assert.deepEqual(after,{...item,...expected});
   return after;
  };
  const removeControl=async(kind,title,values={})=>{
   const before=(await read()).trip.items;
   const control=await add(kind,title,values);
   assert.ok(control.id);
   assert.equal((await read()).trip.items.length,before.length+1);
   await partButton('trip-part-remove',control.id).click();
   assert.deepEqual((await read()).trip.items,before);
  };
  let route1=await add('route','Вокзал'),route2=await add('route','Площа');
  route1=await editPart(route1,{title:'Головний вокзал',location:'Вхід А',notes:'Зустріч'});
  await removeControl('route','Зайвий пункт');
  await partButton('trip-up',route2.id).click();
  assert.deepEqual((await read()).trip.items.map(item=>item.id),[route2.id,route1.id]);
  const day1=await add('days','Перший день',{date:'2027-04-10',route:route1.id});
  let day2=await add('days','Другий день',{date:'2027-04-11',route:route2.id});
  day2=await editPart(day2,{title:'Оновлений другий день',notes:'Денний план'});
  await removeControl('days','Зайвий день',{date:'2027-04-12'});
  assert.deepEqual((await read()).trip.items.filter(item=>item.kind==='days'),[day1,day2]);
  const place=await add('places','Музей',{location:'Синтетична адреса',day:day2.id,route:route2.id,notes:'Вхід'});
  assert.deepEqual([day1.route,day2.route,place.day,place.route],[route1.id,route2.id,day2.id,route2.id]);
  assert.deepEqual([place.title,place.location,place.notes],['Музей','Синтетична адреса','Вхід']);
  await editPart(place,{title:'Оновлений музей',location:'Адреса Б',notes:'Оновлена нотатка'});
  await removeControl('places','Зайве місце');
  for(const related of [route2,day2]){
   const before=await read();
   await partButton('trip-part-remove',related.id).click();
   await page.getByText('Спочатку від’єднайте пов’язані записи.',{exact:true}).waitFor();
   assert.deepEqual(await read(),before);
  }
  await button('trip-edit').click();
  await field(trip,'to').fill('2027-04-10');
  const beforeConflict=await read();
  await trip.locator('button.pri').click();
  await page.getByText('Перевірте дати, зв’язки та значення. Зміни не збережено.',{exact:true}).waitFor();
  assert.deepEqual(await read(),beforeConflict);
  await page.keyboard.press('Escape');
  let bag=await add('packing','Рюкзак',{qty:'2'});
  assert.equal(bag.qty,2);
  bag=await editPart(bag,{qty:'3'},{qty:3});
  await partButton('trip-pack',bag.id).click();
  await page.getByText('Зібрано 1 з 1',{exact:true}).waitFor();
  await partButton('trip-pack',bag.id).click();
  assert.deepEqual((await read()).trip.items.filter(item=>item.kind==='packing').map(item=>[item.id,item.qty,item.packed]),[[bag.id,3,false]]);
  await page.getByText('Зібрано 0 з 1',{exact:true}).waitFor();
  await partButton('trip-pack',bag.id).click();
  await page.getByText('Зібрано 1 з 1',{exact:true}).waitFor();
  await removeControl('packing','Зайва річ');
  assert.deepEqual(await findItem(bag.id),{...bag,packed:true});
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
  assert.deepEqual([booking.date,booking.status,booking.cur],['2027-04-10','planned','UAH']);
  assert.deepEqual([ticket.date,ticket.end,ticket.time,ticket.location,ticket.cost],['2027-04-10','2027-04-10','08:00','Вокзал А',2500]);
  assert.deepEqual([stay.date,stay.cost],['2027-04-10',null]);
  await editPart(booking,{status:'confirmed',notes:'Уточнена бронь'});
  await editPart(ticket,{endTime:'10:30',notes:'Уточнений квиток'});
  await editPart(stay,{location:'Адреса готелю',notes:'Уточнене житло'});
  for(const kind of ['booking','ticket','stay'])await removeControl(kind,'Зайвий '+kind);
  const financeBefore=await state();
  for(const key of ['finTx','finAccounts','finBudgets','finGoals','finReserves','stock'])assert.deepEqual(financeBefore[key],beforeTrip[key],key);
  const linked=await read();
  assert.equal(linked.id,start.id);
  assert.deepEqual(linked.trip.items.filter(item=>item.expense==='expense').map(item=>item.id),[booking.id,ticket.id]);
  assert.deepEqual(linked.trip.refs.filter(ref=>ref.kind==='finTx'),[{kind:'finTx',id:'expense'}]);
  const assertSummary=async(actual,left,savings,fund)=>{
   const rendered=await page.locator('#app').innerText();
   assert.ok(rendered.includes('План бронювань: 100.00 UAH · Фактичні витрати: '+actual+'.00 UAH · Ліміт бюджету: 500.00 UAH · Залишок: '+left+'.00 UAH'));
   assert.ok(rendered.includes('План бронювань: 25.00 EUR'));
   assert.ok(rendered.includes('Накопичено · Мета подорожі · '+savings+'.00 UAH'));
   assert.ok(rendered.includes('Накопичено · Резерв подорожі · '+fund+'.00 EUR'));
  };
  await assertSummary(100,400,50,20);
  let summary=[100,400,50,20];
  assert.deepEqual(await balance(),{account:80000,'fund-account':2000});
  for(const [id,term,previousAmount,amount] of [['expense','Синтетична витрата',10000,'120'],['saving','Синтетична ціль',5000,'70'],['fund-deposit','Синтетичне поповнення',2000,'35']]){
   const previous=financeBefore.finTx.find(row=>row.id===id);
   assert.equal(previous.amount,previousAmount);
   await page.locator('#q').fill(term);
   await page.locator('#sres [data-act=stage-search-open]').click();
   const tx=page.locator('[data-form=tx]');
   assert.equal(await tx.locator('[name=id]').inputValue(),id);
   await tx.locator('[name=amount]').fill(amount);
   await tx.locator('button.pri').click();
   await tx.waitFor({state:'hidden'});
   const saved=(await state()).finTx.find(row=>row.id===id);
   assert.equal(saved.id,id);
   assert.equal(saved.amount,Number(amount)*100);
   assert.equal(saved.status,'posted');
   for(const key of ['type','date','cur','payee'])assert.equal(saved[key],previous[key]);
   if(previous.accId)assert.equal(saved.accId,previous.accId);
   if(previous.goalId)assert.equal(saved.goalId,previous.goalId);
   await page.goto(new URL('#trips',base).href);
   await page.getByRole('heading',{name:start.title,exact:true}).waitFor();
   assert.deepEqual(await read(),linked);
   if(id==='expense')summary=[120,380,50,20];
   else if(id==='saving')summary=[120,380,70,20];
   else summary=[120,380,70,35];
   await assertSummary(...summary);
  }
  assert.deepEqual((await state()).finTx.map(row=>row.id),financeBefore.finTx.map(row=>row.id));
  assert.deepEqual(await balance(),{account:78000,'fund-account':3500});
  const settledBalances=await balance();
  const before=await state();
  for(const [kind,title,date,time] of [['tasks','Підготувати маршрут','2027-04-10','09:15'],['events','Початок подорожі','2027-04-11','11:30']]){
   let original;
   for(let round=0;round<2;round++){
    await page.locator('[data-act=trip-create-link][data-v='+kind+']').click();
    const create=form('trip-create-link');
    await field(create,'title').fill(title);
    await field(create,'date').fill(date);
    await field(create,'time').fill(time);
    await submit(create);
    const actual=(await state())[kind].filter(row=>row.title===title);
    assert.equal(actual.length,1);
    assert.equal(actual[0][kind==='tasks'?'due':'date'],date);
    assert.equal(actual[0].time,time);
    if(round===0)original=actual[0];
    else assert.deepEqual(actual,[original]);
   }
   const rows=(await state())[kind].filter(row=>row.title===title);
   assert.equal(rows.length,1);
   const index=(await read()).trip.refs.findIndex(ref=>ref.kind===kind&&ref.id===rows[0].id);
   assert.ok(index>=0);
   await page.locator('[data-act=trip-target][data-v="'+index+'"]').click();
   if(kind==='events'){
    const eventEditor=form('event-edit');
    assert.equal(await field(eventEditor,'date').inputValue(),date);
    assert.equal(await field(eventEditor,'time').inputValue(),time);
   }
   await page.locator('#modal [data-act=trip-open][data-id="'+start.id+'"]').click();
   if(kind==='events'){
    await page.goto(new URL('#calendar',base).href);
    await page.locator('[data-act=cview][data-v=agenda]').click();
    await page.locator('#calendar-agenda-date').fill(date);
    const calendarEntry=page.locator('[data-act=cedit][data-id="e:'+original.id+'"]');
    assert.equal(await calendarEntry.innerText(),time+' · '+title);
    assert.match(await calendarEntry.locator('xpath=ancestor::section').locator('h2').innerText(),/11/);
    await calendarEntry.click();
    await page.locator('#modal [data-act=trip-open][data-id="'+start.id+'"]').click();
   }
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
  const secondPng=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC','base64');
  await partButton('trip-part-edit',memory.id).click();
  await field(part,'photo').setInputFiles({name:'large.png',mimeType:'image/png',buffer:Buffer.alloc(1048577)});
  await part.locator('button.pri').click();
  await page.getByText('Оберіть справжнє фото PNG, JPEG або WebP до 1 МіБ.',{exact:true}).waitFor();
  assert.deepEqual(await findItem(memory.id),memory);
  await field(part,'photo').setInputFiles({name:'replacement.png',mimeType:'image/png',buffer:secondPng});
  await submit(part);
  const replaced={...memory,photo:'data:image/png;base64,'+secondPng.toString('base64')};
  assert.deepEqual(await findItem(memory.id),replaced);
  const editedMemory=await editPart(replaced,{title:'Уточнений спогад',location:'Вокзал',date:'2027-04-10',notes:'Новий текст'});
  await partButton('trip-part-edit',memory.id).click();
  await field(part,'removePhoto').check();
  await submit(part);
  assert.deepEqual(await findItem(memory.id),{...editedMemory,photo:''});
  await removeControl('memory','Зайвий спогад');
  const relatedKeys=['tasks','events','finTx','finAccounts','finBudgets','finGoals','finReserves'];
  const linkedBefore=await state();
  const complete=await read();
  await button('trip-archive').click();
  assert.deepEqual(await read(),{...complete,archived:true});
  const archivedState=await state();
  for(const key of relatedKeys)assert.deepEqual(archivedState[key],linkedBefore[key],key);
  await button('trip-archive').click();
  assert.deepEqual(await read(),{...complete,archived:false});
  await page.reload();
  await page.getByRole('heading',{name:start.title,exact:true}).waitFor();
  assert.deepEqual(await read(),{...complete,archived:false});
  const after=await state();
  for(const key of relatedKeys)assert.deepEqual(after[key],linkedBefore[key],key);
  for(const key of ['finTx','finAccounts','finBudgets','finGoals','finReserves','stock'])assert.deepEqual(after[key],before[key],key);
  assert.deepEqual(await balance(),settledBalances);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.deepEqual(errors,[]);
  await context.close();
  console.log('Chromium '+width+': complete family trip, '+complete.trip.items.length+' items, '+complete.trip.refs.length+' links, 120 UAH actual, 380 UAH remaining, 70 UAH savings');
 }
}finally{await browser.close()}
