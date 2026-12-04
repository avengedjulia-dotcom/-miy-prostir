const {test}=require('node:test');
const assert=require('node:assert/strict');
require('../src/finance-recurring.js');
const rec=global.MPRecurring;
const defaults={id:'series',cur:'UAH',start:'2028-01-31',status:'active',exceptions:{},holds:[]};
const rule={start:defaults.start,since:defaults.start,unit:'month',every:1,day:31,amount:25000};
const series={...defaults,rules:[rule]};
const keys=(row,from,to)=>rec.occurrences(row,from,to).map(item=>item.key);
test('monthly recurrence clamps in leap February and restores March 31, independent of TZ',()=>{
 const expected=['2028-01-31','2028-02-29','2028-03-31','2028-04-30'];
 for(const tz of ['Europe/Kyiv','Pacific/Honolulu','Australia/Sydney']){
  const prior=process.env.TZ;
  process.env.TZ=tz;
  try{assert.deepEqual(keys(series,'2028-01-01','2028-04-30'),expected)}finally{if(prior)process.env.TZ=prior;else delete process.env.TZ}
 }
 assert.deepEqual(keys(series,'2028-01-01','2028-04-30'),expected);
});
test('single occurrence moves and skips without losing its ID',()=>{
 const changed={...series,exceptions:{'2028-02-29':{date:'2028-03-02',amount:30000},'2028-03-31':{skipped:true}}};
 const occurrences=rec.occurrences(changed,'2028-03-01','2028-03-31');
 assert.equal(occurrences[0].id,'series@2028-02-29');
 assert.equal(occurrences[0].amount,30000);
 assert.equal(rec.payment(occurrences[1],[],'2028-04-01').status,'skipped');
});
test('on-time, overdue, partial, actual full amount, and reversal use receipts only',()=>{
 const occ=rec.occurrence({...series,rules:[{...rule,amount:100000}]},'2028-02-29');
 assert.equal(rec.payment(occ,[],'2028-02-28').status,'planned');
 assert.equal(rec.payment(occ,[],'2028-03-01').status,'late');
 assert.equal(rec.payment(occ,[],'2028-02-29').status,'waiting');
 const partial=rec.payment(occ,[{amount:40000}],'2028-02-29');
 assert.equal(partial.remaining,60000);
 assert.equal(partial.status,'part');
 assert.equal(rec.payment(occ,[{amount:40000,seriesComplete:true}],'2028-03-01').status,'paid');
 assert.equal(rec.payment(occ,[{amount:40000,status:'cancelled'}],'2028-03-01').remaining,100000);
});
test('new prices use effective dates and frozen paid dates survive a series edit',()=>{
 const updated={...series,rules:[{...rule,amount:20000},{...rule,since:'2028-03-01',start:'2028-03-01',amount:25000}]};
 assert.equal(rec.occurrence(updated,'2028-02-29').amount,20000);
 assert.equal(rec.occurrence(updated,'2028-03-31').amount,25000);
 const rewritten={...updated,rules:[{...rule,amount:99000,day:4}],fixed:{'2028-02-29':{date:'2028-02-29',amount:20000}}};
 assert.equal(rec.occurrence(rewritten,'2028-02-29').amount,20000);
});
test('annual amount has a monthly equivalent and still schedules once per year',()=>{
 const annual={...series,rules:[{...rule,every:12,amount:120000}]};
 const fraction=rec.monthly(annual.rules[0]);
 assert.equal(fraction.n/fraction.d,10000n);
 assert.deepEqual(keys(annual,'2028-01-01','2028-12-31'),['2028-01-31']);
});
test('daily, fortnightly, selected weekdays, custom and paused recurrences',()=>{
 const row=(unit,every,weekdays=[])=>({...series,rules:[{...rule,unit,every,weekdays}]});
 assert.equal(keys(row('day',1),'2028-02-01','2028-02-03').length,3);
 assert.deepEqual(keys(row('week',2),'2028-02-01','2028-02-29'),['2028-02-14','2028-02-28']);
 assert.deepEqual(keys(row('weekdays',1,[3]),'2028-02-01','2028-02-11'),['2028-02-02','2028-02-09']);
 assert.deepEqual(keys(row('month',2),'2028-01-01','2028-04-01'),['2028-01-31','2028-03-31']);
 assert.equal(rec.occurrence({...series,holds:[{from:'2028-02-18',to:'2028-03-01'}]},'2028-02-29').paused,true);
 assert.equal(rec.occurrence({...series,status:'cancelled',stopped:'2028-02-01'},'2028-02-29').cancelled,true);
});

test('free trials suppress bookings before the trial end',()=>{
 const trial={...series,kind:'sub',trialEnd:'2028-03-01'};
 assert.equal(rec.occurrence(trial,'2028-02-29'),null);
 assert.equal(rec.occurrence(trial,'2028-03-31').amount,25000);
});
