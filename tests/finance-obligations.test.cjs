const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs');
const vm=require('node:vm');
const context={window:{}};
for(const file of ['ledger','planning','reserves','obligations']){
 vm.runInNewContext(fs.readFileSync(require.resolve('../src/finance-'+file+'.js'),'utf8'),context);
}
const {MPFinanceLedger:ledger,MPFinancePlanning:planning,MPFinanceReserves:reserves,MPObligations:debt}=context.window;
const date='2026-12-03';
const record=(type,principal,interest=0,fee=0,extra={})=>({id:type+principal,debtId:'a',
 type,principal,interest,fee,amount:principal+interest+fee,date,cur:'UAH',accId:'cash',debtRole:'repay',...extra});
const account={id:'cash',init:500000,cur:'UAH'};
const actual=(rows)=>planning.budgetUsage({from:date,to:date,cur:'UAH'},rows,()=>null,()=>true,date).actual;

test('A: borrowed principal increases cash and debt without changing equity or ordinary income',()=>{
 const rows=[record('debtIn',300000,0,0,{debtRole:'originate'})],d={id:'a',opening:0};
 const cash=ledger.balance(account,rows,[]);
 assert.equal(cash,800000);
 assert.equal(debt.principal(d,rows,date).remaining,300000);
 assert.equal(cash-debt.principal(d,rows,date).remaining,500000);
 assert.equal(actual(rows),0);
});
test('B and H: partial repayment books interest and fees separately, cancellation reverses cash and debt',()=>{
 const payment=record('debtOut',200000,20000),d={id:'a',opening:1000000};
 assert.equal(ledger.balance({...account,init:1000000},[payment],[]),780000);
 assert.equal(debt.principal(d,[payment],date).remaining,800000);
 assert.equal(actual([payment]),20000);
 const extra=record('debtOut',0,0,2500);
 assert.equal(actual([payment,extra]),22500);
 const cancelled={...payment,status:'cancelled'};
 assert.equal(ledger.balance(account,[cancelled],[]),account.init);
 assert.equal(debt.principal(d,[cancelled],date).remaining,1000000);
 assert.equal(actual([cancelled]),0);
});
test('exact annuity, differentiated installments, variable rate and calendar anchoring',()=>{
 const params={amount:1000000,count:5,first:'2028-01-31',method:'annuity',rate:'12',fee:500};
 const annuity=debt.schedule(params);
 assert.equal(annuity[0].principal+annuity[0].interest,206040);
 assert.equal(annuity[0].interest,10000);
 assert.equal(annuity.at(-1).remaining,0);
 assert.equal(annuity[1].date,'2028-02-29');
 assert.equal(annuity[2].date,'2028-03-31');
 const equal=debt.schedule({...params,method:'equal'});
 assert.equal(equal[0].principal,200000);
 assert.equal(equal[1].interest,8000);
 const revised=debt.schedule({...params,method:'equal',rates:[{date:'2028-02-01',rate:'24'}]});
 assert.equal(revised[1].interest,16000);
 const shorter=debt.schedule({...params,amount:400000,fixedPayment:206040});
 assert.ok(shorter.length<annuity.length);
 const lower=debt.schedule({...params,amount:400000});
 assert.ok(lower[0].principal+lower[0].interest<206040);
});
test('C: installment deposit is separate from financed principal and scheduled dates do not settle balances',()=>{
 const d={id:'a',opening:1000000,kind:'installment',deposit:200000,cost:1200000};
 const terms=debt.schedule({amount:d.opening,count:5,first:date});
 assert.equal(terms[0].principal,200000);
 const rows=[record('debtOut',200000,0,0,{id:'deposit',debtRole:'deposit'}),
  ...terms.slice(0,2).map(term=>record('debtOut',term.principal,0,0,{id:term.id,termId:term.id,date:term.date}))];
 assert.equal(debt.principal(d,rows,'2027-01-03').remaining,600000);
 assert.equal(actual(rows),200000);
 assert.equal(debt.status(terms[0],[],date),'waiting');
 assert.equal(debt.status(terms[0],[{...rows[1],principal:100000}],date),'part');
 assert.equal(debt.status(terms[0],rows,date),'paid');
});
test('D and E: allocations sum exactly and compensation is neutral to consumer spending',()=>{
 const equal=debt.distribute(90000,[{id:'c'},{id:'b'},{id:'a'}],'equal');
 assert.deepEqual(Array.from(equal,row=>row.amount),[30000,30000,30000]);
 const row={payer:'a',cur:'UAH',shares:equal,settlements:[{person:'b',amount:10000}]};
 assert.deepEqual(Array.from(debt.balances([row]),row=>row.amount),[20000,30000]);
 const indivisible=debt.distribute(100,[{id:'c'},{id:'a'},{id:'b'}],'equal');
 assert.deepEqual(Array.from(indivisible,row=>row.amount),[33,33,34]);
 assert.equal(debt.distribute(100,[{id:'a',weight:'10'},{id:'b',weight:'20'}],'percent'),null);
 assert.equal(debt.distribute(100,[{id:'a',amount:80},{id:'b',amount:10}],'fixed'),null);
 const original=record('expense',90000),settlement=record('settlementOut',10000);
 assert.equal(actual([original,settlement]),90000);
 assert.equal(ledger.balance(account,[original,settlement],[]),400000);
});
test('F and H: a reserve-backed debt payment consumes one reserve and restores it on cancellation',()=>{
 const book={accId:'cash',cur:'UAH',buckets:{credit:{id:'credit'}},events:[{id:'fund',date,legs:[{id:'credit',delta:300000}]}]};
 const payment=record('debtOut',200000,0,0,{reserveParts:[{id:'credit',amount:200000}]});
 const posted=[payment],cancelled=[{...payment,status:'cancelled'}];
 assert.equal(reserves.usage(book,posted,date).reserved,100000n);
 assert.equal(ledger.balance({...account,init:1000000},posted,[]),800000);
 assert.equal(reserves.coverage(800000,100000n).free,700000n);
 assert.equal(reserves.usage(book,cancelled,date).reserved,300000n);
});
test('credit account principal is a separate ledger leg; currency reporting requires a rate',()=>{
 const row=record('debtOut',200000,20000,0,{accTo:'card'});
 assert.equal(ledger.balance({id:'card',init:-1000000},[row],[]),-800000);
 assert.equal(ledger.balance(account,[row],[]),280000);
 assert.equal(planning.budgetUsage({from:date,to:date,cur:'JPY'},[row],()=>null,()=>true,date).actual,null);
 assert.equal(planning.budgetUsage({from:date,to:date,cur:'JPY'},[row],()=>'4',()=>true,date).actual,800);
});
