const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs');
const vm=require('node:vm');
const context={window:{},TextDecoder,Uint8Array};
for(const name of ['ledger','exchange'])vm.runInNewContext(fs.readFileSync(require.resolve('../src/finance-'+name+'.js'),'utf8'),context);
const csv=context.window.MPExchange;
test('UTF-8 BOM and Windows-1251 are decoded locally and malformed UTF-8 fails',()=>{
 const input=new TextEncoder().encode('\uFEFFДата;Сума\r\n01.12.2026;250,50');
 assert.equal(csv.decode(input).split('\r')[0],'Дата;Сума');
 assert.equal(csv.decode(Uint8Array.from([0xc4,0xe0,0xf2,0xe0]),'windows-1251'),'Дата');
 assert.throws(()=>csv.decode(Uint8Array.from([0xc4])));
});
test('quoted delimiters, multiline notes, escaped quotes, tabs and formula cells',()=>{
 const result=csv.parse('Date;Amount;Note\r\n2026-12-04;-250,50;"Назва; ""назва""\nДалі"');
 assert.equal(result.delimiter,';');
 assert.equal(result.rows[1].cells[2],'Назва; "назва"\nДалі');
 assert.equal(csv.parse('A\tB\n1\t2').delimiter,'\t');
 assert.equal(csv.parse('A,B\n1,"oops').rows[1].issue,'quote');
 for(const value of ['=1+2','+SUM(1)','-HYPERLINK()','@SUM(A1)','  =A1','\tX','＝A1'])
  assert.equal(csv.safeCell(value),"'"+value);
 assert.equal(csv.safeCell(csv.csvNumber('-123.50')),'-123.50');
 assert.equal(csv.redact('Тест PIN:1234 пароль:mock'), 'Тест [приховано] [приховано]');
});
test('dates, locale-specific amounts, currency aliases and precision are exact',()=>{
 assert.equal(csv.civil('29.02.2028 09:15').date,'2028-02-29');
 assert.equal(csv.civil('29.02.2027'),null);
 assert.equal(csv.civil('12/31/2026','mdy').date,'2026-12-31');
 assert.equal(csv.monetary('(1 234,56)','UAH'),-123456);
 assert.equal(csv.monetary('1,234.56','USD'),123456);
 assert.equal(csv.monetary('1,005','KWD'),1005);
 assert.ok(Number.isNaN(csv.monetary('99.5','JPY')));
 assert.equal(csv.currency('грн.'),'UAH');assert.equal(csv.currency('840'),'USD');
 assert.equal(csv.suggest(['Дата операції','Сума','Описание','Transaction ID']).external,3);
});
test('A and B: classify 100 rows, and stable keys exclude already imported operations',()=>{
 const rows=Array.from({length:100},(_,i)=>({key:'row'+i,signature:'signature'+i,accountId:'a',date:'2026-12-04',
  cur:'UAH',amount:100+i,payee:'merchant'+i,note:'',type:'expense',invalid:i>=98}));
 const saved=rows.slice(90,95).map(row=>({...row,accId:'a',importEntries:[{key:row.key,signature:row.signature}]}));
 const probable=rows.slice(95,98).map(row=>({...row,accId:'a'}));
 const index=csv.index([...saved,...probable]);
 const states=rows.map(row=>csv.classify(row,index));
 assert.equal(states.filter(s=>s==='new').length,90);
 assert.equal(states.filter(s=>s==='exact').length,5);
 assert.equal(states.filter(s=>s==='probable').length,3);
 assert.equal(states.filter(s=>s==='error').length,2);
 assert.equal(csv.classify({...rows[90],signature:'changed'},index),'conflict');
 assert.equal(csv.classify({...rows[95],decision:true},index),'new');
 assert.equal(csv.classify({...rows[95],payee:'unrelated'},index),'new');
 const unique=rows.slice(0,90).map(row=>({...row,accId:'a',importEntries:[{key:row.key,signature:row.signature}]}));
 const after=csv.index([...unique,...saved,...probable]);
 assert.equal(rows.filter(row=>csv.classify(row,after)==='new').length,0);
 assert.equal(csv.identity({...rows[0],external:'bank1'},'statement'),csv.identity({...rows[0],external:'bank1',raw:'moved'},'statement'));
});
test('E: one internal transfer preserves both amounts and fee separately',()=>{
 const source={accountId:'usd',date:'2026-12-04',cur:'USD',signed:-10100,amount:10100,fee:100};
 const target={accountId:'uah',date:'2026-12-04',cur:'UAH',signed:420000,amount:420000,fee:0};
 const pair=csv.pair(source,target,true);
 assert.equal(pair.amount,10000);assert.equal(pair.amountTo,420000);assert.equal(pair.fee,100);
 assert.equal(csv.pair(source,{...target,accountId:'usd'},true),null);
});
