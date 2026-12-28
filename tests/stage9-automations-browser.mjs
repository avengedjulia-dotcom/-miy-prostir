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
        { id: 'edge', title: 'Межа', due: '2028-03-07' },
        { id: 'past', title: 'Минула', due: '2028-02-28' },
        { id: 'outside', title: 'Поза періодом', due: '2028-03-08' },
        { id: 'unknown', title: 'Без дати' },
        { id: 'done', title: 'Виконана', due: '2028-02-29', done: true },
        { id: 'cancelled', title: 'Скасована справа', due: '2028-02-29', status: 'cancelled' }
      ],
      events: [
        { id: 'event', title: 'Звичайна подія', date: '2028-03-01', endDate: '2028-03-02', type: 'meet', leisureId: 'leisure' },
        { id: 'repeat', title: 'Щотижнева подія', date: '2028-02-23', frequency: 'weekly', type: 'meet' },
        { id: 'trip-event', title: 'Подорож у календарі', date: '2028-03-03', type: 'meet' },
        { id: 'birthday', title: 'День народження', date: '2028-03-01', managedBirthday: true },
        { id: 'stock-reminder', title: 'Термін продукту', date: '2028-03-01', foodStockId: 'rice' },
        { id: 'archive-reminder', title: 'Термін документа', date: '2028-03-01', familyArchiveId: 'archive' }
      ],
      homeItems: [
        { id: 'archive', title: 'Архів', familyArchive: { category: 'document' } },
        { id: 'memory', title: 'Спогад', memory: { category: 'event', date: '2028-02-29', text: 'Контроль' } },
        { id: 'leisure', title: 'Дозвілля', leisure: {} },
        { id: 'trip', title: 'Подорож', trip: { from: '2028-03-03', to: '2028-03-04', refs: [{ kind: 'events', id: 'trip-event' }], items: [] } },
        { id: 'rice', title: 'Запас', inventory: { unit: 'г', moves: [] } }
      ],
      finAccounts: [{ id: 'account', name: 'Рахунок', init: 500, cur: 'UAH', type: 'cash' }],
      finTx: [{ id: 'money', type: 'income', amount: 100, accId: 'account', date: '2028-02-29', cur: 'UAH' }]
    };
    await page.addInitScript(state => {
      const key = 'miy-prostir-test-v1';
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(state));
    }, fixture);
    const state = () => page.evaluate(() => localStorage.getItem('miy-prostir-test-v1:guest:automation-v1'));
    const saved = () => page.evaluate(() => localStorage.getItem('miy-prostir-test-v1'));
    let prior;
    if (!offline && width === 1280) {
      const oldPage = route => route.fulfill({ contentType: 'text/html', body: previousClient });
      await context.route(url.href, oldPage);
      await page.goto(url.href + '#tasks');
      await page.getByText('Вчасна справа', { exact: true }).first().waitFor();
      const origin = new URL(page.url()).origin;
      assert.equal(origin, url.origin);
      prior = await saved();
      assert.deepEqual(JSON.parse(prior), fixture);
      assert.equal(await state(), null);
      await context.unroute(url.href, oldPage);
    }
    await page.goto(url.href + '?stage=9#automation');
    const rules = page.locator('[data-automation-rule]');
    const runs = page.locator('[data-automation-run]');
    const original = await saved();
    if (prior) assert.equal(original, prior);
    await page.getByRole('heading', { name: 'Мої правила', exact: true }).waitFor();
    if (offline) {
      await page.evaluate(async () => { await navigator.serviceWorker.ready; });
      await page.reload();
      await page.waitForFunction(() => !!navigator.serviceWorker.controller);
      await context.setOffline(true);
      await page.reload();
      assert.equal(await page.evaluate(() => navigator.onLine), false);
    }
    const form = page.locator('form[data-form="automation-save"]');
    const formFields = () => form.evaluate(node => Object.fromEntries(
      ['name','scope','trigger','action','days'].map(key => [key, new FormData(node).get(key)])));
    const sourceRows = area => area.locator('[data-automation-source]').evaluateAll(nodes =>
      nodes.map(node => [node.dataset.automationSource, node.textContent]));
    const template = async (name, trigger, action, days) => {
      await page.getByRole('button', { name, exact: true }).click();
      assert.deepEqual(await formFields(), {name, scope:'personal', trigger, action, days:String(days)});
    };
    const tomorrow = [['event','Звичайна подія · 2028-03-01'], ['repeat','Щотижнева подія · 2028-03-01']];
    const today = [['today','Вчасна справа · 2028-02-29']];
    await template('Події на завтра', 'calendarDay', 'remind', 1);
    await page.getByRole('button', { name: 'Створити вимкнене правило' }).click();
    await rules.getByText(/Версія 1 · Вимкнено/).waitFor();
    const before = await state();
    await rules.getByRole('button', { name: 'Симуляція' }).click();
    await page.locator('[data-automation-preview] [data-automation-source="event"]').waitFor();
    assert.deepEqual(await sourceRows(page.locator('[data-automation-preview]')), tomorrow);
    assert.equal(await state(), before);
    assert.equal(await runs.count(), 0);
    await rules.getByRole('button', { name: 'Увімкнути' }).click();
    await runs.locator('[data-automation-source="event"]').waitFor();
    assert.deepEqual(await sourceRows(runs), tomorrow);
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
    const daysInput=form.locator('select[name=days]');
    await daysInput.evaluate(node=>node.add(new Option('8','8')));
    await daysInput.selectOption('8');
    const invalidBaseline=await state();
    await page.getByRole('button', { name: 'Зберегти нову версію' }).click();
    await page.getByText('Перевірте назву, простір, умову й дію правила.').waitFor();
    assert.equal(await state(),invalidBaseline);
    await daysInput.selectOption('7');
    await page.getByRole('button', { name: 'Зберегти нову версію' }).click();
    await rules.getByText(/Версія 2 · Вимкнено/).waitFor();
    assert.equal(await rules.getAttribute('data-automation-rule'), reviewed.rules[0].id);
    await template('Справи на сьогодні', 'taskDue', 'list', 0);
    await page.getByRole('button', { name: 'Створити вимкнене правило' }).click();
    const list = rules.filter({ hasText: 'Справи на сьогодні' });
    await list.getByRole('button', { name: 'Симуляція' }).click();
    assert.deepEqual(await sourceRows(page.locator('[data-automation-preview]')), today);
    await list.getByRole('button', { name: 'Увімкнути' }).click();
    await runs.locator('[data-automation-source="today"]').waitFor();
    assert.deepEqual(await runs.locator('[data-automation-source]').evaluateAll(items =>
      items.map(item => item.dataset.automationSource)), ['today']);
    await list.getByRole('button', { name: 'Вимкнути' }).click();
    await runs.waitFor({ state: 'detached' });
    page.once('dialog', dialog => dialog.accept());
    await list.getByRole('button', { name: 'Видалити' }).click();
    await list.waitFor({ state: 'detached' });
    await template('Справи найближчого тижня', 'taskDue', 'suggest', 7);
    await page.getByRole('button', { name: 'Створити вимкнене правило' }).click();
    const suggestion = rules.filter({ hasText: 'Справи найближчого тижня' });
    await suggestion.getByRole('button', { name: 'Симуляція' }).click();
    const week = [...today, ['later','Завтра · 2028-03-01'], ['edge','Межа · 2028-03-07']];
    assert.deepEqual(await sourceRows(page.locator('[data-automation-preview]')), week);
    await suggestion.getByRole('button', { name: 'Увімкнути' }).click();
    await runs.locator('[data-automation-source="edge"]').waitFor();
    assert.deepEqual(await sourceRows(runs), week);
    await runs.getByRole('link', { name: 'Перейти до джерела' }).click();
    await page.waitForURL(value => value.hash === '#tasks');
    await page.goto(url.href + '?stage=9#automation');
    await suggestion.getByRole('button', { name: 'Вимкнути' }).click();
    page.once('dialog', dialog => dialog.accept());
    await suggestion.getByRole('button', { name: 'Видалити' }).click();
    await suggestion.waitFor({ state: 'detached' });
    assert.equal(await saved(), original);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await rules.getByRole('button', { name: 'Симуляція' }).click();
    await rules.getByRole('button', { name: 'Увімкнути' }).click();
    await runs.locator('[data-automation-source="trip-event"]').waitFor();
    assert.deepEqual(await sourceRows(runs), [...tomorrow,['trip-event','Подорож у календарі · 2028-03-03']]);
    await runs.getByRole('link', { name: 'Перейти до джерела' }).click();
    await page.waitForURL(value => value.hash === '#calendar');
    console.log('Stage 9 Chromium ' + width + ' px' + (offline ? ' Service Worker offline' : ''));
    await context.close();
  }
} finally {
  await browser.close();
}
