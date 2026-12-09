-- Review locally after shopping-settlement.
begin;
create table if not exists public.mp_protected_exchange_batches (
 household_id uuid not null references public.households(id) on delete cascade,
 id uuid not null,
 source_id text not null,
 actor uuid not null,
 request jsonb not null,
 replacements jsonb not null,
 returned_value numeric(16,0) not null,
 adjustment numeric(16,0) not null,
 currency text not null,
 payment_id text,
 primary key(household_id,id),
 unique(household_id,source_id),
 unique(household_id,payment_id)
);
alter table public.mp_protected_exchange_batches enable row level security;
revoke all on public.mp_protected_exchange_batches from public,anon,authenticated;

create or replace function public.mp_exchange_batch_view(p_household uuid,p_source text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare x public.mp_protected_exchange_batches%rowtype;
begin
 perform public.mp_shopping_link_summary(p_household,p_source);
 select * into x from public.mp_protected_exchange_batches b where b.household_id=p_household and b.source_id=p_source;
 if not found then return null; end if;
 return jsonb_build_object('id',x.id,'adjustment',x.adjustment::text,'currency',x.currency,
  'returnedValue',x.returned_value::text,'paid',x.adjustment=0 or x.payment_id is not null,
  'replacements',(select jsonb_agg(v-'stock' order by ordinality)
   from jsonb_array_elements(x.replacements) with ordinality t(v,ordinality)));
end $$;
revoke all on function public.mp_exchange_batch_view(uuid,text) from public,anon;
grant execute on function public.mp_exchange_batch_view(uuid,text) to authenticated;

create or replace function public.mp_exchange_batch_start(p_household uuid,p_source text,p_id uuid,p_revision integer,
 p_returns jsonb,p_replacements jsonb,p_date date)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); source public.items%rowtype; row_item public.items%rowtype; stock public.items%rowtype;
 entry jsonb; receipt_line jsonb; prior public.mp_protected_exchange_batches%rowtype; request jsonb;
 parts text[]; bought numeric; returned numeric; already_returned numeric; returned_value numeric:=0; replacement_value numeric:=0;
 replacements jsonb:='[]'; stock_id text;
