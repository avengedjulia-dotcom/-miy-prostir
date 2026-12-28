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

test('exact ledger IDs and currency precision for posted operations by account scope',()=>{
 const {readFileSync}=require('node:fs');
 const {runInNewContext}=require('node:vm');
 const browser={window:{}};
 runInNewContext(readFileSync(require.resolve('../src/finance-ledger.js'),'utf8'),browser);
 const ledger=browser.window.MPFinanceLedger;
 const records=[
  {id:'credit',type:'income',amount:1000},
  {id:'purchase',type:'expense',amount:300},
  {id:'refund',type:'refund',amount:20},
  {id:'fee',type:'fee',amount:2},
  {id:'shared-transfer',type:'transfer',accTo:'shared-eur',amount:400,fee:3},
  {id:'to-private',type:'transfer',accTo:'private',amount:60,fee:7},
  {id:'without-fee',type:'transfer',accTo:'shared-eur',amount:90},
  {id:'plan',type:'expense',amount:1000,status:'planned'},
  {id:'cancel',type:'expense',amount:2000,status:'cancelled'},
  {id:'debt',type:'debtOut',amount:800},
  {id:'foreign',type:'income',accId:'foreign',amount:900},
  {id:'out-of-period',type:'income',amount:900,date:'2028-03-01'},
  {id:'personal-purchase',type:'expense',accId:'private',amount:65},
  {id:'eur',type:'income',cur:'EUR',accId:'shared-eur',amount:45},
  {id:'kwd',type:'income',cur:'KWD',accId:'shared-kwd',amount:1234},
  {id:'kwd-fee',type:'fee',cur:'KWD',accId:'shared-kwd',amount:5}
 ].map(row=>({accId:'shared',cur:'UAH',date:'2028-02-29',status:'posted',...row}));
 const knownCurrency=cur=>['UAH','EUR','KWD'].includes(cur);
 const february=period('month','2028-02-29');
 const aggregate=(inputs,allow)=>summarize([],inputs.map(row=>ledgerLine(row,ledger.posted,allow,knownCurrency))
  .filter(Boolean),february).finance;
 const family=aggregate(records,id=>id.startsWith('shared'));
 assert.deepEqual(family,[
  {currency:'EUR',income:45n,expense:0n,net:45n,ids:['eur']},
  {currency:'KWD',income:1234n,expense:5n,net:1229n,ids:['kwd','kwd-fee']},
  {currency:'UAH',income:1000n,expense:285n,net:715n,ids:['credit','fee','purchase','refund','shared-transfer']}
 ]);
 const personal=aggregate(records.filter(row=>['to-private','personal-purchase','foreign'].includes(row.id)),
  id=>id==='shared'||id==='private');
 assert.deepEqual(personal,[{currency:'UAH',income:0n,expense:72n,net:-72n,ids:['personal-purchase','to-private']}]);
 assert.equal(ledger.input(String(family[1].net),'KWD'),'1.229');
});
