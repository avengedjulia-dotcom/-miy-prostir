import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
const url=new URL(process.env.MP_TRAVEL_OFFLINE_URL||'http://127.0.0.1:18981/');
assert.ok(['127.0.0.1','localhost'].includes(url.hostname));
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost']});
try{
 const context=await browser.newContext();
 const page=await context.newPage();
 await page.clock.setFixedTime(new Date('2027-04-10T12:00:00Z'));
 await page.goto(new URL('#trips',url).href);
 await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
 await context.setOffline(true);
 const button=action=>page.locator('[data-act='+action+']:visible').first();
 const form=name=>page.locator('[data-form='+name+']');
 const submit=target=>target.locator('button.pri').click();
 const state=()=>page.evaluate(()=>window.__mpFin.S.homeItems.find(row=>row.trip));
 await button('trip-new').click();
 const trip=form('trip-save');
 await trip.locator('[name=title]').fill('Подорож без мережі');
 await trip.locator('[name=destination]').fill('Тестове місце');
 await trip.locator('[name=to]').fill('2027-04-12');
 await submit(trip);
 const first=await state();
 await page.reload();
 await button('trip-open').click();
 await button('trip-edit').click();
 await trip.locator('[name=notes]').fill('Офлайн нотатка');
 await submit(trip);
 const part=form('trip-part');
 const entry=(id,action)=>page.locator('[data-trip-entry="'+id+'"] [data-act="'+action+'"]');
 async function add(kind,title,values={}){
  await page.locator('[data-trip-section='+kind+'] [data-act=trip-part]').click();
  await part.locator('[name=title]').fill(title);
  for(const [key,value] of Object.entries(values)){
   const input=part.locator('[name='+key+']');
   if(key==='route')await input.selectOption(value);
   else await input.fill(value);
  }
  await submit(part);
  return (await state()).trip.items.find(item=>item.title===title);
 }
 const route1=await add('route','Перший пункт'),route2=await add('route','Другий пункт');
 await entry(route2.id,'trip-up').click();
 const day1=await add('days','Перший день',{date:'2027-04-10',route:route1.id});
 const day2=await add('days','Другий день',{date:'2027-04-11',route:route2.id});
 const bag=await add('packing','Річ офлайн',{qty:'2'});
 const controls=[await add('route','Зайвий пункт'),await add('days','Зайвий день',{date:'2027-04-12'}),await add('packing','Зайва річ')];
 for(const id of [route1.id,day1.id,bag.id]){
  await entry(id,'trip-part-edit').click();
  await part.locator('[name=notes]').fill('Уточнення без мережі');
  await submit(part);
 }
 for(const item of controls)await entry(item.id,'trip-part-remove').click();
 await entry(bag.id,'trip-pack').click();
 function assertExact(row){
  assert.equal(row.id,first.id);
  assert.equal(row.trip.notes,'Офлайн нотатка');
  assert.deepEqual([row.trip.from,row.trip.to],['2027-04-10','2027-04-12']);
  assert.deepEqual(row.trip.items.map(item=>item.id),[route2.id,route1.id,day1.id,day2.id,bag.id]);
  assert.deepEqual(row.trip.items.filter(item=>item.kind==='days').map(item=>[item.id,item.date,item.route]),
   [[day1.id,'2027-04-10',route1.id],[day2.id,'2027-04-11',route2.id]]);
  for(const id of [route1.id,day1.id,bag.id])assert.equal(row.trip.items.find(item=>item.id===id).notes,'Уточнення без мережі');
  const packed=row.trip.items.find(item=>item.id===bag.id);
  assert.equal(packed.qty,2);
  assert.equal(packed.packed,true);
  for(const control of controls)assert.ok(!row.trip.items.some(item=>item.id===control.id||item.title===control.title));
 }
 const offline=await state();
 assertExact(offline);
 await page.reload();
 await button('trip-open').click();
 assertExact(await state());
 assert.deepEqual(await state(),offline);
 await button('trip-archive').click();
 assertExact(await state());
 assert.deepEqual(await state(),{...offline,archived:true});
 await page.reload();
 await button('trip-archives').click();
 await button('trip-open').click();
 assertExact(await state());
 assert.deepEqual(await state(),{...offline,archived:true});
 await button('trip-archive').click();
 const restored=await state();
 assertExact(restored);
 assert.deepEqual(restored,{...offline,archived:false});
 await page.reload();
 await button('trip-open').waitFor();
 assertExact(await state());
 assert.deepEqual(await state(),restored);
 console.log('Chromium ZIP offline: offline route, days and packing CRUD, order, dates, links, archive and reload');
}finally{await browser.close()}
