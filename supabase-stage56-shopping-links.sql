-- Local review only. Apply after supabase-stage56-shopping-access.sql.
begin;
do $$
begin
 if to_regprocedure('public.mp_sync_items_v56_access_prior(uuid,jsonb)') is null then
  raise exception 'Install shopping access first';
 end if;
end $$;

-- Source identifiers live only here. Neither side stores the other side's ID
-- in its shared JSON, and authenticated clients cannot query this table.
create table if not exists public.mp_shopping_links (
 household_id uuid not null references public.households(id) on delete cascade,
 shop_id text not null,
 mode text not null check (mode in ('stock','payment','menu','acquire','return','refund')),
 operation uuid not null,
 target_id text not null,
 quantity numeric(21,0),
 unit text,
 actor uuid not null,
 recorded_on date not null default current_date,
 primary key(household_id,operation)
);
create index if not exists mp_shopping_links_source on public.mp_shopping_links (household_id,shop_id,mode);
create unique index if not exists mp_shopping_links_payment_once
 on public.mp_shopping_links(household_id,target_id) where mode='payment';
create unique index if not exists mp_shopping_links_refund_once
 on public.mp_shopping_links(household_id,target_id) where mode='refund';
create unique index if not exists mp_shopping_links_receipt_once
 on public.mp_shopping_links(household_id,shop_id) where mode='payment';
alter table public.mp_shopping_links add column if not exists product_id text;
alter table public.mp_shopping_links add column if not exists move_id text;
alter table public.mp_shopping_links add column if not exists details jsonb;
alter table public.mp_shopping_links enable row level security;
revoke all on public.mp_shopping_links from public,anon,authenticated;

create or replace function public.mp_shopping_link_summary(p_household uuid,p_shop text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
 if not exists(select from public.mp_shopping_access_scope s where s.household_id=p_household and s.item_id=p_shop)
    or not public.mp_exchange_visible(p_household,p_shop)
    or not exists(select from public.items s where s.household_id=p_household and s.id=p_shop and s.kind='shop' and not s.deleted)
 then raise exception 'Shopping item unavailable' using errcode='42501'; end if;
 select jsonb_build_object(
  'received',coalesce(sum(l.quantity) filter(where l.mode='stock'),0)::text,
  'unit',max(l.unit) filter(where l.mode='stock'),
  'lastReceipt',max(l.recorded_on) filter(where l.mode='stock'),
  'fromMenu',coalesce(bool_or(l.mode='menu'),false),
  'availableLots',coalesce(jsonb_agg(jsonb_build_object('id',l.move_id,'stock',l.target_id,'quantity',l.quantity::text))
   filter(where l.mode='stock' and public.mp_exchange_visible(p_household,l.target_id)),'[]'),
  'returned',coalesce((select sum((part->>'quantity')::numeric) from public.mp_shopping_links debit
   cross join lateral jsonb_array_elements(debit.details) part where debit.household_id=p_household
    and debit.shop_id=p_shop and debit.mode='return'),0)::text,
  'refunded',coalesce(sum((tx.data->>'amount')::numeric) filter(where l.mode='refund' and not tx.deleted and coalesce(tx.data->>'status','posted')='posted'),0)::text,
  'paid',coalesce(bool_or(l.mode='payment' and tx.id is not null and not tx.deleted
    and coalesce(tx.data->>'status','posted')='posted'),false)
 ) into result from public.mp_shopping_links l
 left join public.items tx on l.mode in ('payment','refund') and tx.household_id=l.household_id and tx.id=l.target_id
 where l.household_id=p_household and l.shop_id=p_shop;
 return result;
end $$;
revoke all on function public.mp_shopping_link_summary(uuid,text) from public,anon;
grant execute on function public.mp_shopping_link_summary(uuid,text) to authenticated;

create or replace function public.mp_shopping_link_commit(
 p_household uuid,p_shop text,p_mode text,p_target text,p_operation uuid,
 p_shop_revision integer,p_target_revision integer,p_quantity text default null,p_date date default null
)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); shopping public.items%rowtype; target public.items%rowtype;
 prior public.mp_shopping_links%rowtype; item_data jsonb; move_id text; units text;
 acquired numeric; received numeric; amount numeric; parts text[]; receipt jsonb;
