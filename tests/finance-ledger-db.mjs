import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

const moduleContext={window:{}};
runInNewContext(await readFile(new URL('../src/finance-ledger.js',import.meta.url),'utf8'),moduleContext);
const client=moduleContext.window.MPFinanceLedger;
const total=snapshot=>client.balance(snapshot.rows.find(row=>row.id==='finAccounts:common').data,
 snapshot.rows.filter(row=>row.kind==='finTx'&&!row.deleted).map(row=>row.data),snapshot.movements);
const db=new PGlite({extensions:{pgcrypto}});
try {
 await db.exec(`
  create schema auth;
  create role anon;
  create role authenticated;
  create table auth.users(id uuid primary key);
  create function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
  grant usage on schema auth to public;
  create publication supabase_realtime;
  alter default privileges in schema public grant all on tables to authenticated, anon;
 `);
 async function load(path){await db.exec(await readFile(new URL('../'+path,import.meta.url),'utf8'))}
 await load('schema.sql');
 await load('supabase-test-sync.sql');
 const users=['00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000003'];
 for(const user of users)await db.query('insert into auth.users values ($1)',[user]);
 async function as(index){
  await db.exec('reset role; set role authenticated');
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[users[index]]);
 }
 await as(0);
 const {id:house}= (await db.query("select public.create_household('Isolated ledger','A') id")).rows[0];
 const {code}= (await db.query('select public.create_invite($1) code',[house])).rows[0];
 await as(1);
 await db.query("select public.join_household($1,'B')",[code]);
 const write=(...changes)=>db.query('select * from public.mp_sync_items($1,$2)',[house,JSON.stringify(changes)]);
 const read=async()=> (await db.query('select public.mp_finance_snapshot($1) data',[house])).rows[0].data;
 const item=(kind,id,data,options={})=>({id:kind+':'+id,kind,data:{...data,id},private:false,deleted:false,expected:null,...options});
 const common=item('finAccounts','common',{shared:true,init:100000,cur:'UAH'});
 const personal=item('finAccounts','private-card',{shared:false,init:40000,cur:'USD',name:'never exposed'},{private:true});
 const transfer=item('finTx','secret-operation',{type:'transfer',accId:'private-card',accTo:'common',amount:30000,amountTo:25000,fee:100,date:'2026-01-01',note:'never exposed'},{private:true});
 await as(0);
 await write(common,personal,transfer); // Existing, valid pre-migration fixture.
 await db.exec('reset role');
 await load('supabase-stage3-ledger.sql');
 await load('supabase-stage3-ledger.sql');
 await load('supabase-stage32-operations.sql');
 await load('supabase-stage32-operations.sql');
 await as(0);
 assert.equal((await read()).rows.find(row=>row.id===transfer.id).data.amountTo,25000);
 assert.deepEqual((await read()).movements,[]);
 assert.equal(total(await read()),125000);
 await as(1);
 const redacted=await read();
 assert.equal(total(redacted),125000);
 assert.deepEqual(redacted.movements,[{account_id:'common',date:'2026-01-01',delta:'25000'}]);
 assert.ok(!JSON.stringify(redacted).includes('never exposed'));
 assert.ok(!redacted.rows.some(row=>row.id===transfer.id||row.id===personal.id));
 await assert.rejects(db.query('select public.mp_sync_items_v2_internal($1,$2)',[house,'[]']),{code:'42501'});
 await assert.rejects(write({...transfer,expected:1},{...common,expected:1,data:{...common.data,init:1}}),{code:'42501'});
 await assert.rejects(write({...transfer,id:'finTx:foreign-entry',data:{...transfer.data,id:'foreign-entry'}}),{code:'42501'});
 await as(2);
 assert.equal(await read(),null);
 await as(0);
 const edited={...transfer,expected:1,data:{...transfer.data,amountTo:26000}};
 const edit=await write(edited);
 const retry=await write(edited);
 assert.deepEqual(edit.rows,retry.rows);
 await assert.rejects(write({...edited,data:{...edited.data,amountTo:27000}},
  item('finTx','unrelated',{type:'expense',accId:'common',amount:50,date:'2026-01-01'})),{code:'40001'});
 await as(1);
 assert.deepEqual((await read()).movements,[{account_id:'common',date:'2026-01-01',delta:'26000'}]);
 assert.equal(total(await read()),126000);
 assert.ok(!(await read()).rows.some(row=>row.id==='finTx:unrelated'));
 await as(0);
 const cancelled={...edited,expected:2,data:{...edited.data,status:'cancelled'}};
 await write(cancelled);
 await as(1);
 assert.deepEqual((await read()).movements,[]);
 assert.equal(total(await read()),100000);
 await as(0);
 const deleted={...cancelled,expected:3,deleted:true,data:{}};
 const deletedResult=await write(deleted);
 assert.deepEqual((await write(deleted)).rows,deletedResult.rows);
 await as(1);
 assert.deepEqual((await read()).movements,[]);
 await as(0);
 await assert.rejects(write({...common,expected:1,data:{...common.data,init:50}}),{code:'22023'});
 const spend=item('finTx','spend',{type:'expense',date:'2026-01-01',accId:'common',cur:'UAH',amount:50000,splits:[{catId:'food',amount:30000},{catId:'home',amount:20000}]});
 await assert.rejects(write({...spend,data:{...spend.data,splits:[{catId:'food',amount:49999}]}}),{code:'22023'});
 await write(spend);
 const refund=item('finTx','partial-refund',{type:'refund',date:'2026-01-10',accId:'common',cur:'UAH',amount:15000,refundOf:'spend'});
 await write(refund);
 await assert.rejects(write({...spend,expected:1,deleted:true,data:{}}),{code:'22023'});
 await assert.rejects(write({...spend,expected:1,data:{...spend.data,splits:[],amount:14999}}),{code:'22023'});
 await assert.rejects(write({...refund,id:'finTx:excess',data:{...refund.data,id:'excess',amount:40000}}),{code:'22023'});
 await write(item('finTx','service-fee',{type:'fee',date:'2026-01-10',accId:'common',cur:'UAH',amount:100}));
 assert.equal(total(await read()),64900);
 console.log('PostgreSQL projection: migration/replay, A and B visibility, third-party denial, private-account reference rejection, edit, atomic conflict, cancellation, deletion, protected refunds, splits and fees');
} finally { await db.close() }
