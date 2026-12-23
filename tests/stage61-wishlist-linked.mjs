import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

export async function checkLinkedWishlist({sql,literal,house,a,b,c,d,session,share,base}){
 const change=(kind,id,data,expected)=>({kind,id:kind+':'+id,data:{id,...data},private:true,deleted:false,expected});
 const write=(actor,changes)=>sql(actor,'select public.mp_sync_items('+literal(house)+','+literal(JSON.stringify(changes))+')');
 const [owner,recipient,invited,outsider,anonymous]=await Promise.all([a,b,c,d,null].map(actor=>session(actor)));
 const restricted=await share(owner,'surprise',c);
 await invited.page.goto(restricted);
 await invited.page.getByRole('heading',{name:'SYNTHETIC SECRET MARKER'}).waitFor();
 const goal={title:'SECRET_LINKED_GOAL_61',target:15000,family:false,wishId:'surprise'};
 const event={title:'SECRET_LINKED_EVENT_61',date:'2099-01-05',type:'remind',listId:'surprise'};
 await write(a,[change('finAccounts','private-a',{name:'Тестовий рахунок A',cur:'UAH',type:'cash',shared:false,initial:0})]);
 await write(a,[change('finGoals','allowed-goal',goal),change('events','allowed-event',event),
  {...change('events','public-event',{title:'Спільна контрольна подія',date:'2099-01-05',type:'remind'}),private:false},
  change('finTx','private-plan',{type:'expense',status:'planned',date:'2099-01-05',amount:16000,cur:'UAH',
   accId:'private-a',payee:'SECRET_LINKED_PURCHASE_61',wishId:'surprise',scope:'personal'})]);
 await write(a,[change('finGoals','allowed-goal',{...goal,target:16000},1),
  change('events','allowed-event',{...event,note:'SECRET_LINKED_UPDATED_61'},1)]);
 const reserve=(actorAccount)=>({accId:actorAccount,scope:'personal',cur:'UAH',buckets:{gift:{
  id:'gift',kind:'fund',status:'active',title:'SECRET_LINKED_FUND_61',target:16000,restore:true,wishId:'surprise'
 }},events:[]});
 const purchase=(accId)=>({type:'expense',status:'planned',date:'2099-01-05',amount:16000,cur:'UAH',
  accId,payee:'SECRET_LINKED_PURCHASE_61',wishId:'surprise',scope:'personal'});
 const installment={title:'SECRET_LINKED_INSTALLMENT_61',kind:'installment',direction:'owed',scope:'personal',
  status:'active',opening:16000,cost:16000,deposit:0,cur:'UAH',start:'2099-01-05',wishId:'surprise'};
 await write(a,[change('finReserves','private-a',reserve('private-a')),change('finDebts','allowed-installment',installment)]);
 await write(b,[change('finAccounts','private-b',{name:'Тестовий рахунок B',cur:'UAH',type:'cash',shared:false,initial:0})]);
 for(const [kind,id,data] of [['finReserves','private-b',reserve('private-b')],['finTx','denied-plan',purchase('private-b')],['finDebts','denied-installment',installment]]){
  await assert.rejects(write(b,[change(kind,id,data)]),error=>/ERROR:  (Linked wishlist record unavailable|Wish unavailable)/.test(error.stderr));
  assert.equal(await sql(undefined,'select count(*) from public.items where id='+literal(kind+':'+id)),'0');
 }
 await write(a,[change('hist','linked-history',{key:'private-history',name:'SECRET_LINKED_HISTORY_61',count:2,last:1})]);
 await write(b,[change('finGoals','own-goal',{...goal,title:'Власна ціль B',wishId:'book'}),
  change('hist','own-history',{key:'own-history',name:'Контрольна історія B',count:2,last:1,cat:'food'})]);
 assert.equal(await sql(b,"select data->>'wishId' from public.items where id='finGoals:own-goal'"),'book');
 const before=await sql(undefined,`select jsonb_agg(to_jsonb(i) order by id) from public.items i where id in ('finGoals:allowed-goal','events:allowed-event')`);
 assert.match(before,/16000/);
 assert.match(before,/SECRET_LINKED_UPDATED_61/);
 for(const [role,actor] of [['B',b],['C',c],['D',d],['E',null]]){
  for(const [kind,data] of [['finGoals',goal],['events',event],['wish',{title:'Нова ідея',listId:'surprise'}]]){
   const id='denied-'+role;
   await assert.rejects(write(actor,[change(kind,id,data)]),error=>/ERROR:  (Linked wishlist record unavailable|permission denied|Household access denied)/i.test(error.stderr));
   assert.equal(await sql(undefined,'select count(*) from public.items where id='+literal(kind+':'+id)),'0');
  }
  await assert.rejects(write(actor,[change('finGoals','allowed-goal',{...goal,target:1},2)]));
 }
 assert.equal(await sql(undefined,`select jsonb_agg(to_jsonb(i) order by id) from public.items i where id in ('finGoals:allowed-goal','events:allowed-event')`),before);
 await recipient.refresh();
 const bookUrl=await share(recipient,'book',a);
 const beforeBooking=await recipient.page.evaluate(()=>({
  state:JSON.parse(window.__wishState()).wish, calendar:window.__wishLinked.calendar().replace(/^DTSTAMP:.*$/gm,''),
  reports:Object.fromEntries(Object.entries(window.__wishLinked.finance()).map(([scope,[json]])=>{
   const report=JSON.parse(json);delete report.generated;return [scope,report];
  }))
 }));
 await sql(a,'select public.mp_wish_book('+literal(new URL(bookUrl).hash.slice(11))+
  ",'book','30000000-0000-4000-8000-000000000061')");
 const booking=await sql(undefined,"select id from public.mp_wish_reservations where wish_id='book' and cancelled_at is null");
 assert.match(booking,/^[0-9a-f-]{36}$/);
 for(const [client,actor] of [[owner,a],[recipient,b],[invited,c],[outsider,d],[anonymous,null]]){
  await client.page.goto(base+'?linked#calendar');
  const rows=await client.refresh();
  const fixture=await client.page.evaluate(()=>({
   finance:window.__wishLinked.finance(),calendar:window.__wishLinked.calendar()
  }));
  if(actor===a){
   for(const format of fixture.finance.personal)assert.match(format,/SECRET_LINKED_PURCHASE_61/);
   assert.doesNotMatch(JSON.stringify(fixture.finance.family),/SECRET_LINKED_/);
  }else assert.doesNotMatch(JSON.stringify({rows,fixture}),/SECRET_LINKED_|SYNTHETIC SECRET MARKER/);
  assert.doesNotMatch(fixture.calendar,/SECRET_LINKED_/);
  if(actor===a||actor===b||actor===c)assert.match(fixture.calendar,/Спільна контрольна подія/);
  assert.ok(!JSON.stringify({rows,fixture}).includes(booking));
  if(actor===a){
   const page=client.page;
   await page.evaluate(()=>window.__wishLinked.action('eedit','allowed-event'));
   assert.equal(await page.locator('#mb [name=listId]').inputValue(),'surprise');
   await page.keyboard.press('Escape');
   await page.evaluate(()=>window.__wishLinked.action('goaledit','allowed-goal'));
   assert.equal(await page.locator('#mb [name=title]').inputValue(),goal.title);
   await page.keyboard.press('Escape');
   await page.evaluate(()=>window.__wishLinked.action('goal-daily-from-wish','surprise'));
   assert.equal(await page.locator('#mb [name=wishId]').inputValue(),'surprise');
   await page.keyboard.press('Escape');
   await page.evaluate(()=>window.__wishLinked.action('wish-plan','surprise'));
   assert.equal(await page.locator('#mb [name=wishId]').inputValue(),'surprise');
   await page.keyboard.press('Escape');
  }
  if(actor===b){
   assert.equal(rows.find(row=>row.id==='wish:book').data.title,'Синтетична книжка');
   assert.equal(rows.find(row=>row.id==='wish:book').data.status,'idea');
   assert.deepEqual(await client.page.evaluate(()=>({
    state:JSON.parse(window.__wishState()).wish, calendar:window.__wishLinked.calendar().replace(/^DTSTAMP:.*$/gm,''),
    reports:Object.fromEntries(Object.entries(window.__wishLinked.finance()).map(([scope,[json]])=>{
     const report=JSON.parse(json);delete report.generated;return [scope,report];
    }))
   })),beforeBooking);
   const page=client.page;
   for(const selector of await page.evaluate(()=>window.__wishLinked.selectors())){
    assert.match(selector,/Синтетична книжка/);
    assert.doesNotMatch(selector,/SECRET_LINKED_|SYNTHETIC SECRET MARKER|value="surprise"/);
   }
   await page.evaluate(()=>window.__wishLinked.shopping('receipts'));
   await page.locator('#app').getByRole('heading',{name:'Чеки'}).waitFor();
   assert.doesNotMatch(await page.locator('#app').innerText(),/SECRET_LINKED_|SYNTHETIC SECRET MARKER|бронювання/i);
   await page.evaluate(()=>window.__wishLinked.shopping(''));
   const shopping=await page.locator('#app').innerText();
   assert.match(shopping,/Контрольна історія B/);
   assert.doesNotMatch(shopping,/SECRET_LINKED_|SYNTHETIC SECRET MARKER|бронювання/i);
   const historyOptions=await page.locator('#hist-sq option').evaluateAll(options=>options.map(option=>option.value));
   assert.ok(historyOptions.includes('Контрольна історія B'));
   assert.ok(!historyOptions.includes('SECRET_LINKED_HISTORY_61'));
   for(const [action,id] of [['eedit','allowed-event'],['goaledit','allowed-goal'],['wish-plan','surprise'],['txedit','private-plan']]){
    await page.evaluate(([action,id])=>window.__wishLinked.action(action,id),[action,id]);
    assert.equal(await page.locator('#modal').isVisible(),false);
   }
   await page.evaluate(()=>window.__wishLinked.action('eedit','public-event'));
   assert.equal(await page.locator('#mb [name=listId] option[value=surprise]').count(),0);
   assert.equal(await page.locator('#mb [name=listId] option[value=browser]').count(),1);
   await page.keyboard.press('Escape');
   await page.evaluate(()=>window.__wishLinked.action('gedit','book'));
   const form=page.locator('#mb');
   assert.equal(await form.locator('[name=listId]').inputValue(),'browser');
   assert.equal(await form.locator('[name=listId] option[value=surprise]').count(),0);
   assert.equal(await form.getByText(/бронювання/i).count(),0);
   await page.keyboard.press('Escape');
  }
 }
 for(const [client,scope,format,includesPrivate] of [
  [owner,'personal','csv',true],[owner,'family','json',false],[recipient,'all','html',false]
 ]){
  const page=client.page;
  await page.evaluate(()=>window.__wishLinked.exportScreen());
  const form=page.locator('[data-form=finance-exchange]');
  await form.locator('[name=scope]').selectOption(scope);
  await form.locator('[name=format]').selectOption(format);
  await form.locator('[name=from]').fill('');
  await form.locator('[name=to]').fill('');
  await form.locator('[name=kinds][value=operations]').check();
  await form.getByRole('button',{name:'Експортувати'}).click();
  const [download]=await Promise.all([page.waitForEvent('download'),page.locator('#askYes').click()]);
  const file=await readFile(await download.path(),'utf8');
  assert.ok(download.suggestedFilename().endsWith('.'+format));
  assert.equal(file.includes('SECRET_LINKED_PURCHASE_61'),includesPrivate);
  assert.ok(!file.includes(booking));
 }
 const page=recipient.page;
 const [ics]=await Promise.all([page.waitForEvent('download'),page.evaluate(()=>window.__wishLinked.action('ics'))]);
 const calendarFile=await readFile(await ics.path(),'utf8');
 assert.match(calendarFile,/Спільна контрольна подія/);
 assert.doesNotMatch(calendarFile,/SECRET_LINKED_|SYNTHETIC SECRET MARKER/);
 assert.ok(!calendarFile.includes(booking));
 console.log('G06/G11: role-scoped writes, preserved owner links, worksheet exports, and ordinary wish independent of booking');
}