begin
 perform from public.households h where h.id=p_household for update;
 perform from public.members m where m.household_id=p_household and m.user_id=actor for share;
 if not found or not public.mp_shopping_access(p_household,p_source,true) then
  raise exception 'Exchange unavailable' using errcode='42501'; end if;
 perform public.mp_shopping_link_summary(p_household,p_source);
 request:=jsonb_build_array(p_returns,p_replacements,p_date);
 select * into prior from public.mp_protected_exchange_batches b where b.household_id=p_household and b.id=p_id;
 if found then
  if prior.source_id<>p_source or prior.actor<>actor or prior.request<>request then
   raise exception 'Exchange key already used' using errcode='23514'; end if;
  return public.mp_exchange_batch_view(p_household,p_source);
 end if;
 if p_id is null or p_date is null or jsonb_typeof(p_returns) is distinct from 'array'
  or jsonb_typeof(p_replacements) is distinct from 'array' or jsonb_array_length(p_returns) not between 1 and 50
  or jsonb_array_length(p_replacements) not between 1 and 50
  or (select count(*)<>count(distinct v->>'line') from jsonb_array_elements(p_returns) v)
  or exists(select from public.mp_protected_exchanges e where e.household_id=p_household and e.source_id=p_source)
 then raise exception 'Select distinct receipt lines and replacements' using errcode='23514'; end if;
 select * into source from public.items r where r.household_id=p_household and r.id=p_source;
 if source.revision is distinct from p_revision then raise exception 'Receipt changed' using errcode='40001'; end if;
 if not source.data ? 'shoppingReceipt' or not (public.mp_shopping_link_summary(p_household,p_source)->>'paid')::boolean
  or exists(select from public.mp_shopping_links l where l.household_id=p_household and l.shop_id=p_source and l.mode='refund')
  or exists(select from public.mp_protected_exchange_batches b where b.household_id=p_household and b.source_id=p_source)
 then raise exception 'Paid receipt without an existing exchange or refund required' using errcode='23514'; end if;

 for entry in select value from jsonb_array_elements(p_returns) loop
  select v into receipt_line from jsonb_array_elements(source.data->'shoppingReceipt'->'lines') v
   where v->>'id'=entry->>'line';
  select * into row_item from public.items r where r.household_id=p_household and r.id='shop:'||(entry->>'line')
   and r.kind='shop' and not r.deleted and r.data->>'shoppingReceiptId'=source.data->>'id';
  if receipt_line is null or row_item.id is null or not public.mp_shopping_access(p_household,row_item.id,true)
   or not public.mp_exchange_visible(p_household,row_item.id)
   or not exists(select from public.mp_shopping_access_scope s join public.mp_shopping_access_scope a
    on a.household_id=s.household_id and a.list_id=s.list_id
    where s.household_id=p_household and s.item_id=row_item.id and a.item_id=p_source)
   or nullif(entry->>'operation','') is null
   or exists(select from public.mp_shopping_links l where l.household_id=p_household and l.operation=(entry->>'operation')::uuid)
   or row_item.data ?| array['shoppingLegacyReturns','shoppingReturns']
   or coalesce(receipt_line->>'net','') !~ '^[0-9]{1,16}$'
   or jsonb_typeof(entry->'parts') is distinct from 'array'
  then raise exception 'Receipt line requires reconciliation' using errcode='23514'; end if;
  parts:=regexp_match(coalesce(row_item.data->>'qty',''),'^([0-9]{1,12})(?:[.,]([0-9]{1,6}))? (.+)$');
  if parts is null or exists(select from jsonb_array_elements(entry->'parts') v where coalesce(v->>'quantity','') !~ '^[1-9][0-9]{0,20}$')
  then raise exception 'Invalid return quantity' using errcode='23514'; end if;
  bought:=parts[1]::numeric*1000000+rpad(coalesce(parts[2],''),6,'0')::numeric;
  select sum((v->>'quantity')::numeric) into returned from jsonb_array_elements(entry->'parts') v;
  select (public.mp_shopping_link_summary(p_household,row_item.id)->>'returned')::numeric into already_returned;
  if returned is null or already_returned+returned>bought or bought<=0 then
   raise exception 'Return exceeds receipt quantity' using errcode='23514'; end if;
  -- Integer minor units. Any indivisible remainder stays with the retained units.
  returned_value:=returned_value+div((receipt_line->>'net')::numeric*returned,bought);
  select l.target_id into stock_id from public.mp_shopping_links l
   where l.household_id=p_household and l.shop_id=row_item.id and l.mode='stock' limit 1;
  if stock_id is distinct from entry->>'stock' or stock_id is null or not exists(
   select from public.items r where r.household_id=p_household and r.id=stock_id and r.revision=(entry->>'stockRevision')::integer
  ) then raise exception 'Stock item changed' using errcode='40001'; end if;
 end loop;
 if returned_value>(source.data->'shoppingReceipt'->>'total')::numeric then
  raise exception 'Return value exceeds receipt total' using errcode='23514'; end if;

 for entry in select value from jsonb_array_elements(p_replacements) loop
  select * into stock from public.items r where r.household_id=p_household and r.id=entry->>'stock'
   and r.kind='homeItems' and not r.deleted and not r.private and r.data->'inventory'->>'archived' is distinct from 'true';
  if stock.id is null or not public.mp_exchange_visible(p_household,stock.id) or stock.data->'inventory'->>'unit' is null
   or stock.revision is distinct from (entry->>'revision')::integer
   or coalesce(entry->>'quantity','') !~ '^[1-9][0-9]{0,20}$' or coalesce(entry->>'price','') !~ '^[0-9]{1,16}$'
  then raise exception 'Replacement requires reconciliation' using errcode='23514'; end if;
  replacement_value:=replacement_value+(entry->>'price')::numeric;
  replacements:=replacements||jsonb_build_array(jsonb_build_object(
   'id',gen_random_uuid(),'stock',stock.id,'name',stock.data->>'title','quantity',entry->>'quantity',
   'unit',stock.data->'inventory'->>'unit','price',entry->>'price'));
 end loop;
 if replacement_value>=10000000000000000 then raise exception 'Replacement total too large' using errcode='23514'; end if;

 for entry in select value from jsonb_array_elements(p_returns) loop
  -- Earlier lines can advance the stock revision within this transaction.
  select r.revision into p_revision from public.items r where r.household_id=p_household and r.id=entry->>'stock';
  perform public.mp_shopping_return_stock(p_household,'shop:'||(entry->>'line'),entry->>'stock',
   (entry->>'operation')::uuid,(entry->>'revision')::integer,p_revision,entry->'parts',p_date);
 end loop;
 insert into public.mp_protected_exchange_batches(household_id,id,source_id,actor,request,replacements,returned_value,adjustment,currency)
 values(p_household,p_id,p_source,actor,request,replacements,returned_value,replacement_value-returned_value,source.data->'shoppingReceipt'->>'currency');
 return public.mp_exchange_batch_view(p_household,p_source);
