const {test}=require('node:test');
const assert=require('node:assert/strict');
const care=require('../src/selfcare');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const browser={window:{}};
runInNewContext(readFileSync(require.resolve('../src/productivity.js'),'utf8'),browser);
const valid=browser.window.MPProductivity.dateValid;

test('self-care dates are optional and status is relative to the supplied local date',()=>{
 assert.equal(care.validDates('','',valid),true);
 assert.equal(care.validDates('2027-04-12','2027-04-10',valid),false);
 assert.equal(care.validDates('incomplete','',valid),false);
 assert.equal(care.validDates('2027-02-29','',valid),false);
 assert.equal(care.validDates('2028-02-29','',valid),true);
 assert.deepEqual(['','2027-04-09','2027-04-10','2027-04-11'].map(date=>care.expiry(date,'2027-04-10')),
  ['Невідомо','Дата минула','Сьогодні','Майбутня дата']);
});

test('general and per-day order are independent and period-separated',()=>{
 const routine=(id,order,period='morning',days=[0,2])=>({id,care:{kind:'routine',period,days,order}});
 const rows=[routine('a',1),routine('b',2),routine('c',3,'evening'),routine('d',4,'morning',[2])];
 const monday=care.ordered(rows,'morning',0);
 assert.deepEqual(monday.map(row=>row.id),['a','b']);
 assert.equal(care.move(monday,'a',-1,0),null);
 rows[0].care.dayOrder={0:care.move(monday,'a',1,0)};
 assert.deepEqual(care.ordered(rows,'morning',0).map(row=>row.id),['b','a']);
 assert.deepEqual(care.ordered(rows,'morning',2).map(row=>row.id),['a','b','d']);
 assert.deepEqual(care.ordered(rows,'evening',2).map(row=>row.id),['c']);
});