begin
 perform from public.households h where h.id=p_household for update;
 perform from public.members m where m.household_id=p_household and m.user_id=actor for share;
 if not found or not public.mp_exchange_visible(p_household,p_shop)
  or not public.mp_shopping_access(p_household,p_shop,true) or not exists(
   select from public.mp_shopping_access_scope s where s.household_id=p_household and s.item_id=p_shop
  ) then raise exception 'Shopping item unavailable' using errcode='42501'; end if;
 select * into shopping from public.items r where r.household_id=p_household and r.id=p_shop and r.kind='shop' and not r.deleted;
 if not found then raise exception 'Shopping item unavailable' using errcode='42501'; end if;
 if not public.mp_exchange_visible(p_household,p_target) then
  raise exception 'Source unavailable' using errcode='42501';
 end if;
 select * into target from public.items r where r.household_id=p_household and r.id=p_target and not r.deleted;
 if not found then raise exception 'Source unavailable' using errcode='42501'; end if;
 if p_operation is null or p_mode not in ('stock','payment','menu','refund') then
  raise exception 'Invalid shopping operation' using errcode='22023'; end if;
 if p_mode='stock' then
  if coalesce(p_quantity,'') !~ '^[1-9][0-9]{0,20}$' or p_date is null then
   raise exception 'Enter a positive stock quantity and date' using errcode='23514'; end if;
  amount:=p_quantity::numeric;
 end if;
 select * into prior from public.mp_shopping_links l where l.household_id=p_household and l.operation=p_operation;
 if found then
  if prior.shop_id is distinct from p_shop or prior.target_id is distinct from p_target or prior.mode is distinct from p_mode
    or prior.quantity is distinct from amount or prior.actor is distinct from actor
    or p_mode='stock' and prior.recorded_on is distinct from p_date then
   raise exception 'Operation key already used' using errcode='23514'; end if;
  return public.mp_shopping_link_summary(p_household,p_shop);
 end if;
 if shopping.revision is distinct from p_shop_revision or target.revision is distinct from p_target_revision then
  raise exception 'Shopping record changed; synchronize and review' using errcode='40001'; end if;

 if p_mode='stock' then
  -- Household stock is independently shared. A neutral movement has its own
  -- identity, no receipt/list ID, no bank ID and no purchase metadata.
  if target.kind<>'homeItems' or target.private or not target.data ? 'inventory'
   or target.data->'inventory'->>'archived'='true'
   or shopping.data->>'list' is distinct from 'bought' then
   raise exception 'Choose an active shared stock item and confirmed purchase' using errcode='23514'; end if;
  units:=target.data->'inventory'->>'unit';
  parts:=regexp_match(coalesce(shopping.data->>'qty',''),'^([0-9]{1,12})(?:[.,]([0-9]{1,6}))? (.+)$');
  if parts is null or units is null or parts[3] is distinct from units then
   raise exception 'Purchased quantity must use the stock base unit' using errcode='23514'; end if;
  acquired:=parts[1]::numeric*1000000+rpad(coalesce(parts[2],''),6,'0')::numeric;
  select coalesce(sum(l.quantity),0) into received from public.mp_shopping_links l
   where l.household_id=p_household and l.shop_id=p_shop and l.mode='stock';
  if received+amount>acquired or exists(select from public.mp_shopping_links l where l.household_id=p_household
    and l.shop_id=p_shop and l.mode='stock' and (l.target_id<>p_target or l.unit is distinct from units)) then
   raise exception 'Quantity exceeds remaining acquisition or stock item changed' using errcode='23514'; end if;
  move_id:=gen_random_uuid()::text;
  item_data:=jsonb_set(target.data,'{inventory,moves}',coalesce(target.data->'inventory'->'moves','[]')||
   jsonb_build_array(jsonb_build_object('id',move_id,'lot',move_id,'qty',p_quantity,'kind','receive','date',p_date,
    'actor',actor,'meta',jsonb_build_object('date',p_date))));
  perform public.mp_sync_items(p_household,jsonb_build_array(jsonb_build_object(
   'id',target.id,'kind',target.kind,'data',item_data,'expected',target.revision,'private',target.private,'deleted',false)));
 elsif p_mode='payment' then
  receipt:=shopping.data->'shoppingReceipt';
  if target.kind<>'finTx' or not target.private or target.owner_id<>actor or receipt is null
   or target.data->>'type' is distinct from 'expense' or coalesce(target.data->>'status','posted')<>'posted'
   or target.data->>'amount' is distinct from receipt->>'total' or target.data->>'cur' is distinct from receipt->>'currency'
   or coalesce(target.data->'shopIds','[]')<>'[]' or target.data ? 'shoppingPrivateReceipt'
   or not exists(select from public.items a where a.household_id=p_household and a.id='finAccounts:'||(target.data->>'accId')
    and a.kind='finAccounts' and a.private and a.owner_id=actor and not a.deleted)
   then raise exception 'Choose your posted personal expense with the exact receipt total' using errcode='23514'; end if;
 elsif p_mode='refund' then
  receipt:=shopping.data->'shoppingReceipt';
  if receipt is null or target.kind<>'finTx' or not target.private or target.owner_id<>actor
   or target.data->>'type' is distinct from 'refund' or coalesce(target.data->>'status','posted')<>'posted'
   or target.data->>'cur' is distinct from receipt->>'currency'
   or not exists(select from public.mp_shopping_links l where l.household_id=p_household and l.shop_id=p_shop and l.mode='payment'
     and l.actor=auth.uid() and l.target_id='finTx:'||(target.data->>'refundOf'))
   then raise exception 'Choose your posted personal refund for the linked payment' using errcode='23514'; end if;
 else
  if target.kind<>'menu' or shopping.data->>'list'='bought' then
   raise exception 'Choose an open shopping item and accessible menu entry' using errcode='23514'; end if;
  if exists(select from public.mp_shopping_links l where l.household_id=p_household and l.shop_id=p_shop and l.mode='menu') then
   raise exception 'Shopping item already has a menu source' using errcode='23514'; end if;
 end if;
 insert into public.mp_shopping_links (household_id,shop_id,mode,operation,target_id,quantity,unit,actor,recorded_on,move_id)
 values(p_household,p_shop,p_mode,p_operation,p_target,amount,units,actor,coalesce(p_date,current_date),move_id);
 return public.mp_shopping_link_summary(p_household,p_shop);
