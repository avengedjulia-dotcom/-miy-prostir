/* Контракти реєстру, локального сховища та публічного знімка. */
(() => {
  'use strict';

  const definitions = [
    ['today','Мій день','Підсумок дня та віджети','home','#D4F84C','Щодня'],
    ['tasks','Справи','Плани, терміни й підзадачі','tasks','#A47AF5','Щодня',['task'],['today','prio','work','home','later']],
    ['calendar','Календар','Події та найближчі дати','calendar','#7DD6F5','Щодня',['event'],['week','events','bdays']],
    ['shop','Покупки','Списки та історія покупок','shop','#FFE36B','Дім',['shop'],['shop']],
    ['wish','Вішліст','Бажання та ідеї подарунків','wish','#F5ACD7','Дім',['gift'],['wish']],
    ['fin','Фінанси','Рахунки, операції та бюджет','fin','#FF9854','Дім',['income','expense'],['fin']],
    ['home','Наш дім','Справи й картки дому','home','#70D4AB','Дім'],
    ['recipes','Рецепти та меню','Рецепти й плани харчування','recipes','#FF657D','Дім',['recipe'],['menu']],
    ['cooking','Що приготувати','Підбір страв із домашніх запасів','recipes','#F5ACD7','Дім'],
    ['menu','Меню','Сімейний календар харчування','recipes','#FFC89F','Дім'],
    ['supplies','Домашні запаси','Продукти та терміни придатності','shop','#FFE36B','Дім',[],['stock']],
    ['pets','Тварини','Профілі та догляд','heart','#F5ACD7','Дім'],
    ['plants','Рослини','Колекція й догляд','home','#70D4AB','Дім'],
    ['leisure','Дозвілля','Ідеї для відпочинку','star','#FFE36B','Життя'],
    ['media','Медіатека','Книги, фільми та ігри','grid','#A47AF5','Життя'],
    ['trips','Подорожі','Маршрути та плани','calendar','#7DD6F5','Життя'],
    ['gifts','Свята та подарунки','Дати й підготовка сюрпризів','wish','#F5ACD7','Життя'],
    ['selfcare','Догляд за собою','Процедури та косметика','heart','#F5ACD7','Життя'],
    ['projects','Хобі та проєкти','Етапи, матеріали та ідеї','grid','#A47AF5','Життя'],
    ['habits','Звички','Розклад і відмітки','tick','#FF657D','Щодня',['habit'],['habits','habitprogress']],
    ['goals','Цілі','Етапи та прогрес','star','#FF9854','Щодня',['goal'],['dailygoals','goalprogress']],
    ['notes','Нотатки та ідеї','Тексти та чеклісти','notes','#DED0FC','Щодня',['note'],['notes']],
    ['storage','Сімейний архів','Гарантії, чеки, інструкції, контакти й документи','trash','#DED0FC','Дім'],
    ['memories','Спогади','Родинна хронологія','heart','#F5ACD7','Життя'],
    ['inbox','Вхідні','Чернетки, думки та посилання','notes','#FFE36B','Щодня',['inbox']],
    ['stats','Підсумки','Особисті й родинні підсумки тижня, місяця та року','stats','#A47AF5','Щодня',[],['stats','spend']],
    ['automation','Автоматизації','Правила та повторювані дії','sync','#7DD6F5','Щодня'],
    ['family','Родина','Учасники та спільні справи','users','#7DD6F5','Дім']
  ];

  function registry(adapters) {
    return definitions.map(([id, title, description, icon, accent, category, actions = [], widgets = []]) => {
      const adapter = adapters[id] || {};
      return {
        id, title, description, icon, accent, category, actions, widgets,
        route: adapter.route || id,
        status: adapter.render ? 'available' : 'planned',
        render: adapter.render,
        search: adapter.search,
        canOpen: adapter.canOpen || (() => true),
        settings: { required: ['today','calendar','family'].includes(id) },
        integrations: adapter.integrations || []
      };
    });
  }

  function inboxRepository(storage, keyForProfile) {
    function read(profile) {
      const raw = storage.getItem(keyForProfile(profile));
      if (!raw) return [];
      const stored = JSON.parse(raw);
      if (stored.version !== 1 || !Array.isArray(stored.entries)) throw new Error('Unsupported inbox format');
      return stored.entries;
    }
    return {
      read,
      write(profile, entries) {
        read(profile);
        storage.setItem(keyForProfile(profile), JSON.stringify({ version: 1, entries }));
      }
    };
  }

  const snapshotFields = {
    tasks: { due:'Термін', time:'Час', prio:'Пріоритет' },
    shop: { qty:'Кількість', cat:'Категорія' },
    wish: { price:'Ціна', cat:'Категорія', prio:'Пріоритет' }
  };

  function makeSnapshot(kind, rows, fields) {
    return {
      version: 1,
      kind,
      entries: rows.map(({ type, title, record }) => {
        const details = Object.entries(snapshotFields[type] || {})
          .filter(([key]) => fields.has(type + ':' + key) && typeof record[key] === 'string' && record[key])
          .map(([key, label]) => ({ label, value: record[key].slice(0,100) }));
        return { type, title: title.slice(0,180), details };
      })
    };
  }

  window.MPStageOne = { registry, inboxRepository, makeSnapshot, snapshotFields };
})();
