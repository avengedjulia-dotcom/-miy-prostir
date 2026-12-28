import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

// Invoked through the 8.3 disposable PostgreSQL fixture, which supplies real authorized RPC snapshots.
export async function verifyWrappedProfiles({ house, actors, snapshot, sync, read, revoke }) {
  const base = 'http://127.0.0.1:18978/';
  const html = (await readFile('index.html', 'utf8')).replace('offl();route();Cloud.init();', `
    window.testProfile=(actor, house, rows)=>{
      Cloud.user={id:actor}; Cloud.hh={id:house}; CFG.financeLedger=true;
      Cloud.switchStore(Cloud.profileKey(actor,house));
      if(rows)Cloud.merge(rows);
      Cloud.sb={rpc:(name,args)=>window.testTransport(actor,name,args)};
      Cloud.storeLocal(); render();
    };
    window.testSync=()=>Cloud.sync();
    window.testSources=()=>automationSources(today());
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
    const mount = (actor, online = true) => page.evaluate(({ actor, house, rows }) =>
      window.testProfile(actor, house, rows), { actor, house, rows: online ? snapshot(actor)?.rows : null });
    const sources = () => page.evaluate(() => window.testSources().filter(row => row.trigger === 'calendarDay')
      .map(({ id, scope }) => [id, scope]).sort());
    await page.goto(base + '#automation');
    const initial = read();
    for (const [index, actor] of actors.entries()) {
      await mount(actor);
      if (index === 3) {
        assert.deepEqual(await sources(), []);
        assert.equal(await page.evaluate(() => window.testSync()), false);
        await page.getByText('Доступ до родинного профілю відкликано.').waitFor();
        continue;
      }
      const shared = [['wrapped-event', 'family']];
      const personal = index < 2 ? [['wrapped-' + ['a','b'][index] + '-event', 'personal']] : [];
      assert.deepEqual(await sources(), [...personal, ...shared]);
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
    }
    assert.deepEqual(read(), initial);
    const onlineReads = reads;
    await context.setOffline(true);
    for (let index = 0; index < 2; index++) {
      await page.reload();
      await mount(actors[index], false);
      assert.equal(await page.evaluate(() => navigator.onLine), false);
      const result = page.locator('[data-automation-run] [data-automation-source]');
      await result.waitFor();
      assert.deepEqual(await result.evaluateAll(rows => rows.map(row => row.dataset.automationSource)),
        [index ? 'wrapped-event' : 'wrapped-a-event']);
      assert.equal(await page.locator('[data-automation-rule]').count(), 1);
      assert.ok((await page.locator('[data-automation-rule]').textContent()).includes('Правило ' + ['A','B'][index]));
    }
    assert.equal(reads, onlineReads);
    await context.setOffline(false);
    revoke();
    assert.equal(await page.evaluate(() => window.testSync()), false);
    await page.getByText('Доступ до родинного профілю відкликано.').waitFor();
    await context.setOffline(true);
    await page.reload();
    await mount(actors[1], false);
    await page.getByText('Доступ до родинного профілю відкликано.').waitFor();
    assert.equal(await page.locator('[data-automation-run]').count(), 0);
    assert.equal(writes, 0);
    assert.deepEqual(read(), initial);
    console.log('Stage 9 PostgreSQL 16 / Chromium: projected scopes A–D, cached A/B reload, confirmed revocation, zero writes');
  } finally {
    await browser.close();
  }
}