end $$;
revoke all on function public.mp_shopping_link_commit(uuid,text,text,text,uuid,integer,integer,text,date) from public,anon;
grant execute on function public.mp_shopping_link_commit(uuid,text,text,text,uuid,integer,integer,text,date) to authenticated;
-- Restricted acquisitions retain the list scope and a structured immutable quantity.
create or replace function public.mp_shopping_acquire(
 p_household uuid,p_shop text,p_operation uuid,p_revision integer,p_quantity text
)
returns text language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); source public.items%rowtype; prior public.mp_shopping_links%rowtype;
 parts text[]; remaining numeric; quantity numeric; child text; next_data jsonb;
begin
 perform from public.households h where h.id=p_household for update;
 perform from public.members m where m.household_id=p_household and m.user_id=actor for share;
 if not found or not public.mp_exchange_visible(p_household,p_shop) or not public.mp_shopping_access(p_household,p_shop,true)
  or not exists(select from public.mp_shopping_access_scope s where s.household_id=p_household and s.item_id=p_shop)
 then raise exception 'Shopping item unavailable' using errcode='42501'; end if;
 if p_operation is null or coalesce(p_quantity,'') !~ '^[1-9][0-9]{0,20}$' then
  raise exception 'Enter a positive purchase quantity' using errcode='23514'; end if;
 quantity:=p_quantity::numeric;
 select * into prior from public.mp_shopping_links l where l.household_id=p_household and l.operation=p_operation;
 if found then
  if prior.mode='acquire' and prior.target_id=p_shop and prior.quantity=quantity and prior.actor=actor then
   return prior.shop_id;
  end if;
  raise exception 'Operation key already used' using errcode='23514';
 end if;
 select * into source from public.items r where r.household_id=p_household and r.id=p_shop and r.kind='shop' and not r.deleted;
 if not found or source.revision is distinct from p_revision then
  raise exception 'Shopping record changed; synchronize and review' using errcode='40001'; end if;
 parts:=regexp_match(coalesce(source.data->>'qty',''),'^([0-9]{1,12})(?:[.,]([0-9]{1,6}))? (.+)$');
 if source.data->>'list'='bought' or parts is null then
  raise exception 'Enter a planned quantity and base unit first' using errcode='23514'; end if;
 remaining:=parts[1]::numeric*1000000+rpad(coalesce(parts[2],''),6,'0')::numeric-quantity;
 if remaining<0 then raise exception 'Quantity exceeds open demand' using errcode='23514'; end if;
 child:='protected-purchase:'||gen_random_uuid()::text;
 next_data:=jsonb_set(source.data,'{qty}',to_jsonb(trim_scale(remaining/1000000)::text||' '||parts[3]));
 if remaining=0 then next_data:=jsonb_set(next_data,'{list}','"bought"'); end if;
 perform public.mp_sync_items(p_household,jsonb_build_array(
  jsonb_build_object('id',p_shop,'kind','shop','data',next_data,'expected',source.revision,'private',source.private,'deleted',false),
  jsonb_build_object('id','shop:'||child,'kind','shop','private',false,'deleted',false,'data',jsonb_build_object(
   'id',child,'name',source.data->>'name','qty',trim_scale(quantity/1000000)::text||' '||parts[3],
   'list','bought','shoppingListId',source.data->>'shoppingListId','cat',coalesce(source.data->>'cat','other'),
   'boughtAt',floor(extract(epoch from statement_timestamp())*1000)::bigint))
 ));
 insert into public.mp_shopping_links(household_id,shop_id,mode,operation,target_id,quantity,unit,actor)
 values(p_household,'shop:'||child,'acquire',p_operation,p_shop,quantity,parts[3],actor);
 return 'shop:'||child;
