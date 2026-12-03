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
