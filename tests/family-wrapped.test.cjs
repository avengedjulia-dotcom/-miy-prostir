const {test}=require('node:test');
const assert=require('node:assert/strict');
const {period,days,valid,ledgerLine,summarize}=require('../src/family-wrapped');

test('Monday–Sunday periods cross years and count leap February using civil days',()=>{
 assert.deepEqual(period('week','2028-01-01'),{from:'2027-12-27',to:'2028-01-02'});
 assert.deepEqual(period('week','2028-01-01',true),{from:'2027-12-20',to:'2027-12-26'});
 assert.deepEqual(period('month','2028-03-31',true),{from:'2028-02-01',to:'2028-02-29'});
 assert.equal(days(period('month','2028-02-29')).length,29);
 assert.deepEqual(period('year','2029-01-01',true),{from:'2028-01-01',to:'2028-12-31'});
 assert.equal(days(period('year','2028-12-31')).length,366);
 assert.ok(!valid('2027-02-29'));
 assert.equal(period('day','2028-01-01'),null);
});

test('finance totals are integer per currency, exclude plans and private accounts, and count only transfer fees',()=>{
 const source=[
  {id:'income',type:'income',amount:800,cur:'UAH'},
  {id:'expense',type:'expense',amount:300,cur:'UAH'},
  {id:'refund',type:'refund',amount:30,cur:'UAH'},
  {id:'transfer',type:'transfer',amount:700,fee:7,accTo:'y',cur:'UAH'},
  {id:'deposit',type:'debtIn',amount:500,cur:'UAH'},
  {id:'plan',type:'income',amount:100,cur:'UAH',status:'planned'},
  {id:'private',type:'expense',amount:900,accId:'private-account',cur:'UAH'},
  {id:'other',type:'income',amount:101,cur:'EUR'}
 ];
 const rows=source.map(row=>ledgerLine({accId:'x',date:'2028-02-29',...row},
  item=>!['planned','cancelled'].includes(item.status),id=>['x','y'].includes(id),cur=>['UAH','EUR'].includes(cur))).filter(Boolean);
 const output=summarize([],rows,period('month','2028-02-29'));
 assert.deepEqual(output.finance,[
  {currency:'EUR',income:101n,expense:0n,net:101n,ids:['other']},
  {currency:'UAH',income:800n,expense:277n,net:523n,ids:['expense','income','refund','transfer']}
 ]);
});

test('separates unknown dates from selected period, de-duplicates ids and never mixes section totals',()=>{
 const sources=[
  {section:'tasks',id:'same',date:'2028-02-29'},
  {section:'tasks',id:'same',date:'2028-02-29'},
  {section:'tasks',id:'unknown',date:''},
  {section:'books',id:'book',date:'2028-02-29'},
  {section:'trips',id:'same',date:'2028-02-29'},
  {section:'memories',id:'same',date:'2028-02-29'},
  {section:'events',id:'outside',date:'2028-03-01'}
 ];
 const report=summarize(sources,[],period('month','2028-02-15'));
 assert.equal(report.sections.tasks.rows.length,1);
 assert.equal(report.sections.tasks.unknown,1);
 assert.equal(report.sections.books.rows.length,1);
 assert.equal(report.sections.trips.rows.length,1);
 assert.equal(report.sections.memories.rows.length,1);
 assert.equal(report.sections.events.rows.length,0);
 assert.deepEqual(report.finance,[]);
});