end $$;
revoke all on function public.mp_shopping_acquire(uuid,text,uuid,integer,text) from public,anon;
grant execute on function public.mp_shopping_acquire(uuid,text,uuid,integer,text) to authenticated;

create or replace function public.mp_shopping_link_guard()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if old.kind='shop' and (
   exists(select from public.mp_shopping_links l where l.household_id=old.household_id and l.shop_id=old.id and l.mode in ('stock','acquire'))
   and (new.deleted or new.data->>'qty' is distinct from old.data->>'qty' or new.data->>'list' is distinct from old.data->>'list')
 ) then raise exception 'Confirmed protected quantity cannot be edited' using errcode='23514'; end if;
 if old.kind='finTx' and exists(select from public.mp_shopping_links l where l.household_id=old.household_id and l.target_id=old.id and l.mode in ('payment','refund'))
   and (not new.private or new.data ? 'shoppingPrivateReceipt' or coalesce(new.data->'shopIds','[]')<>'[]'
    or new.data->>'accId' is distinct from old.data->>'accId'
    or new.data->>'amount' is distinct from old.data->>'amount' or new.data->>'cur' is distinct from old.data->>'cur'
    or new.data->>'type' is distinct from old.data->>'type' or new.data->>'refundOf' is distinct from old.data->>'refundOf') then
   raise exception 'Payment already confirms a protected receipt' using errcode='23514'; end if;
 return new;
