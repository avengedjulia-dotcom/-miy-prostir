const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs');
const vm=require('node:vm');
const context={window:{}};
for(const file of ['finance-ledger','finance-integrity']){
 vm.runInNewContext(fs.readFileSync(require.resolve('../src/'+file+'.js'),'utf8'),context);
}
const {audit,validBackupState}=context.window.MPFinanceIntegrity;

const account={id:'cash',cur:'UAH',init:10000};
const expense={id:'expense',accId:'cash',cur:'UAH',amount:1250,type:'expense'};

test('audits a damaged state without changing any records',()=>{
 const state={finAccounts:[account,account],finTx:[{...expense,splits:[null],accId:'missing'}]};
 const before=structuredClone(state);
 assert.deepEqual(Array.from(audit(state),x=>x.code),['duplicate','account','split']);
 assert.deepEqual(state,before);
 assert.equal(audit({finAccounts:[account],finTx:[expense]}).length,0);
});

test('backup preflight accepts missing historical sections and rejects malformed IDs',()=>{
 const template={finAccounts:[],finTx:[],finReserves:[],finDebts:[],finShared:[]};
 for(const historic of [{},{finAccounts:[account]},{finAccounts:[account],finTx:[expense]}]){
  const before=structuredClone(historic);
  assert.equal(validBackupState(historic,template),true);
  assert.deepEqual(historic,before);
 }
 for(const invalid of [null,[],{finTx:{}},{finTx:[null]},{finTx:[expense,expense]},{finTx:[{amount:10}]}]){
  assert.equal(validBackupState(invalid,template),false);
 }
});
