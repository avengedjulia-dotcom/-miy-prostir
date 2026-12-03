const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const context={window:{}};
vm.runInNewContext(fs.readFileSync(require.resolve('../src/finance-ledger.js'),'utf8'),context);
const ledger=context.window.MPFinanceLedger;
const rows=(...operations)=>operations.map(operation=>({date:'2026-01-01',...operation}));

test('shared account agrees for a payer and a second reader of the redacted movement',()=>{
 const account={id:'common',shared:true,init:100000};
 const own=rows({type:'transfer',accId:'personal',accTo:'common',amount:30000,amountTo:25000,fee:100});
 const projection=[{account_id:'common',date:'2026-01-01',delta:'25000'}];
 assert.equal(ledger.balance(account,own,[],'2026-01-01'),125000);
 assert.equal(ledger.balance(account,[],projection,'2026-01-01'),125000);
 assert.equal(ledger.balance(account,[],projection,'2025-12-31'),100000);
 assert.equal(ledger.balance({id:'personal',init:40000},own,projection,'2026-01-01'),9900);
});
test('income, expense, refund, initial balance and unapplied plans use separate effects',()=>{
 const account={id:'cash',init:5000};
 const operations=rows({type:'income',accId:'cash',amount:2000},{type:'expense',accId:'cash',amount:700},
  {type:'refund',accId:'cash',amount:100},{type:'expense',accId:'cash',amount:500,status:'planned'},
  {type:'transfer',accId:'cash',accTo:'another',amount:100,status:'cancelled'});
 assert.equal(ledger.balance(account,operations,[]),6400);
});

test('A, B and C: actual account arithmetic and exact reported transfer rate',()=>{
 const operations=rows({type:'income',accId:'a',amount:50000},{type:'expense',accId:'a',amount:12550});
 assert.equal(ledger.balance({id:'a',init:100000},operations,[]),137450);
 const transfer=rows({type:'transfer',accId:'a',accTo:'b',amount:30000,amountTo:30000});
 assert.equal(ledger.balance({id:'a',init:200000},transfer,[]),170000);
 assert.equal(ledger.balance({id:'b',init:50000},transfer,[]),80000);
 const fx=rows({type:'transfer',accId:'usd',accTo:'uah',amount:10000,amountTo:420000,fee:100});
 assert.equal(ledger.balance({id:'usd',init:0},fx,[]),-10100);
 assert.equal(ledger.balance({id:'uah',init:0},fx,[]),420000);
 const ratio=ledger.transferRatio(10000,420000,'USD','UAH');
 assert.equal(BigInt(ratio.numerator)/BigInt(ratio.denominator),42n);
});
test('D and E: refund and exact split validation',()=>{
 const operations=rows({type:'expense',accId:'a',amount:50000},{type:'refund',accId:'a',amount:15000});
 assert.equal(ledger.balance({id:'a',init:100000},operations,[]),65000);
 const split=[{catId:'food',amount:65000},{catId:'house',amount:35000}];
 assert.equal(ledger.validSplit(100000,split),true);
 assert.equal(ledger.validSplit(99999,split),false);
});
test('zero and three-decimal currencies, historical snapshots and final rounding',()=>{
 assert.equal(ledger.parse('100','JPY'),100);
 assert.ok(Number.isNaN(ledger.parse('100.10','JPY')));
 assert.equal(ledger.parse('1,005','KWD'),1005);
 assert.equal(ledger.parse('125,50','UAH'),12550);
 assert.equal(ledger.convert(10005,'USD','UAH','42.123456789'),421445);
 assert.equal(ledger.convert(100,'USD','UAH',null),null);
 assert.equal(ledger.round(ledger.sumConversion(ledger.sumConversion(null,1,'USD','UAH','0.5'),1,'USD','UAH','0.5')),1);
 assert.equal(ledger.convert(-1,'USD','UAH','0.5'),-1);
 const cross=ledger.crossRate('JPY','KWD','UAH',{JPY:'0.3',KWD:'120'});
 assert.equal(ledger.convert(100,'JPY','KWD',cross),250);
});
test('opening date and reconciliation preserve earlier balance',()=>{
 const account={id:'a',init:100000,openedOn:'2026-01-01'};
 const ops=[{type:'adjust',accId:'a',amount:2500,date:'2026-01-03'}];
 assert.equal(ledger.balance(account,ops,[],'2025-12-30'),0);
 assert.equal(ledger.balance(account,ops,[],'2026-01-02'),100000);
 assert.equal(ledger.balance(account,ops,[],'2026-01-03'),102500);
});