end $$;
revoke all on function public.mp_shopping_link_guard() from public,anon,authenticated;
drop trigger if exists shopping_link_guard on public.items;
create trigger shopping_link_guard before update on public.items
for each row execute function public.mp_shopping_link_guard();

create or replace function public.mp_shopping_menu_need(p_household uuid,p_list text,p_menu text,p_product text,
 p_operation uuid,p_list_revision integer,p_menu_revision integer,p_product_revision integer,p_quantity text)
returns text language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); root public.items%rowtype; source public.items%rowtype; stock public.items%rowtype;
 prior public.mp_shopping_links%rowtype; child text; amount numeric;
begin
 perform from public.households h where h.id=p_household for update;
 perform from public.members m where m.household_id=p_household and m.user_id=actor for share;
 if not found or not public.mp_exchange_visible(p_household,p_list) or not public.mp_shopping_access(p_household,p_list,true)
  or not public.mp_exchange_visible(p_household,p_menu) or not public.mp_exchange_visible(p_household,p_product)
  or not exists(select from public.mp_shopping_access_scope s where s.household_id=p_household and s.item_id=p_list and s.list_id=p_list)
 then raise exception 'Shopping list or menu source unavailable' using errcode='42501'; end if;
 if p_operation is null or coalesce(p_quantity,'') !~ '^[1-9][0-9]{0,20}$' then
  raise exception 'Enter a positive demand quantity' using errcode='23514'; end if;
 amount:=p_quantity::numeric;
 select * into prior from public.mp_shopping_links l where l.household_id=p_household and l.operation=p_operation;
 if found then
  if prior.mode='menu' and prior.actor=actor and prior.target_id=p_menu and prior.product_id=p_product and prior.quantity=amount
   and exists(select from public.mp_shopping_access_scope s where s.household_id=p_household and s.item_id=prior.shop_id and s.list_id=p_list)
   then return prior.shop_id; end if;
  raise exception 'Operation key already used' using errcode='23514';
 end if;
 select * into root from public.items r where r.household_id=p_household and r.id=p_list and r.kind='templates'
  and not r.deleted and r.data->'shoppingList'->>'archived' is distinct from 'true';
 select * into source from public.items r where r.household_id=p_household and r.id=p_menu and r.kind='menu' and not r.deleted;
 select * into stock from public.items r where r.household_id=p_household and r.id=p_product and r.kind='homeItems'
  and not r.deleted and not r.private and r.data->'inventory'->>'group'='food'
  and r.data->'inventory'->>'archived' is distinct from 'true';
 if root.id is null or source.id is null or stock.id is null or stock.data->'inventory'->>'unit' is null
  or root.revision is distinct from p_list_revision or source.revision is distinct from p_menu_revision
  or stock.revision is distinct from p_product_revision then
  raise exception 'List, menu or product changed; synchronize and review' using errcode='40001'; end if;
 select l.shop_id into child from public.mp_shopping_links l
 join public.mp_shopping_access_scope s on s.household_id=l.household_id and s.item_id=l.shop_id
 where l.household_id=p_household and l.mode='menu' and l.target_id=p_menu and l.product_id=p_product and s.list_id=p_list;
 if found then return child; end if;
 child:='menu-need:'||gen_random_uuid()::text;
 perform public.mp_sync_items(p_household,jsonb_build_array(jsonb_build_object(
  'id','shop:'||child,'kind','shop','private',false,'deleted',false,'data',jsonb_build_object(
   'id',child,'name',stock.data->>'title','qty',trim_scale(amount/1000000)::text||' '||(stock.data->'inventory'->>'unit'),
   'list','all','shoppingListId',root.data->>'id','cat','food'))));
 insert into public.mp_shopping_links(household_id,shop_id,mode,operation,target_id,quantity,product_id,actor)
 values(p_household,'shop:'||child,'menu',p_operation,p_menu,amount,p_product,actor);
 return 'shop:'||child;
