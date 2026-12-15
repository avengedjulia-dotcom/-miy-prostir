-- Apply after shopping-links in an isolated database.
begin;
do $$
begin
 if to_regprocedure('public.mp_shopping_link_commit(uuid,text,text,text,uuid,integer,integer,text,date)') is null then
  raise exception 'Install protected shopping links first';
 end if;
end $$;
create table if not exists public.mp_protected_exchanges (
 household_id uuid not null references public.households(id) on delete cascade,
 id uuid not null,
 source_id text not null,
 product_id text not null,
 replacement_id text,
 quantity numeric(21,0) not null check(quantity>0),
 unit text not null,
 adjustment numeric(16,0) not null check(adjustment>=0),
 currency text not null,
 payment_id text,
 started_by uuid not null,
 started_at timestamptz not null default statement_timestamp(),
 collected_by uuid,
 collected_at timestamptz,
 primary key(household_id,id),
 unique(household_id,source_id),
 unique(household_id,replacement_id),
 unique(household_id,payment_id)
);
alter table public.mp_protected_exchanges enable row level security;
revoke all on public.mp_protected_exchanges from public,anon,authenticated;

create or replace function public.mp_protected_exchange_summary(p_household uuid,p_source text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
 perform public.mp_shopping_link_summary(p_household,p_source);
 select jsonb_build_object('id',x.id,'adjustment',x.adjustment::text,'currency',x.currency,
  'collected',x.collected_at is not null,'replacement',case when public.mp_exchange_visible(p_household,x.replacement_id) then x.replacement_id end,
  'paid',x.adjustment=0 or coalesce(t.data->>'status','posted')='posted' and t.id is not null)
 into result from public.mp_protected_exchanges x
 left join public.items t on t.household_id=x.household_id and t.id=x.payment_id and t.kind='finTx' and not t.deleted
 where x.household_id=p_household and x.source_id=p_source;
 return result;
end $$;
revoke all on function public.mp_protected_exchange_summary(uuid,text) from public,anon;
grant execute on function public.mp_protected_exchange_summary(uuid,text) to authenticated;

create or replace function public.mp_protected_exchange(p_household uuid,p_source text,p_exchange uuid,p_action text,
 p_source_revision integer,p_target text default null,p_target_revision integer default null,p_quantity text default null,p_price text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); source public.items%rowtype; target public.items%rowtype;
 x public.mp_protected_exchanges%rowtype; summary jsonb; rec jsonb; parts text[]; expected numeric; new_id text;
begin
 perform from public.households h where h.id=p_household for update;
 perform from public.members m where m.household_id=p_household and m.user_id=actor for share;
 if not found or not public.mp_shopping_access(p_household,p_source,true) then
  raise exception 'Protected exchange unavailable' using errcode='42501';
 end if;
 summary:=public.mp_shopping_link_summary(p_household,p_source);
 select * into source from public.items r where r.household_id=p_household and r.id=p_source;
 select * into x from public.mp_protected_exchanges e where e.household_id=p_household and e.id=p_exchange;
 if x.id is not null and x.source_id is distinct from p_source then raise exception 'Exchange unavailable' using errcode='42501'; end if;
 if p_exchange is null or p_action not in ('start','collect','payment') then raise exception 'Invalid exchange' using errcode='22023'; end if;
 if p_action in ('start','payment') and not public.mp_exchange_visible(p_household,p_target) then
  raise exception 'Source unavailable' using errcode='42501'; end if;
 if p_action='start' and x.id is not null then
  if x.started_by<>actor or x.product_id is distinct from p_target or x.quantity::text is distinct from p_quantity
    or (x.adjustment+(source.data->'shoppingReceipt'->>'total')::numeric)::text is distinct from p_price then
   raise exception 'Exchange key already used' using errcode='23514'; end if;
  return public.mp_protected_exchange_summary(p_household,p_source);
 end if;
 if p_action='collect' and x.collected_at is not null then return public.mp_protected_exchange_summary(p_household,p_source); end if;
 if p_action='payment' and x.payment_id=p_target then return public.mp_protected_exchange_summary(p_household,p_source); end if;
 if source.revision is distinct from p_source_revision then raise exception 'Purchase changed' using errcode='40001'; end if;
 select * into target from public.items r where r.household_id=p_household
  and r.id=case when p_action='collect' then x.product_id else p_target end and not r.deleted;
 if not found or not public.mp_exchange_visible(p_household,target.id) then raise exception 'Source unavailable' using errcode='42501'; end if;
 if p_action<>'collect' and target.revision is distinct from p_target_revision then
  raise exception 'Source changed' using errcode='40001'; end if;

 if p_action='start' then
  rec:=source.data->'shoppingReceipt';
  parts:=regexp_match(coalesce(source.data->>'qty',''),'^([0-9]{1,12})(?:[.,]([0-9]{1,6}))? (.+)$');
  expected:=parts[1]::numeric*1000000+rpad(coalesce(parts[2],''),6,'0')::numeric;
  if rec is null or jsonb_array_length(rec->'lines')<>1 or expected is null or expected<=0
   or (summary->>'returned')::numeric<>expected or not (summary->>'paid')::boolean or (summary->>'refunded')::numeric<>0
   or target.kind<>'homeItems' or target.private or not target.data ? 'inventory'
   or target.data->'inventory'->>'archived'='true'
   or coalesce(p_quantity,'') !~ '^[1-9][0-9]{0,20}$' or coalesce(p_price,'') !~ '^[0-9]{1,16}$'
   or p_price::numeric<(rec->>'total')::numeric then
   raise exception 'Exchange requires one paid fully returned line and an equal or higher replacement value' using errcode='23514';
  end if;
  insert into public.mp_protected_exchanges(household_id,id,source_id,product_id,quantity,unit,adjustment,currency,started_by)
   values(p_household,p_exchange,p_source,target.id,p_quantity::numeric,target.data->'inventory'->>'unit',
    p_price::numeric-(rec->>'total')::numeric,rec->>'currency',actor);
 elsif p_action='collect' then
  if x.id is null or target.private or target.kind<>'homeItems' or target.data->'inventory'->>'archived'='true'
   or x.unit is distinct from target.data->'inventory'->>'unit' then raise exception 'Replacement unavailable' using errcode='23514'; end if;
  new_id:='exchange-purchase:'||gen_random_uuid()::text;
  perform public.mp_sync_items(p_household,jsonb_build_array(jsonb_build_object(
   'id','shop:'||new_id,'kind','shop','private',false,'deleted',false,'data',jsonb_build_object(
   'id',new_id,'name',target.data->>'title','qty',trim_scale(x.quantity/1000000)::text||' '||x.unit,
   'list','bought','cat','other','shoppingListId',source.data->>'shoppingListId'))));
  update public.mp_protected_exchanges set replacement_id='shop:'||new_id,collected_by=actor,collected_at=statement_timestamp()
   where household_id=p_household and id=p_exchange;
 else
  if x.id is null or x.payment_id is not null or x.adjustment<=0 or x.started_by<>actor
   or target.kind<>'finTx' or not target.private or target.owner_id<>actor or target.data->>'type' is distinct from 'expense'
   or coalesce(target.data->>'status','posted')<>'posted' or target.data->>'amount' is distinct from x.adjustment::text
   or target.data->>'cur' is distinct from x.currency or target.data ? 'shoppingPrivateReceipt'
   or coalesce(target.data->'shopIds','[]')<>'[]' or exists(select from public.mp_shopping_links l where l.household_id=p_household
    and l.target_id=target.id and l.mode in ('payment','refund'))
   or not exists(select from public.items a where a.household_id=p_household and a.id='finAccounts:'||(target.data->>'accId')
    and a.kind='finAccounts' and a.private and a.owner_id=actor and not a.deleted) then
   raise exception 'Choose your posted expense for the exact surcharge' using errcode='23514'; end if;
  update public.mp_protected_exchanges set payment_id=target.id where household_id=p_household and id=p_exchange;
 end if;
 return public.mp_protected_exchange_summary(p_household,p_source);
end $$;
revoke all on function public.mp_protected_exchange(uuid,text,uuid,text,integer,text,integer,text,text) from public,anon;
grant execute on function public.mp_protected_exchange(uuid,text,uuid,text,integer,text,integer,text,text) to authenticated;

create or replace function public.mp_exchange_purchase_guard()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_table_name='mp_shopping_links' then
  if new.mode='refund' and exists(select from public.mp_protected_exchanges e
    where e.household_id=new.household_id and e.source_id=new.shop_id) then
   raise exception 'Original purchase already has an exchange' using errcode='23514'; end if;
  if new.mode in ('payment','refund') and exists(select from public.mp_protected_exchanges e
    where e.household_id=new.household_id and e.payment_id=new.target_id) then
   raise exception 'Expense already confirms an exchange' using errcode='23514'; end if;
  if new.mode='stock' and exists(select from public.mp_protected_exchanges e where e.household_id=new.household_id
    and e.replacement_id=new.shop_id and e.product_id<>new.target_id) then
   raise exception 'Replacement product does not match' using errcode='23514'; end if;
 elsif new.kind='shop' and exists(select from public.mp_protected_exchanges e where e.household_id=old.household_id
    and e.replacement_id=old.id) and (new.deleted or new.data ? 'shoppingReceiptId'
     or new.data->>'qty' is distinct from old.data->>'qty') then
  raise exception 'Confirmed exchange acquisition cannot create a second receipt or change quantity' using errcode='23514';
 elsif new.kind='finTx' and exists(select from public.mp_protected_exchanges e where e.household_id=old.household_id
    and e.payment_id=old.id) and (not new.private or new.data ? 'shoppingPrivateReceipt' or coalesce(new.data->'shopIds','[]')<>'[]'
     or new.data->>'amount' is distinct from old.data->>'amount' or new.data->>'cur' is distinct from old.data->>'cur'
     or new.data->>'accId' is distinct from old.data->>'accId' or new.data->>'type' is distinct from old.data->>'type') then
  raise exception 'Expense already confirms an exchange' using errcode='23514';
 end if;
 return new;
end $$;
revoke all on function public.mp_exchange_purchase_guard() from public,anon,authenticated;
drop trigger if exists mp_exchange_shopping_link_guard on public.mp_shopping_links;
create trigger mp_exchange_shopping_link_guard before insert on public.mp_shopping_links
 for each row execute function public.mp_exchange_purchase_guard();
drop trigger if exists mp_exchange_shopping_item_guard on public.items;
create trigger mp_exchange_shopping_item_guard before update on public.items
 for each row execute function public.mp_exchange_purchase_guard();
create or replace function public.mp_protected_menu_status(p_household uuid,p_list text,p_menu text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
 if not public.mp_exchange_visible(p_household,p_list) or not public.mp_exchange_visible(p_household,p_menu)
  or not exists(select from public.mp_shopping_access_scope s where s.household_id=p_household and s.item_id=p_list and s.list_id=p_list)
 then raise exception 'Sources unavailable' using errcode='42501'; end if;
 select coalesce(jsonb_agg(jsonb_build_object('product',l.product_id,'planned',r.data->>'qty',
  'acquired',coalesce((select sum(b.quantity) from public.mp_shopping_links b where b.household_id=p_household
    and b.target_id=l.shop_id and b.mode='acquire'),0)::text)),'[]') into result
 from public.mp_shopping_links l join public.items r on r.household_id=l.household_id and r.id=l.shop_id and not r.deleted
 join public.mp_shopping_access_scope s on s.household_id=l.household_id and s.item_id=l.shop_id and s.list_id=p_list
 where l.household_id=p_household and l.mode='menu' and l.target_id=p_menu
  and public.mp_exchange_visible(p_household,l.product_id) and public.mp_exchange_visible(p_household,l.shop_id);
 return result;
end $$;
revoke all on function public.mp_protected_menu_status(uuid,text,text) from public,anon;
grant execute on function public.mp_protected_menu_status(uuid,text,text) to authenticated;
create or replace function public.mp_confirm_stock_refill(p_household uuid,p_stock text,p_revision integer,p_quantity text)
returns text language plpgsql security definer set search_path='' as $$
declare product public.items%rowtype; pending text; key text;
begin
 perform from public.households h where h.id=p_household for update;
 perform from public.members m where m.household_id=p_household and m.user_id=auth.uid() for share;
 if not found or not public.mp_exchange_visible(p_household,p_stock) then raise exception 'Stock unavailable' using errcode='42501'; end if;
 select * into product from public.items r where r.household_id=p_household and r.id=p_stock and r.kind='homeItems'
  and not r.deleted and r.data ? 'inventory' and r.data->'inventory'->>'archived' is distinct from 'true';
 if not found then raise exception 'Stock unavailable' using errcode='42501'; end if;
 select r.id into pending from public.items r where r.household_id=p_household and r.kind='shop' and not r.deleted
  and r.private=product.private and r.data->>'inventoryId'=product.data->>'id' and r.data->>'list' is distinct from 'bought'
  and public.mp_exchange_visible(p_household,r.id) order by r.id limit 1;
 if pending is not null then return pending; end if;
 if product.revision is distinct from p_revision then raise exception 'Stock changed; synchronize the draft' using errcode='40001'; end if;
 if coalesce(p_quantity,'') !~ '^[1-9][0-9]{0,20}$' then raise exception 'Invalid refill quantity' using errcode='23514'; end if;
 key:='refill:'||md5(p_stock||':'||p_revision::text);
 if exists(select from public.items r where r.household_id=p_household and r.id='shop:'||key) then
  raise exception 'This stock snapshot already has a confirmed refill' using errcode='23514'; end if;
 perform public.mp_sync_items(p_household,jsonb_build_array(jsonb_build_object(
  'id','shop:'||key,'kind','shop','deleted',false,'private',product.private,'data',jsonb_build_object(
   'id',key,'name',product.data->>'title','qty',trim_scale(p_quantity::numeric/1000000)::text||' '||(product.data->'inventory'->>'unit'),
   'inventoryId',product.data->>'id','inventoryNeed',p_quantity,'list','all','cat',
   case when product.data->'inventory'->>'group'='food' then 'food' else 'home' end))));
 return 'shop:'||key;
end $$;
revoke all on function public.mp_confirm_stock_refill(uuid,text,integer,text) from public,anon;
grant execute on function public.mp_confirm_stock_refill(uuid,text,integer,text) to authenticated;
commit;
