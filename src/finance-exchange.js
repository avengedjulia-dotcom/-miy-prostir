/* Local statement processing and portable, safe data encoding. */
(global=>{
 'use strict';
 const MAX_BYTES=5*1024*1024,MAX_ROWS=20001,MAX_COLUMNS=100,MAX_CELL=8192;
 const delimiters=[',',';','\t'];
 function decode(bytes,encoding='utf-8'){
  if(bytes.byteLength>MAX_BYTES)throw new RangeError('size');
  if(!['utf-8','windows-1251'].includes(encoding))throw new RangeError('encoding');
  return new TextDecoder(encoding,{fatal:true}).decode(bytes).replace(/^\uFEFF/,'');
 }
 function delimiterOf(text){
  let quoted=false;
  const counts=new Map(delimiters.map(delimiter=>[delimiter,0]));
  for(let index=0;index<text.length;index++){
   const char=text[index];
   if(char==='"'){
    if(quoted&&text[index+1]==='"'){index++;continue}
    quoted=!quoted;
   }
   if(quoted)continue;
   if(char==='\r'||char==='\n')break;
   if(counts.has(char))counts.set(char,counts.get(char)+1);
  }
  return delimiters.reduce((best,next)=>counts.get(next)>counts.get(best)?next:best,';');
 }
 function parse(text,delimiter){
  text=String(text).replace(/^\uFEFF/,'');
  delimiter=delimiter||delimiterOf(text);
  if(!delimiters.includes(delimiter))throw new RangeError('delimiter');
  if(text.length>MAX_BYTES)throw new RangeError('size');
  const rows=[];
  let row=[],cell='',quoted=false,closed=false,line=1,rowLine=1,issue='';
  function pushCell(){
   if(row.length>=MAX_COLUMNS)throw new RangeError('columns');
   if(cell.length>MAX_CELL)throw new RangeError('cell');
   row.push(cell);cell='';closed=false;
  }
  function pushRow(){
   pushCell();
   if(row.some(value=>value.trim())||issue){
    if(rows.length>=MAX_ROWS)throw new RangeError('rows');
    rows.push({cells:row,line:rowLine,issue});
   }
   row=[];issue='';rowLine=line;
  }
  for(let index=0;index<text.length;index++){
   const char=text[index];
   if(quoted&&char==='"'){
    if(text[index+1]==='"'){cell+='"';index++;continue}
    quoted=false;closed=true;continue;
   }
   if(char==='\r'||char==='\n'){
    if(char==='\r'&&text[index+1]==='\n')index++;
    line++;
    if(quoted)cell+='\n';else pushRow();
    continue;
   }
   if(quoted){cell+=char;continue}
   if(char===delimiter){pushCell();continue}
   if(char==='"'&&!cell&&!closed){quoted=true;continue}
   if(closed){
    if(!/\s/.test(char))issue='quote';
    continue;
   }
   if(char==='"')issue='quote';
   cell+=char;
  }
  if(quoted)issue='quote';
  if(cell||row.length||issue||closed)pushRow();
  return {delimiter,rows};
 }
 const trimmed=value=>String(value??'').trim();
 function redact(value){
  return trimmed(value)
   .replace(/(^|[^\p{L}\p{N}])(?:CVV2?|CVC2?|PIN|пароль|токен|secret\s+key)\s*[:=]\s*[^,;\s]+/giu,'$1[приховано]')
   .replace(/\b[A-Z]{2}\d{2}(?:[ -]?[A-Z0-9]){14,30}\b/g,'[приховано]')
   .replace(/(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/g,'[приховано]');
 }
 const normalized=value=>trimmed(value).normalize('NFKC').toLocaleLowerCase('uk').replace(/[^\p{L}\p{N}]/gu,'');
 const aliases={
  date:['дата','датаоперації','датаоперации','date','datetime','bookingdate','transactiondate'],
  time:['час','время','time','transactiontime'],amount:['сума','сумма','amount','transactionamount','сумаувалютірахунку'],
  currency:['валюта','currency','кодвалюти','кодвалюты','ccy'],type:['тип','типоперації','типоперации','type','direction'],
  category:['категорія','категория','category','mcc'],payee:['контрагент','отримувач','получатель','merchant','payee','counterparty'],
  note:['опис','описание','призначення','назначение','description','memo','note'],
  external:['id','ідентифікатор','идентификатор','transactionid','reference','bankid'],balance:['залишок','остаток','balance','runningbalance'],
  fee:['комісія','комиссия','fee','commission'],account:['рахунок','счет','счёт','account','accountname'],extra:['додатково','дополнительно','extra'],
  rate:['курс','rate','exchangerate']
 };
 function suggest(headers){
  return Object.fromEntries(Object.entries(aliases).map(([key,values])=>[key,headers.findIndex(header=>values.includes(normalized(header)))]));
 }
 function civil(value,order='dmy'){
  const raw=trimmed(value);
  let m=/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s](\d{1,2}:\d{2})(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.exec(raw);
  if(!m){
   const local=/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})(?:\s+(\d{1,2}:\d{2})(?::\d{2})?)?$/.exec(raw);
   if(local)m=[local[0],local[3],order==='mdy'?local[1]:local[2],order==='mdy'?local[2]:local[1],local[4]];
  }
  if(!m)return null;
  const date=[m[1],m[2].padStart(2,'0'),m[3].padStart(2,'0')].join('-');
  const dateObj=new Date(date+'T00:00:00Z');
  const time=clock(m[4]);
  if(!Number.isFinite(+dateObj)||dateObj.toISOString().slice(0,10)!==date||m[4]&&time===null)return null;
  return {date,time:time||''};
 }
 function clock(value){
  const text=trimmed(value);
  if(!text)return '';
  const m=/^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(text);
  return m&&Number(m[1])<24&&Number(m[2])<60?m[1].padStart(2,'0')+':'+m[2]:null;
 }
 function currency(value){
  const key=trimmed(value).normalize('NFKC').toUpperCase().replace(/[.\s]/g,'');
  return ({'₴':'UAH','ГРН':'UAH','ГРИВНЯ':'UAH','980':'UAH','$':'USD','US$':'USD','840':'USD','€':'EUR','978':'EUR',
   '£':'GBP','826':'GBP','ZŁ':'PLN','985':'PLN','¥':'JPY','392':'JPY','414':'KWD'})[key]||
   (['UAH','USD','EUR','GBP','PLN','JPY','KWD'].includes(key)?key:'');
 }
 function monetary(value,cur,format='auto'){
  let text=trimmed(value).replace(/[\u2212\u2013]/g,'-');
  if(/^\(.*\)$/.test(text))text='-'+text.slice(1,-1);
  text=text.replace(/[ \u00a0\u202f]/g,'');
  let decimal=format==='dot'?'.':format==='comma'?',':'';
  if(!decimal){
   if(text.includes(',')&&text.includes('.'))decimal=text.lastIndexOf(',')>text.lastIndexOf('.')?',':'.';
   else decimal=text.includes(',')?',':'.';
  }
  const group=decimal==='.'?',':'.',parts=text.split(decimal);
  if(parts.length>2||parts[1]?.includes(group))return NaN;
  const head=parts[0];
  if(head.includes(group)){
   const escaped=group==='.'?'\\.':',';
   if(!new RegExp('^[+-]?\\d{1,3}(?:'+escaped+'\\d{3})+$').test(head))return NaN;
   parts[0]=head.split(group).join('');
  }
  return global.MPFinanceLedger.parse(parts.join('.'),cur);
 }
 function rowType(text,amount){
  const key=normalized(text);
  if(!key)return amount<0?'expense':'income';
  if(['income','credit','deposit','поповнення','дохід','доход','надходження','поступление'].includes(key))return 'income';
  if(['expense','debit','purchase','витрата','расход','списання','списание','оплата'].includes(key))return 'expense';
  if(['fee','commission','комісія','комиссия'].includes(key))return 'fee';
  if(['transfer','переказ','перевод'].includes(key))return 'transfer';
  return '';
 }
 global.MPExchange={decode,parse,suggest,civil,clock,currency,monetary,rowType,normalized,redact,MAX_BYTES};
})(typeof window==='undefined'?globalThis:window);

