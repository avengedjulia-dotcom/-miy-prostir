/* Local, read-only rules over the currently authorized profile projection. */
(() => {
  'use strict';
  const triggers = Object.freeze({ taskDue: 'Термін справи', calendarDay: 'Подія в календарі' });
  const actions = Object.freeze({ suggest: 'Пропозиція', remind: 'Нагадування в застосунку', list: 'Розумний список' });
  const templates = Object.freeze([
    Object.freeze({ name: 'Справи на сьогодні', trigger: 'taskDue', action: 'list', days: 0 }),
    Object.freeze({ name: 'Події на завтра', trigger: 'calendarDay', action: 'remind', days: 1 }),
    Object.freeze({ name: 'Справи найближчого тижня', trigger: 'taskDue', action: 'suggest', days: 7 })
  ]);
  const limits = Object.freeze({ rules: 12, results: 10, journal: 60 });
  const empty = () => ({ schema: 1, revision: 0, rules: [], journal: [] });

  function validate(input, familyAllowed) {
    const { name, scope, trigger, action, days } = input;
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 80 ||
        !Object.hasOwn(triggers, trigger) || !Object.hasOwn(actions, action) ||
        !Number.isInteger(days) || days < 0 || days > 7 ||
        !(scope === 'personal' || scope === 'family' && familyAllowed)) return null;
    return { name: name.trim(), scope, trigger, action, days };
  }

  function command(state, expected, request, { familyAllowed, day, id }) {
    if (expected !== state.revision) return { error: 'stale' };
    const previous = state.rules.find(rule => rule.id === request.id);
    if (request.id && !previous) return { error: 'stale' };
    const usable = rule => rule.scope === 'personal' || familyAllowed;
    let rules = state.rules;
    let journal = state.journal;
    switch (request.type) {
      case 'save': {
        const fields = validate(request.fields, familyAllowed);
        if (!fields) return { error: 'invalid' };
        if (!previous && rules.length >= limits.rules) return { error: 'limit' };
        const rule = { ...fields, id: previous?.id || id, version: (previous?.version || 0) + 1, enabled: false };
        rules = previous ? rules.map(entry => entry === previous ? rule : entry) : [...rules, rule];
        break;
      }
      case 'enable':
      case 'disable':
        if (!previous) return { error: 'invalid' };
        if (request.type === 'enable' && (!usable(previous) || request.previewVersion !== previous.version)) return { error: 'preview' };
        rules = rules.map(rule => rule === previous ? { ...rule, enabled: request.type === 'enable' } : rule);
        break;
      case 'delete':
        if (!previous) return { error: 'invalid' };
        rules = rules.filter(rule => rule !== previous);
        break;
      case 'review': {
        if (!previous?.enabled || !usable(previous) || previous.action === 'list' ||
            request.key !== key(previous, day)) return { error: 'stale' };
        if (reviewed(state, previous, day)) return { state };
        rules = rules.map(rule => rule === previous ? { ...rule, reviewedOn: day } : rule);
        journal = [...journal, { key: request.key, date: day, outcome: 'reviewed' }].slice(-limits.journal);
        break;
      }
      default:
        return { error: 'invalid' };
    }
    return { state: { ...state, rules, journal, revision: state.revision + 1 } };
  }

  const key = (rule, day) => [rule.id, rule.version, day].join(':');

  const reviewed = (state, rule, day) => rule.reviewedOn === day ||
    state.journal.some(entry => entry.key === key(rule, day));

  function matches(rule, sources) {
    const unique = new Map();
    for (const row of sources) {
      if (row.scope !== rule.scope || row.trigger !== rule.trigger || row.offset < 0 || row.offset > rule.days) continue;
      const identity = JSON.stringify([row.id, row.date]);
      if (!unique.has(identity)) unique.set(identity, row);
    }
    return [...unique.values()].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)).slice(0, limits.results);
  }

  function queue(state, sources, day, familyAllowed) {
    return state.rules.filter(rule => rule.enabled && (rule.scope === 'personal' || familyAllowed)).flatMap(rule => {
      const run = key(rule, day);
      const rows = matches(rule, sources);
      return rows.length && (rule.action === 'list' || !reviewed(state, rule, day))
        ? [{ rule, key: run, rows }] : [];
    });
  }

  const api = { triggers, actions, templates, limits, empty, validate, command, matches, queue };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.MPAutomations = api;
})();
