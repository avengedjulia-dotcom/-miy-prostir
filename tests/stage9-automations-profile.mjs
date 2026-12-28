import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

// Invoked through the 8.3 disposable PostgreSQL fixture, which supplies real authorized RPC snapshots.
export async function verifyWrappedProfiles({ house, actors, snapshot, sync, read, revoke, verifyReconnect = false }) {
  const date = '2028-02-29';
  const item = (kind, id, data, personal = false) => ({
    id: kind+':'+id, kind, data: { ...data, id, private: personal }, private: personal, deleted: false, expected: null
  });
  const [owner] = actors;
  sync(owner, item('tasks','auto-shared-task',{title:'Спільна справа',due:date}),
    item('homeItems','auto-stock',{title:'Запас',inventory:{unit:'г',moves:[
      {id:'receipt',lot:'first',kind:'receive',qty:'500000000',date,actor:owner,meta:{}}
    ]}}));
  for (const [index, actor] of actors.slice(0,3).entries()) {
    sync(actor, item('tasks','auto-own-'+index,{title:'Власна справа '+index,due:date},true));
  }
  const base = 'http://127.0.0.1:18978/';
  const html = (await readFile('index.html', 'utf8')).replace('offl();route();Cloud.init();', `
    window.testProfile=(actor, house, projection)=>{
      Cloud.user={id:actor}; Cloud.hh={id:house}; CFG.financeLedger=true;
      Cloud.switchStore(Cloud.profileKey(actor,house));
      if(projection){Cloud.merge(projection.rows);Cloud.ledger={movements:projection.movements};}
      window.__mpCloud=Cloud;
      Cloud.sb={rpc:(name,args)=>window.testTransport(actor,name,args)};
      Cloud.storeLocal(); render();
    };
    window.testSync=()=>Cloud.sync();
    window.testSources=()=>automationSources(today());
    window.testBalances=()=>S.finAccounts.filter(row=>row.id.startsWith('wrapped-')).map(row=>[row.id,accBal(row)]).sort();
    window.testRules=()=>automationRead().rules;
    window.testStored=()=>JSON.parse(localStorage.getItem(Cloud.profile));
    window.testAutomationState=automationRead;
    window.testReview=async (id, revision, run)=>automationWrite(automationKey(),revision,{type:'review',id,key:run});
    offl();route();
  `);
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
  try {
    const context = await browser.newContext({ serviceWorkers: 'block', timezoneId: 'UTC' });
    await context.route('**/*', route => {
      const request = new URL(route.request().url());
      if (request.origin !== new URL(base).origin) return route.abort();
      if (route.request().isNavigationRequest()) return route.fulfill({ contentType: 'text/html', body: html });
      if (request.pathname === '/config.js') return route.fulfill({ contentType: 'application/javascript', body: 'window.MP_CONFIG={};' });
      return route.fulfill({ path: '.' + request.pathname });
    });
    const page = await context.newPage();
    await page.clock.setFixedTime(new Date('2028-02-29T12:00:00Z'));
    let reads = 0, writes = 0;
    await page.exposeFunction('testTransport', (actor, name, args) => {
      if (name === 'mp_finance_snapshot') { reads++; return { data: snapshot(actor) }; }
      writes++;
      return { data: sync(actor, ...args.p_changes) };
    });
    const mount = (actor, online = true) => page.evaluate(({ actor, house, projection }) =>
      window.testProfile(actor, house, projection), { actor, house, projection: online ? snapshot(actor) : null });
    const sources = () => page.evaluate(() => window.testSources().map(({ id, scope, trigger, date }) => [id, scope, trigger, date]).sort());
    await page.goto(base + '#automation');
    const initial = read();
    assert.equal(initial.find(row=>row.id==='homeItems:auto-stock').data.inventory.moves[0].qty,'500000000');
    const balances = () => page.evaluate(() => window.testBalances());
    for (const [index, actor] of actors.entries()) {
      await mount(actor);
      if (index === 3) {
        assert.deepEqual(await sources(), []);
        assert.deepEqual(await balances(), []);
        assert.equal(await page.evaluate(() => window.testSync()), false);
        await page.getByText('Доступ до родинного профілю відкликано.').waitFor();
        assert.equal(await page.locator('select[name=scope] option[value=family]').count(),0);
        continue;
      }
      const shared = [['wrapped-event', 'family','calendarDay',date],['auto-shared-task','family','taskDue',date]];
      const personal = [['auto-own-'+index,'personal','taskDue',date]];
      if(index<2)personal.push(['wrapped-'+['a','b'][index]+'-event','personal','calendarDay',date]);
      assert.deepEqual(await sources(), [...personal, ...shared].sort());
      const expectedBalances = index===0?[['wrapped-private-account',4930],['wrapped-shared',20855]]:[['wrapped-shared',20855]];
      assert.deepEqual(await balances(),expectedBalances);
      if (index === 2) continue;
      const label = 'Правило ' + ['A','B'][index];
      await page.getByRole('button', { name: 'Події на завтра' }).click();
      await page.getByLabel('Назва правила').fill(label);
      await page.locator('select[name=scope]').selectOption(index ? 'family' : 'personal');
      await page.getByRole('button', { name: 'Створити вимкнене правило' }).click();
      const rule = page.locator('[data-automation-rule]').filter({ hasText: label });
      await rule.getByRole('button', { name: 'Симуляція' }).click();
      await rule.getByRole('button', { name: 'Увімкнути' }).click();
      const result = page.locator('[data-automation-run] [data-automation-source]');
      await result.waitFor();
      assert.deepEqual(await result.evaluateAll(rows => rows.map(row => row.dataset.automationSource)),
        [index ? 'wrapped-event' : 'wrapped-a-event']);
      if(index===1){
        const [original]=await page.evaluate(()=>window.testRules());
        assert.deepEqual(original,{id:original.id,name:'Правило B',scope:'family',days:1,
          trigger:'calendarDay',action:'remind',version:1,enabled:true});
        await rule.getByRole('button',{name:'Редагувати'}).click();
        await page.getByLabel('Назва правила').fill('Оновлене правило B');
        for(const [field,value] of Object.entries({scope:'personal',trigger:'taskDue',action:'suggest',days:'7'}))
          await page.locator('select[name='+field+']').selectOption(value);
        await page.getByRole('button',{name:'Зберегти нову версію'}).click();
        const edited=page.locator('[data-automation-rule]').filter({hasText:'Оновлене правило B'});
        await edited.getByText(/Версія 2 · Вимкнено/).waitFor();
        const expected={id:original.id,name:'Оновлене правило B',scope:'personal',days:7,
          trigger:'taskDue',action:'suggest',version:2,enabled:false};
        assert.deepEqual(await page.evaluate(()=>window.testRules()),[expected]);
        assert.equal(await result.count(),0);
        await page.reload();
        await mount(actor,false);
        assert.deepEqual(await page.evaluate(()=>window.testRules()),[expected]);
        assert.equal(await edited.getByRole('button',{name:'Увімкнути'}).count(),0);
        await edited.getByRole('button',{name:'Симуляція'}).click();
        await edited.getByRole('button',{name:'Увімкнути'}).click();
        await result.filter({hasText:'Власна справа 1'}).waitFor();
      }
      assert.deepEqual(await balances(),expectedBalances);
    }
    assert.deepEqual(read(), initial);
    const onlineReads = reads;
    await context.setOffline(true);
    const changedSources=verifyReconnect?[
      {kind:'events',id:'events:wrapped-a-event',title:'Подію A оновлено офлайн',date:'2028-03-01'},
      {kind:'tasks',id:'tasks:auto-own-1',title:'Справу B оновлено офлайн',date:'2028-03-01'}
    ]:[];
    let afterServerChanges=initial;
    for(const [index,change] of changedSources.entries()){
      const original=initial.find(row=>row.id===change.id);
      const data={...original.data,title:change.title,[change.kind==='events'?'date':'due']:change.date};
      sync(actors[index],{id:change.id,kind:change.kind,data,private:true,deleted:false,expected:original.revision});
      const current=read().find(row=>row.id===change.id);
      assert.equal(current.revision,original.revision+1);
      assert.deepEqual(current.data,data);
      afterServerChanges=afterServerChanges.map(row=>row.id===change.id?current:row);
    }
    assert.deepEqual(read(),afterServerChanges);
    const cached=[];
    for (let index = 0; index < 2; index++) {
      await page.reload();
      await mount(actors[index], false);
      assert.equal(await page.evaluate(() => navigator.onLine), false);
      const result = page.locator('[data-automation-run] [data-automation-source]');
      await result.waitFor();
      assert.deepEqual(await result.evaluateAll(rows => rows.map(row => row.dataset.automationSource)),
        [index ? 'auto-own-1' : 'wrapped-a-event']);
      if(verifyReconnect){
        const original=initial.find(row=>row.id===changedSources[index].id);
        assert.equal(await result.textContent(),original.data.title+' · '+date);
        const store=await page.evaluate(()=>window.testStored());
        assert.equal(store.snap[original.id].revision,original.revision);
        assert.deepEqual(store.state[original.kind].find(row=>row.id===original.data.id),original.data);
        cached.push(store);
      }
      assert.equal(await page.locator('[data-automation-rule]').count(), 1);
      assert.ok((await page.locator('[data-automation-rule]').textContent()).includes(index?'Оновлене правило B':'Правило A'));
    }
    assert.equal(reads, onlineReads);
    let staleButton;
    if(verifyReconnect){
      const automation=await page.evaluate(()=>window.testAutomationState());
      const [rule]=automation.rules;
      assert.equal(rule.enabled,true);
      const run=await page.locator('[data-automation-run]').getAttribute('data-automation-run');
      staleButton={id:rule.id,revision:automation.revision,run};
    }else{
      const edited=page.locator('[data-automation-rule]').filter({hasText:'Оновлене правило B'});
      const [record]=await page.evaluate(()=>window.testRules());
      assert.equal(await edited.getAttribute('data-automation-rule'),record.id);
      page.once('dialog',dialog=>dialog.accept());
      await edited.getByRole('button',{name:'Видалити'}).click();
      await edited.waitFor({state:'detached'});
      assert.deepEqual(await page.evaluate(()=>window.testRules()),[]);
      assert.deepEqual(await balances(),[['wrapped-shared',20855]]);
    }
    await context.setOffline(false);
    if (verifyReconnect) {
      await mount(actors[0], false);
      assert.equal(await page.evaluate(() => window.testSync()), true);
      assert.equal(reads, onlineReads + 1);
      assert.deepEqual(await sources(), [
        ['auto-own-0','personal','taskDue',date],
        ['auto-shared-task','family','taskDue',date],
        ['wrapped-a-event','personal','calendarDay','2028-03-01'],
        ['wrapped-event','family','calendarDay',date]
      ]);
      const changed=afterServerChanges.find(row=>row.id===changedSources[0].id);
      const fresh=await page.evaluate(()=>window.testStored());
      assert.deepEqual(fresh.state.events, cached[0].state.events.map(row=>row.id===changed.data.id?changed.data:row));
      assert.equal(fresh.snap[changed.id].revision,changed.revision);
      const omitChanged=store=>{
        const {events,prefs,...other}=store.state;
        const {productivity,...otherPrefs}=prefs;
        if(productivity)
          for(const list of ['categories','goals','habits','noteLinks','projects','sessions','templates','views'])
            assert.deepEqual(productivity[list],[]);

        const {[changed.id]:changedStamp,...snap}=store.snap;
        return {other,otherPrefs,snap};
      };
      assert.deepEqual(omitChanged(fresh),omitChanged(cached[0]));
      assert.deepEqual(await page.locator('[data-automation-run] [data-automation-source]').allTextContents(),
        [changed.data.title+' · 2028-03-01']);
      await mount(actors[1], false);
      assert.deepEqual(await page.evaluate(()=>window.testStored()),cached[1]);
      console.log('Stage 10 PostgreSQL / Chromium: cached A reconnects to fresh RPC, B reconnects after revocation');
    }
    if(verifyReconnect){
      assert.equal(await page.locator('[data-automation-rule]').count(),1);
      assert.equal(await page.locator('[data-automation-run]').count(),1);
    }
    revoke();
    assert.equal(await page.evaluate(() => window.testSync()), false);
    await page.getByText('Доступ до родинного профілю відкликано.').waitFor();
    const assertDenied = async ()=>{
      assert.equal(await page.locator('[data-automation-rule], [data-automation-run], [data-act="automation-review"]').count(),0);
      if(staleButton){
        const original=await page.evaluate(()=>window.testAutomationState());
        assert.equal(original.rules[0].enabled,true);
        await page.evaluate(({id,revision,run})=>window.testReview(id,revision,run),staleButton);
        await page.getByText('Профіль змінився або доступ відкликано.',{exact:true}).waitFor();
        assert.deepEqual(await page.evaluate(()=>window.testAutomationState()),original);
      }
    };
    await assertDenied();
    await context.setOffline(true);
    await page.reload();
    await mount(actors[1], false);
    await page.getByText('Доступ до родинного профілю відкликано.').waitFor();
    await assertDenied();
    assert.equal(writes, 0);
    assert.deepEqual(read(), afterServerChanges);
    console.log('Stage 9 PostgreSQL 16 / Chromium: projected scopes A–D, cached A/B reload, confirmed revocation, zero writes');
  } finally {
    await browser.close();
  }
}