;((global)=>{
 const exchange=global.MPExchange;
 const identity=(row,source)=>JSON.stringify(row.external?
  ['bank-id',source,row.accountId,row.external]:['statement-row',source,row.accountId,row.raw,row.ordinal||0]);
 const fingerprint=row=>JSON.stringify([row.accountId||row.accId,row.date,row.cur,row.amount,
  exchange.normalized(row.payee),exchange.normalized(row.note)]);
 function index(transactions){
  const keys=new Map(),matches=new Map();
  for(const row of transactions){
   for(const entry of row.importEntries||[])keys.set(entry.key,{...entry,tx:row});
   const key=fingerprint(row);
   if(!matches.has(key))matches.set(key,[]);
   matches.get(key).push(row);
  }
  return {keys,matches};
 }
 function classify(row,known){
  if(row.invalid)return 'error';
  const repeated=known.keys.get(row.key);
  if(repeated)return repeated.signature===row.signature?'exact':'conflict';
  const probable=known.matches.get(fingerprint(row))?.some(tx=>tx.type===row.type||row.type==='transfer');
  if(probable&&!row.decision)return 'probable';
  return row.type==='transfer'&&!row.pair?'transfer':'new';
 }
 function amountParts(row,included,positive=row.type==='income'){
  const separate=row.type==='fee'?0:row.fee||0;
  const original=row.amount;
  const principal=included?(positive?original+separate:original-separate):original;
  return {principal,fee:separate,net:positive?principal-separate:principal+separate};
 }
 function pair(out,incoming,feeIncluded){
  if(out.accountId===incoming.accountId||out.signed>=0||incoming.signed<=0||
   Math.abs(Date.parse(out.date)-Date.parse(incoming.date))>7*86400000)return null;
  const debit=amountParts({...out,type:'transfer'},feeIncluded,false), credit=amountParts({...incoming,type:'transfer'},feeIncluded,true);
  if(debit.principal<=0||credit.net<=0||credit.fee||out.cur===incoming.cur&&debit.principal!==credit.net)return null;
  return {amount:debit.principal,fee:debit.fee,amountTo:credit.net,cur:out.cur,toCur:incoming.cur};
 }
 Object.assign(exchange,{identity,fingerprint,index,classify,amountParts,pair});
})(typeof window==='undefined'?globalThis:window);

;((global)=>{
 const csvNumber=value=>({decimal:String(value)});
 function safeCell(cell){
  if(cell&&typeof cell==='object'&&/^-?\d+(?:\.\d+)?$/.test(cell.decimal))return cell.decimal;
  const value=String(cell??'');
  return /^[\s\p{Cf}\p{Cc}]*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]|^[\t\r\n]/u.test(value)?"'"+value:value;
 }
 function csv(rows,separator=';'){
  return '\uFEFF'+rows.map(row=>row.map(cell=>'"'+safeCell(cell).replaceAll('"','""')+'"').join(separator)).join('\r\n')+'\r\n';
 }
 Object.assign(global.MPExchange,{csv,csvNumber,safeCell});
})(typeof window==='undefined'?globalThis:window);
