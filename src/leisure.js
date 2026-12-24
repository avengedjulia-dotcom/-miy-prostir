/* Каталог дозвілля та спільні правила відбору. */
((root) => {
  'use strict';
  const categories = { date:'Побачення', home:'Домашні розваги', games:'Настільні ігри',
    dining:'Ресторани', events:'Заходи', places:'Цікаві місця' };
  const moods = { calm:'Спокійний', active:'Активний', romantic:'Романтичний', social:'Товариський' };
  const seasons = { any:'Цілий рік', spring:'Весна', summer:'Літо', autumn:'Осінь', winter:'Зима' };

  function normalize(values, parseMoney) {
    const {category, mood, season, duration, budget} = values;
    const minutes = duration === '' ? null : Number(duration);
    const minor = budget === '' ? null : parseMoney(budget);
    if (!Object.hasOwn(categories, category) || !Object.hasOwn(moods, mood) || !Object.hasOwn(seasons, season) ||
        (duration !== '' && (!/^\d{1,5}$/.test(duration) || minutes < 1 || minutes > 10080)) ||
        (budget !== '' && (!Number.isSafeInteger(minor) || minor < 0))) return null;
    return {category, mood, season, minutes, budget:minor};
  }

  function match(idea, {category, mood, season, minutes, budget}) {
    return (!category || idea.category === category) &&
      (!mood || idea.mood === mood) &&
      (!season || idea.season === season || idea.season === 'any') &&
      (minutes == null || idea.minutes != null && idea.minutes <= minutes) &&
      (budget == null || idea.budget != null && idea.budget <= budget);
  }

  const eligible = (rows, filters, archived = false) =>
    rows.filter(row => !!row.archived === archived && match(row.leisure, filters));
  function pick(rows, filters, random = Math.random) {
    const candidates = eligible(rows, filters);
    return candidates[Math.floor(random() * candidates.length)] || null;
  }
  const api = {categories, moods, seasons, normalize, eligible, pick};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MPLeisure = api;
})(globalThis);