end $$;
revoke all on function public.mp_exchange_batch_start(uuid,text,uuid,integer,jsonb,jsonb,date) from public,anon;
grant execute on function public.mp_exchange_batch_start(uuid,text,uuid,integer,jsonb,jsonb,date) to authenticated;

create or replace function public.mp_exchange_batch_finish(p_household uuid,p_source text,p_id uuid,p_action text,
 p_replacement uuid default null,p_payment text default null,p_revision integer default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); batch public.mp_protected_exchange_batches%rowtype;
 entry jsonb; target public.items%rowtype; new_id text; item_index integer; list_id text;
begin
 perform from public.households h where h.id=p_household for update;
 perform from public.members m where m.household_id=p_household and m.user_id=actor for share;
 if not found or not public.mp_shopping_access(p_household,p_source,true) then
  raise exception 'Exchange unavailable' using errcode='42501'; end if;
 perform public.mp_shopping_link_summary(p_household,p_source);
 select * into batch from public.mp_protected_exchange_batches b
  where b.household_id=p_household and b.source_id=p_source and b.id=p_id;
 if not found then raise exception 'Exchange unavailable' using errcode='42501'; end if;
 if p_action='collect' then
  select v, ordinality-1 into entry,item_index from jsonb_array_elements(batch.replacements) with ordinality t(v,ordinality)
   where v->>'id'=p_replacement::text;
  if not found then raise exception 'Replacement unavailable' using errcode='23514'; end if;
  if entry ? 'purchase' then return public.mp_exchange_batch_view(p_household,p_source); end if;
  select * into target from public.items r where r.household_id=p_household and r.id=entry->>'stock'
   and r.kind='homeItems' and not r.deleted and not r.private and r.data->'inventory'->>'archived' is distinct from 'true';
  if target.id is null or not public.mp_exchange_visible(p_household,target.id)
   or target.data->'inventory'->>'unit' is distinct from entry->>'unit' then
   raise exception 'Replacement stock changed' using errcode='40001'; end if;
  select r.data->>'shoppingListId' into list_id from public.items r where r.household_id=p_household and r.id=p_source;
  new_id:='exchange-line:'||p_replacement::text;
  perform public.mp_sync_items(p_household,jsonb_build_array(jsonb_build_object(
   'id','shop:'||new_id,'kind','shop','private',false,'deleted',false,'data',jsonb_build_object('id',new_id,
   'name',entry->>'name','qty',trim_scale((entry->>'quantity')::numeric/1000000)::text||' '||(entry->>'unit'),
   'list','bought','cat','other','shoppingListId',list_id))));
  update public.mp_protected_exchange_batches b set replacements=jsonb_set(b.replacements,
   array[item_index::text,'purchase'],to_jsonb('shop:'||new_id)) where b.household_id=p_household and b.id=p_id;
 elsif p_action='payment' then
  if batch.actor<>actor or not public.mp_exchange_visible(p_household,p_payment) then
   raise exception 'Settlement unavailable' using errcode='42501'; end if;
  if batch.payment_id=p_payment then return public.mp_exchange_batch_view(p_household,p_source); end if;
  select * into target from public.items r where r.household_id=p_household and r.id=p_payment
   and r.kind='finTx' and not r.deleted and r.private and r.owner_id=actor;
  if target.revision is distinct from p_revision then raise exception 'Settlement changed' using errcode='40001'; end if;
  if batch.payment_id is not null or batch.adjustment=0 or target.id is null
   or coalesce(target.data->>'status','posted')<>'posted' or target.data->>'amount' is distinct from abs(batch.adjustment)::text
   or target.data->>'cur' is distinct from batch.currency or target.data ? 'shoppingPrivateReceipt'
   or coalesce(target.data->'shopIds','[]')<>'[]'
   or exists(select from public.mp_shopping_links l where l.household_id=p_household and l.target_id=p_payment and l.mode in ('payment','refund'))
   or exists(select from public.mp_protected_exchanges x where x.household_id=p_household and x.payment_id=p_payment)
   or not exists(select from public.items a where a.household_id=p_household and a.id='finAccounts:'||(target.data->>'accId')
    and a.kind='finAccounts' and a.owner_id=actor and a.private and not a.deleted)
   or (case when batch.adjustment>0 then target.data->>'type' is distinct from 'expense'
    else target.data->>'type' is distinct from 'refund' or not exists(select from public.mp_shopping_links l
     where l.household_id=p_household and l.shop_id=p_source and l.mode='payment' and l.target_id='finTx:'||(target.data->>'refundOf')) end)
  then raise exception 'Choose the matching posted personal settlement' using errcode='23514'; end if;
  update public.mp_protected_exchange_batches b set payment_id=p_payment where b.household_id=p_household and b.id=p_id;
 else raise exception 'Unknown exchange action' using errcode='22023'; end if;
 return public.mp_exchange_batch_view(p_household,p_source);