end $$;
revoke all on function public.mp_shopping_menu_need(uuid,text,text,text,uuid,integer,integer,integer,text) from public,anon;
grant execute on function public.mp_shopping_menu_need(uuid,text,text,text,uuid,integer,integer,integer,text) to authenticated;

create or replace function public.mp_shopping_access_preview(p_household uuid,p_list text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
 if not public.is_member(p_household) or not exists(
  select from public.items r where r.household_id=p_household and r.id=p_list and r.kind='templates' and not r.deleted
   and r.owner_id=auth.uid() and not r.private and r.data ? 'shoppingList'
 ) then raise exception 'Only the list owner manages access' using errcode='42501'; end if;
 select jsonb_build_object('items',count(*),
  'receipts',count(*) filter(where r.data ? 'shoppingReceipt'),
  'stockLinks',count(*) filter(where nullif(r.data->>'inventoryId','') is not null or r.data ? 'shoppingPurchase'),
  'financeLinks',count(*) filter(where nullif(r.data->>'txId','') is not null or r.data ? 'shoppingRefund'),
  'menuLinks',count(*) filter(where r.data ? 'mealDemand' or r.data ? 'shoppingSources'),
  'review',md5(coalesce(string_agg(r.id||':'||r.revision::text,',' order by r.id),'')))
 into result from public.items r where r.household_id=p_household and r.kind='shop' and not r.deleted
  and 'templates:'||(r.data->>'shoppingListId')=p_list;
 return result;
end $$;
revoke all on function public.mp_shopping_access_preview(uuid,text) from public,anon;
grant execute on function public.mp_shopping_access_preview(uuid,text) to authenticated;

create or replace function public.mp_shopping_access_apply(p_household uuid,p_list text,p_revision integer,p_roles jsonb,p_review text)
returns void language plpgsql security definer set search_path='' as $$
declare root public.items%rowtype;
begin
 perform from public.households h where h.id=p_household for update;
 perform from public.members m where m.household_id=p_household and m.user_id=auth.uid() for share;
 if not found then raise exception 'Shopping list unavailable' using errcode='42501'; end if;
 if public.mp_shopping_access_preview(p_household,p_list)->>'review' is distinct from p_review then
  raise exception 'Shopping list changed; review access again' using errcode='40001'; end if;
 select * into root from public.items r where r.household_id=p_household and r.id=p_list;
 if root.revision is distinct from p_revision then
  raise exception 'Shopping list changed; review access again' using errcode='40001'; end if;
 if jsonb_typeof(p_roles) is distinct from 'object' then raise exception 'Invalid list roles' using errcode='22023'; end if;
 insert into public.mp_shopping_access_scope(household_id,item_id,list_id) values(p_household,p_list,p_list) on conflict do nothing;
 insert into public.mp_shopping_access_scope(household_id,item_id,list_id)
  select p_household,r.id,p_list from public.items r where r.household_id=p_household and r.kind='shop' and not r.deleted
   and 'templates:'||(r.data->>'shoppingListId')=p_list on conflict do nothing;
 -- The existing ACL wrapper validates the final scope, all existing receipt
 -- lines, reverse references and role membership before the transaction commits.
 perform public.mp_sync_items(p_household,jsonb_build_array(jsonb_build_object(
  'id',root.id,'kind',root.kind,'data',jsonb_set(root.data,'{shoppingList,access}',p_roles),
  'expected',root.revision,'private',false,'deleted',false)));
end $$;
revoke all on function public.mp_shopping_access_apply(uuid,text,integer,jsonb,text) from public,anon;
grant execute on function public.mp_shopping_access_apply(uuid,text,integer,jsonb,text) to authenticated;

create or replace function public.mp_shopping_return_stock(p_household uuid,p_shop text,p_target text,p_operation uuid,
 p_shop_revision integer,p_target_revision integer,p_parts jsonb,p_date date)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); shopping public.items%rowtype; target public.items%rowtype;
 previous public.mp_shopping_links%rowtype; part jsonb; received numeric; returned numeric;
 amount numeric; movements jsonb:='[]'; key text; payload jsonb;
