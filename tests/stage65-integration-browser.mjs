import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

export async function verifyStage65({actor,house,transport,items,booking}){
 const base=new URL(process.env.MP_TEST_URL||'http://127.0.0.1:18978/');
 const html=(await readFile('index.html','utf8')).replace('offl();route();Cloud.init();',`
 window.startIntegration=(actor,house,rows)=>{
  Cloud.user={id:actor};Cloud.hh={id:house};Cloud.snap={};S={...blank(),people:[],wishLists:[]};Cloud.merge(rows);
  CFG.financeLedger=true;window.__mpCloud=Cloud;Cloud.profile=Cloud.profileKey(actor,house);
  Cloud.sb={rpc:(name,args)=>window.integrationTransport(name,args)};render();
 };
 window.integrationSync=()=>Cloud.sync();
 window.integrationFacts=()=>({
  balances:S.finAccounts.map(account=>[account.id,accBal(account)]),
  saved:S.finGoals.filter(goal=>goal.wishId==='surprise').map(goal=>goalSaved(goal)),
  expense:financeReport(S.finTx,'UAH').expense,
  birthdays:activeCalendarEvents().filter(event=>event.id==='person-birthday:l65-person')
 });
 offl();route();
 `);
 const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
 try{
  const context=await browser.newContext({viewport:{width:1280,height:880},serviceWorkers:'block'});
  await context.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(url.origin!==base.origin)return route.abort();
   if(route.request().isNavigationRequest())return route.fulfill({contentType:'text/html',body:html});
   if(url.pathname==='/config.js')return route.fulfill({contentType:'application/javascript',body:'window.MP_CONFIG={};'});
   return route.continue();
  });
  const page=await context.newPage(),main=page.locator('#app'),modal=page.locator('#modal');
  page.setDefaultTimeout(45000);
  await page.exposeFunction('integrationTransport',(name,args)=>({data:transport(actor,name,args)}));
  await page.clock.setFixedTime(new Date('2027-04-10T12:00:00Z'));
  await page.goto(new URL('#wish',base).href);
  await page.evaluate(({actor,house,rows})=>window.startIntegration(actor,house,rows),{actor,house,rows:transport(actor,'mp_finance_snapshot',{}).rows});
  const btn=(action,id)=>main.locator('[data-act='+action+'][data-id="'+id+'"]').first();
  const clickModal=(action,id)=>modal.locator('[data-act='+action+'][data-id="'+id+'"]').click();
  const sync=async()=>assert.equal(await page.evaluate(()=>window.integrationSync()),true);
  const facts=()=>page.evaluate(()=>window.integrationFacts());
  const rows=kind=>items().filter(row=>row.kind===kind&&!row.deleted);
  const tx=()=>rows('finTx');
  const linkedGoals=()=>rows('finGoals').filter(row=>row.data.wishId==='surprise');
  const navigate=async route=>{await page.evaluate(route=>{location.hash=route},route);await page.waitForURL('**/#'+route)};
  async function submit(form){
   await form.locator('button.pri').click();
   await form.waitFor({state:'hidden'});
   await sync();
  }

  const initial=await facts(),ledger=tx(),holds=booking();
  await btn('gedit','surprise').click();
  await clickModal('wishgoal','surprise');
  await sync();
  assert.equal(linkedGoals().length,1);
  const goal=linkedGoals()[0];
  assert.equal(goal.private,true);
  assert.deepEqual(tx(),ledger);
  await clickModal('wishgoal','surprise');
  await page.keyboard.press('Escape');
  await btn('goaladd',goal.data.id).click();
  const form=page.locator('[data-form=tx]');
  assert.equal(await form.locator('[name=goalId]').inputValue(),goal.data.id);
  await form.locator('[name=amount]').fill('25');
  await submit(form);
  assert.deepEqual(linkedGoals(),[goal]);
  assert.equal(tx().filter(row=>row.data.goalId===goal.data.id&&row.data.type==='save').length,1);
  const saved=await facts();
  assert.deepEqual(saved.saved,[2500]);
  assert.deepEqual(saved.balances,initial.balances);
  assert.equal(saved.expense,initial.expense);
  const afterSaving=tx();
  await navigate('wish');
  await btn('gstat','surprise').click();
  await sync();
  assert.deepEqual(tx(),afterSaving);
  const wish=rows('wish').find(row=>row.data.id==='surprise');
  assert.equal(wish.data.status,'got');
  await btn('gedit','surprise').click();
  await clickModal('wish-buy','surprise');
  await submit(form);
  const expenses=()=>tx().filter(row=>row.data.wishId==='surprise'&&row.data.type==='expense');
  assert.equal(expenses().length,1);
  const [expense]=expenses();
  const [purchasedGoal]=linkedGoals();
  assert.equal(purchasedGoal.id,goal.id);
  assert.equal(purchasedGoal.data.status,'done');
  assert.equal(expense.private,true);
  assert.equal(expense.data.goalId,goal.data.id);
  assert.equal(expense.data.amount,8500);
  const paid=await facts();
  assert.equal(paid.expense,initial.expense+8500);
  assert.equal(new Map(paid.balances).get('k-own'),new Map(initial.balances).get('k-own')-8500);
  assert.equal(new Map(paid.balances).get('k-common'),new Map(initial.balances).get('k-common'));
  await btn('gedit','surprise').click();
  await clickModal('wish-buy','surprise');
  assert.equal(await form.locator('[name=id]').inputValue(),expense.data.id);
  await page.keyboard.press('Escape');
  await btn('gedit','surprise').click();
  await clickModal('wish-finance','surprise');
  const price=page.locator('[data-form=wish-finance]');
  await price.locator('[name=amount]').fill('999');
  await submit(price);
  assert.deepEqual(expenses(),[expense]);
  assert.deepEqual(linkedGoals(),[purchasedGoal]);
  assert.equal(booking(),holds);
  console.log('L02/A: stable private goal, one save without expense, explicit purchase reused, price edit preserves history');

  await navigate('gifts');
  await btn('people-open','l65-person').click();
  await btn('people-idea-link','l65-person').click();
  const link=page.locator('[data-form=people-idea-link]');
  await link.locator('[name=wish]').selectOption('l65-family');
  await submit(link);
  await btn('people-birthday','l65-person').click();
  const birthday=page.locator('[data-form=people-birthday-save]');
  await birthday.locator('[name=enabled]').check();
  await birthday.locator('[name=lead]').selectOption('0');
  await submit(birthday);
  const stable=await facts();
  assert.equal(stable.birthdays.length,1);
  assert.equal(stable.birthdays[0].date,'2027-04-10');
  assert.ok(!rows('events').some(row=>row.data.personId==='l65-person'));
  await navigate('calendar');
  await btn('people-open','l65-person').click();
  await btn('gedit','l65-family').waitFor();
  await navigate('calendar');
  await btn('holiday-budget-open','person-birthday:l65-person').click();
  const budget=page.locator('[data-form=holiday-budget-save]');
  await budget.locator('[name=scope]').selectOption('family');
  await budget.locator('[name=limit]').fill('3000');
  await budget.locator('[name=wish]').selectOption('l65-family');
  // The fixture's first family expense is already linked to another budget.
  await budget.locator('[name=expense]').selectOption('l65-receipt');
  await submit(budget);
  const beforeBudgets=rows('finBudgets');
  const birthdayBudgets=beforeBudgets.filter(row=>row.data.source==='person-birthday:l65-person');
  assert.equal(birthdayBudgets.length,1);
  const [familyBudget]=birthdayBudgets;
  assert.equal(familyBudget.private,false);
  assert.equal(familyBudget.data.day,'2027-04-10');
  assert.equal(familyBudget.data.limit,300000);
  assert.equal(familyBudget.data.cur,'UAH');
  assert.deepEqual(familyBudget.data.wishIds,['l65-family']);
  assert.deepEqual(familyBudget.data.expenseIds,['l65-receipt']);
  assert.match(await main.innerText(),/Витрачено з урахуванням повернень: 190[.]00 UAH/);
  const beforePerson=rows('homeItems').find(row=>row.id==='homeItems:l65-person');
  assert.ok(beforePerson);
  const beforeDelivery=tx();
  assert.ok(beforeDelivery.some(row=>row.id==='finTx:l65-receipt'));
  await navigate('wish');
  await btn('gstat','l65-family').click();
  await sync();
  await navigate('gifts');
  const personBack=btn('people-open','l65-person');
  if(await personBack.count())await personBack.click();
  await btn('people-delivery','l65-family').click();
  await submit(page.locator('[data-form=people-delivery-save]'));
  await navigate('calendar');
  await btn('holiday-budget-open','person-birthday:l65-person').click();
  await btn('holiday-budget-edit',familyBudget.data.id).waitFor();
  assert.match(await main.innerText(),/Витрачено з урахуванням повернень: 190[.]00 UAH/);
  // PostgreSQL rows include their revisions, IDs, and all source links.
  assert.deepEqual(rows('finBudgets'),beforeBudgets);
  assert.deepEqual(rows('homeItems').find(row=>row.id===beforePerson.id),beforePerson);
  const deliveredWish=rows('wish').find(row=>row.id==='wish:l65-family');
  assert.equal(deliveredWish.data.giftPersonId,'l65-person');
  assert.equal(deliveredWish.data.status,'got');
  const history=rows('homeItems').filter(row=>row.data.giftHistory?.wishId==='l65-family');
  assert.equal(history.length,1);
  assert.equal(history[0].data.giftHistory.personId,'l65-person');
  assert.equal(history[0].private,true);
  assert.deepEqual(tx(),beforeDelivery);
  assert.equal(booking(),holds);
  console.log('L07/B: calendar reopened the same budget at 190.00 UAH; budget and person rows and revisions unchanged; one private delivery; ledger unchanged');
 }finally{await browser.close()}
}