end $$;
revoke all on function public.mp_exchange_batch_finish(uuid,text,uuid,text,uuid,text,integer) from public,anon;
grant execute on function public.mp_exchange_batch_finish(uuid,text,uuid,text,uuid,text,integer) to authenticated;

create or replace function public.mp_exchange_batch_guard()
returns trigger language plpgsql security definer set search_path='' as $$
declare replacement jsonb;
begin
 if tg_table_name='mp_protected_exchanges' then
  if exists(select from public.mp_protected_exchange_batches b where b.household_id=new.household_id
   and (b.source_id=new.source_id or b.payment_id=new.payment_id)) then
   raise exception 'Receipt or settlement already used by an exchange' using errcode='23514'; end if;
 elsif tg_table_name='mp_shopping_links' then
  if new.mode in ('payment','refund') and exists(select from public.mp_protected_exchange_batches b
   where b.household_id=new.household_id and (b.payment_id=new.target_id or new.mode='refund' and b.source_id=new.shop_id)) then
   raise exception 'Receipt or settlement already used by an exchange' using errcode='23514'; end if;
  if new.mode='stock' then
   select v into replacement from public.mp_protected_exchange_batches b cross join lateral jsonb_array_elements(b.replacements) v
    where b.household_id=new.household_id and v->>'purchase'=new.shop_id;
   if found and replacement->>'stock'<>new.target_id then
    raise exception 'Replacement stock item does not match' using errcode='23514'; end if;
  end if;
 elsif old.kind='finTx' and exists(select from public.mp_protected_exchange_batches b where b.household_id=old.household_id and b.payment_id=old.id)
   and (new.deleted or not new.private or (new.data-'note') is distinct from (old.data-'note')) then
  raise exception 'Recorded exchange settlement is immutable' using errcode='23514';
 elsif old.kind='shop' then
  select v into replacement from public.mp_protected_exchange_batches b cross join lateral jsonb_array_elements(b.replacements) v
   where b.household_id=old.household_id and v->>'purchase'=old.id;
  if found and (new.deleted or new.data ? 'shoppingReceiptId' or new.data->>'qty' is distinct from old.data->>'qty') then
   raise exception 'Recorded replacement cannot change quantity or create another receipt' using errcode='23514'; end if;
 end if;
 return new;
end $$;
revoke all on function public.mp_exchange_batch_guard() from public,anon,authenticated;
drop trigger if exists mp_exchange_batch_legacy_guard on public.mp_protected_exchanges;
create trigger mp_exchange_batch_legacy_guard before insert or update on public.mp_protected_exchanges
 for each row execute function public.mp_exchange_batch_guard();
drop trigger if exists mp_exchange_batch_link_guard on public.mp_shopping_links;
create trigger mp_exchange_batch_link_guard before insert on public.mp_shopping_links
 for each row execute function public.mp_exchange_batch_guard();
drop trigger if exists mp_exchange_batch_item_guard on public.items;
create trigger mp_exchange_batch_item_guard before update on public.items
 for each row execute function public.mp_exchange_batch_guard();
commit;