begin
 perform from public.households h where h.id=p_household for update;
 perform from public.members m where m.household_id=p_household and m.user_id=actor for share;
 if not found or not public.mp_exchange_visible(p_household,p_shop) or not public.mp_shopping_access(p_household,p_shop,true)
   or not public.mp_exchange_visible(p_household,p_target) or not exists(
     select from public.mp_shopping_access_scope s where s.household_id=p_household and s.item_id=p_shop)
 then raise exception 'Shopping return unavailable' using errcode='42501'; end if;
 if p_operation is null or p_date is null or jsonb_typeof(p_parts) is distinct from 'array'
  or jsonb_array_length(p_parts) not between 1 and 50
  or (select count(*)<>count(distinct v->>'lot') from jsonb_array_elements(p_parts) v)
 then raise exception 'Select quantities from source lots' using errcode='23514'; end if;
 select * into previous from public.mp_shopping_links l where l.household_id=p_household and l.operation=p_operation;
 if found then
  if previous.mode='return' and previous.shop_id=p_shop and previous.target_id=p_target and previous.actor=actor
   and previous.details=p_parts and previous.recorded_on=p_date then
   return public.mp_shopping_link_summary(p_household,p_shop); end if;
  raise exception 'Operation key already used' using errcode='23514';
 end if;
 select * into shopping from public.items r where r.household_id=p_household and r.id=p_shop and r.kind='shop' and not r.deleted;
 select * into target from public.items r where r.household_id=p_household and r.id=p_target and r.kind='homeItems'
  and not r.deleted and not r.private and r.data ? 'inventory' and r.data->'inventory'->>'archived' is distinct from 'true';
 if shopping.id is null or target.id is null or shopping.revision is distinct from p_shop_revision or target.revision is distinct from p_target_revision
 then raise exception 'Shopping record changed; synchronize and review' using errcode='40001'; end if;
 for part in select value from jsonb_array_elements(p_parts) loop
  key:=part->>'lot';
  if coalesce(part->>'quantity','') !~ '^[1-9][0-9]{0,20}$' then raise exception 'Invalid return quantity' using errcode='23514'; end if;
  amount:=(part->>'quantity')::numeric;
  select l.quantity into received from public.mp_shopping_links l where l.household_id=p_household
    and l.shop_id=p_shop and l.mode='stock' and l.target_id=p_target and l.move_id=key;
  select coalesce(sum((v->>'quantity')::numeric),0) into returned from public.mp_shopping_links l
   cross join lateral jsonb_array_elements(l.details) v
   where l.household_id=p_household and l.shop_id=p_shop and l.mode='return' and v->>'lot'=key;
  if received is null or returned+amount>received then raise exception 'Return exceeds received lot quantity' using errcode='23514'; end if;
  movements:=movements||jsonb_build_array(jsonb_build_object('id',gen_random_uuid()::text,'lot',key,
   'qty',amount::text,'kind','decrease','date',p_date,'actor',actor));
 end loop;
 payload:=jsonb_set(target.data,'{inventory,moves}',coalesce(target.data->'inventory'->'moves','[]')||movements);
 perform public.mp_sync_items(p_household,jsonb_build_array(jsonb_build_object(
  'id',target.id,'kind',target.kind,'data',payload,'expected',target.revision,'private',false,'deleted',false)));
 insert into public.mp_shopping_links(household_id,shop_id,mode,operation,target_id,details,actor,recorded_on)
 values(p_household,p_shop,'return',p_operation,p_target,p_parts,actor,p_date);
 return public.mp_shopping_link_summary(p_household,p_shop);
end $$;
revoke all on function public.mp_shopping_return_stock(uuid,text,text,uuid,integer,integer,jsonb,date) from public,anon;
grant execute on function public.mp_shopping_return_stock(uuid,text,text,uuid,integer,integer,jsonb,date) to authenticated;

commit;
