import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';
const url = new URL(process.env.MP_TEST_URL || 'http://127.0.0.1:18978/');
assert.equal(url.hostname, '127.0.0.1');
const offline = process.env.MP_AUTOMATION_OFFLINE === '1';
const executablePath = process.env.MP_CHROMIUM || '/usr/bin/chromium';
const previousClient = execFileSync('git', ['show', '765d6bd:index.html'], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
const browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] });
try {
  for (const width of offline ? [390] : [1280, 390, 320]) {
    const context = await browser.newContext({ viewport: { width, height: 850 }, timezoneId: 'UTC' });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on("pageerror", error => console.error(error));
    await page.clock.setFixedTime(new Date('2028-02-29T12:00:00Z'));
    const fixture = {
      tasks: [
        { id: 'today', title: 'Вчасна справа', due: '2028-02-29', rep: 'weekly' },
        { id: 'later', title: 'Завтра', due: '2028-03-01' },
        { id: 'cancelled', title: 'Скасована справа', due: '2028-02-29', status: 'cancelled' }
      ],
      events: [{ id: 'event', title: 'Звичайна подія', date: '2028-03-01', type: 'meet' }],
      finTx: [{ id: 'money', type: 'income', amount: 100, date: '2028-02-29', cur: 'UAH' }]
    };
    await page.addInitScript(state => {
      const key = 'miy-prostir-test-v1';
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(state));
    }, fixture);
    const state = () => page.evaluate(() => localStorage.getItem('miy-prostir-test-v1:guest:automation-v1'));
    if (!offline && width === 1280) {
      const oldPage = route => route.fulfill({ contentType: 'text/html', body: previousClient });
      await context.route(url.href, oldPage);
      await page.goto(url.href + '#tasks');
      await page.getByText('Вчасна справа', { exact: true }).first().waitFor();
      assert.equal(await state(), null);
      await context.unroute(url.href, oldPage);
    }
    await page.goto(url.href + '?stage=9#automation');
    const rules = page.locator('[data-automation-rule]');
    const runs = page.locator('[data-automation-run]');
    const original = await page.evaluate(() => localStorage.getItem('miy-prostir-test-v1'));
    await page.getByRole('heading', { name: 'Мої правила', exact: true }).waitFor();
    if (offline) {
      await page.evaluate(async () => { await navigator.serviceWorker.ready; });
      await page.reload();
      await page.waitForFunction(() => !!navigator.serviceWorker.controller);
      await context.setOffline(true);
      await page.reload();
      assert.equal(await page.evaluate(() => navigator.onLine), false);
    }
    await page.getByRole('button', { name: 'Події на завтра', exact: true }).click();
    await page.getByRole('button', { name: 'Створити вимкнене правило' }).click();
    await rules.getByText(/Версія 1 · Вимкнено/).waitFor();
    const before = await state();
    await rules.getByRole('button', { name: 'Симуляція' }).click();
    await page.locator('[data-automation-preview] [data-automation-source="event"]').waitFor();
    assert.equal(await state(), before);
    assert.equal(await runs.count(), 0);
    await rules.getByRole('button', { name: 'Увімкнути' }).click();
    await runs.locator('[data-automation-source="event"]').waitFor();
    await runs.getByRole('button', { name: 'Переглянуто' }).click();
    await runs.waitFor({ state: 'detached' });
    await page.reload();
    await rules.getByText(/Версія 1 · Увімкнено/).waitFor();
    assert.equal(await runs.count(), 0);
    const reviewed = JSON.parse(await state());
    assert.equal(reviewed.journal.length, 1);
    assert.equal(JSON.stringify(reviewed.journal).includes('Звичайна подія'), false);
    await rules.getByRole('button', { name: 'Редагувати' }).click();
    await page.getByLabel('Назва правила').fill('Нова назва');
    await page.getByRole('button', { name: 'Зберегти нову версію' }).click();
    await rules.getByText(/Версія 2 · Вимкнено/).waitFor();
    assert.equal(await rules.getAttribute('data-automation-rule'), reviewed.rules[0].id);
    await page.getByRole('button', { name: 'Справи на сьогодні', exact: true }).click();
    await page.getByRole('button', { name: 'Створити вимкнене правило' }).click();
    const list = rules.filter({ hasText: 'Справи на сьогодні' });
    await list.getByRole('button', { name: 'Симуляція' }).click();
    await list.getByRole('button', { name: 'Увімкнути' }).click();
    await runs.locator('[data-automation-source="today"]').waitFor();
    assert.deepEqual(await runs.locator('[data-automation-source]').evaluateAll(items =>
      items.map(item => item.dataset.automationSource)), ['today']);
    await list.getByRole('button', { name: 'Вимкнути' }).click();
    await runs.waitFor({ state: 'detached' });
    page.once('dialog', dialog => dialog.accept());
    await list.getByRole('button', { name: 'Видалити' }).click();
    await list.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => localStorage.getItem('miy-prostir-test-v1')), original);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await rules.getByRole('button', { name: 'Симуляція' }).click();
    await rules.getByRole('button', { name: 'Увімкнути' }).click();
    await runs.getByRole('link', { name: 'Перейти до джерела' }).click();
    await page.waitForURL(value => value.hash === '#calendar');
    console.log('Stage 9 Chromium ' + width + ' px' + (offline ? ' Service Worker offline' : ''));
    await context.close();
  }
} finally {
  await browser.close();
}
