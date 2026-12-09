-- Local review. Apply after shopping-final.
begin;
do $$
begin
 if to_regprocedure('public.mp_protected_menu_status(uuid,text,text)') is null then
  raise exception 'Install protected shopping final first';
 end if;
 if to_regprocedure('public.mp_protected_exchange_v56_prior(uuid,text,uuid,text,integer,text,integer,text,text)') is null then
  alter function public.mp_protected_exchange(uuid,text,uuid,text,integer,text,integer,text,text)
   rename to mp_protected_exchange_v56_prior;
 end if;
end $$;
revoke all on function public.mp_protected_exchange_v56_prior(uuid,text,uuid,text,integer,text,integer,text,text) from public,anon,authenticated;
alter table public.mp_protected_exchanges drop constraint if exists mp_protected_exchanges_adjustment_check;

create or replace function public.mp_protected_exchange(p_household uuid,p_source text,p_exchange uuid,p_action text,
 p_source_revision integer,p_target text default null,p_target_revision integer default null,p_quantity text default null,p_price text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare x public.mp_protected_exchanges%rowtype; source public.items%rowtype; payment public.items%rowtype; original_price numeric;
begin
 perform from public.households h where h.id=p_household for update;
 perform from public.members m where m.household_id=p_household and m.user_id=auth.uid() for share;
 if not found or not public.mp_shopping_access(p_household,p_source,true) then
  raise exception 'Protected exchange unavailable' using errcode='42501';
 end if;
 perform public.mp_shopping_link_summary(p_household,p_source);
 select * into x from public.mp_protected_exchanges e where e.household_id=p_household and e.id=p_exchange;
 if x.id is not null and x.source_id<>p_source then raise exception 'Exchange unavailable' using errcode='42501'; end if;
 select * into source from public.items r where r.household_id=p_household and r.id=p_source;
 original_price:=(source.data->'shoppingReceipt'->>'total')::numeric;
 if p_action='start' and coalesce(p_price,'') ~ '^[0-9]{1,16}$' and p_price::numeric<original_price then
  if x.id is not null then
   if x.started_by<>auth.uid() or x.product_id is distinct from p_target or x.quantity::text is distinct from p_quantity
    or x.adjustment is distinct from p_price::numeric-original_price or not public.mp_exchange_visible(p_household,p_target)
   then raise exception 'Exchange key already used' using errcode='23514'; end if;
  else
   perform public.mp_protected_exchange_v56_prior(p_household,p_source,p_exchange,'start',p_source_revision,
     p_target,p_target_revision,p_quantity,original_price::text);
   update public.mp_protected_exchanges set adjustment=p_price::numeric-original_price
    where household_id=p_household and id=p_exchange;
  end if;
  return public.mp_protected_exchange_summary(p_household,p_source);
 end if;
 if p_action='payment' and x.adjustment<0 then
  if x.started_by<>auth.uid() or not public.mp_exchange_visible(p_household,p_target) then
   raise exception 'Refund operation unavailable' using errcode='42501';
  end if;
  if x.payment_id=p_target then return public.mp_protected_exchange_summary(p_household,p_source); end if;
  select * into payment from public.items r where r.household_id=p_household and r.id=p_target and r.kind='finTx' and not r.deleted;
  if source.revision is distinct from p_source_revision or payment.revision is distinct from p_target_revision then
   raise exception 'Source changed' using errcode='40001'; end if;
  if x.payment_id is not null or payment.id is null or not payment.private or payment.owner_id<>auth.uid()
   or payment.data->>'type' is distinct from 'refund' or coalesce(payment.data->>'status','posted')<>'posted'
   or payment.data->>'amount' is distinct from (-x.adjustment)::text or payment.data->>'cur' is distinct from x.currency
   or not exists(select from public.mp_shopping_links l where l.household_id=p_household and l.shop_id=p_source
    and l.mode='payment' and l.target_id='finTx:'||(payment.data->>'refundOf'))
   or exists(select from public.mp_shopping_links l where l.household_id=p_household and l.target_id=payment.id and l.mode='refund')
   then raise exception 'Choose the posted personal refund for the original expense' using errcode='23514'; end if;
  update public.mp_protected_exchanges set payment_id=payment.id where household_id=p_household and id=p_exchange;
  return public.mp_protected_exchange_summary(p_household,p_source);
 end if;
 return public.mp_protected_exchange_v56_prior(p_household,p_source,p_exchange,p_action,p_source_revision,
  p_target,p_target_revision,p_quantity,p_price);
end $$;
revoke all on function public.mp_protected_exchange(uuid,text,uuid,text,integer,text,integer,text,text) from public,anon;
grant execute on function public.mp_protected_exchange(uuid,text,uuid,text,integer,text,integer,text,text) to authenticated;

create or replace function public.mp_exchange_refund_guard()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if old.kind='finTx' and (new.deleted or new.data->>'refundOf' is distinct from old.data->>'refundOf'
   or coalesce(new.data->>'status','posted')<>'posted')
 and exists(select from public.mp_protected_exchanges e where e.household_id=old.household_id
   and e.payment_id=old.id and e.adjustment<0) then
  raise exception 'Refund already confirms an exchange' using errcode='23514';
 end if;
 return new;
end $$;
revoke all on function public.mp_exchange_refund_guard() from public,anon,authenticated;
drop trigger if exists mp_exchange_refund_guard on public.items;
create trigger mp_exchange_refund_guard before update on public.items
 for each row execute function public.mp_exchange_refund_guard();

create table if not exists public.mp_menu_need_adjustments (
 household_id uuid not null references public.households(id) on delete cascade,
 operation uuid not null, shop_id text not null, actor uuid not null,
 shortage numeric(21,0) not null, previous_qty text not null, result_qty text not null,
 recorded_at timestamptz not null default statement_timestamp(),
 primary key(household_id,operation)
);
alter table public.mp_menu_need_adjustments enable row level security;
revoke all on public.mp_menu_need_adjustments from public,anon,authenticated;

-- Only acquired quantities that have not entered stock can offset a shortage
-- computed from current inventory. Stocked quantities already affect that forecast.
create or replace function public.mp_protected_unstocked_need(p_household uuid,p_shop text)
returns numeric language sql stable security definer set search_path='' as $$
 select coalesce(sum(greatest(a.quantity-coalesce((select sum(b.quantity) from public.mp_shopping_links b
   where b.household_id=a.household_id and b.shop_id=a.shop_id and b.mode='stock'),0),0)),0)
 from public.mp_shopping_links a where a.household_id=p_household and a.target_id=p_shop and a.mode='acquire';
$$;
revoke all on function public.mp_protected_unstocked_need(uuid,text) from public,anon,authenticated;

create or replace function public.mp_protected_menu_review(p_household uuid,p_list text,p_menu text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
 perform public.mp_protected_menu_status(p_household,p_list,p_menu);
 select coalesce(jsonb_agg(jsonb_build_object('product',l.product_id,'planned',r.data->>'qty','revision',r.revision,
  'unstocked',public.mp_protected_unstocked_need(p_household,r.id)::text)),'[]') into result
 from public.mp_shopping_links l join public.items r on r.household_id=l.household_id and r.id=l.shop_id and not r.deleted
 join public.mp_shopping_access_scope s on s.household_id=l.household_id and s.item_id=l.shop_id and s.list_id=p_list
 where l.household_id=p_household and l.mode='menu' and l.target_id=p_menu
  and public.mp_exchange_visible(p_household,l.product_id) and public.mp_exchange_visible(p_household,l.shop_id);
 return result;
end $$;
revoke all on function public.mp_protected_menu_review(uuid,text,text) from public,anon;
grant execute on function public.mp_protected_menu_review(uuid,text,text) to authenticated;

create or replace function public.mp_reconcile_protected_need(p_household uuid,p_list text,p_menu text,p_product text,
 p_operation uuid,p_menu_revision integer,p_product_revision integer,p_need_revision integer,p_shortage text)
returns text language plpgsql security definer set search_path='' as $$
declare need public.items%rowtype; prior public.mp_menu_need_adjustments%rowtype; updated_qty text; unit text; amount numeric;
begin
 perform from public.households h where h.id=p_household for update;
 perform from public.members m where m.household_id=p_household and m.user_id=auth.uid() for share;
 if not found or not public.mp_shopping_access(p_household,p_list,true) or not public.mp_exchange_visible(p_household,p_product) then
  raise exception 'Need unavailable' using errcode='42501';
 end if;
 perform public.mp_protected_menu_status(p_household,p_list,p_menu);
 select r.* into need from public.mp_shopping_links l
 join public.items r on r.household_id=l.household_id and r.id=l.shop_id and not r.deleted
 join public.mp_shopping_access_scope s on s.household_id=l.household_id and s.item_id=l.shop_id and s.list_id=p_list
 where l.household_id=p_household and l.mode='menu' and l.target_id=p_menu and l.product_id=p_product;
 if need.id is null or not public.mp_shopping_access(p_household,need.id,true) or p_operation is null
  or coalesce(p_shortage,'') !~ '^(0|[1-9][0-9]{0,20})$' then raise exception 'Need unavailable' using errcode='23514'; end if;
 select * into prior from public.mp_menu_need_adjustments j where j.household_id=p_household and j.operation=p_operation;
 if found then
  if prior.shop_id<>need.id or prior.actor<>auth.uid() or prior.shortage<>p_shortage::numeric then
   raise exception 'Operation key already used' using errcode='23514';
  end if;
  return prior.result_qty;
 end if;
 select r.data->'inventory'->>'unit' into unit from public.items r
 where r.household_id=p_household and r.id=p_product and r.kind='homeItems' and r.revision=p_product_revision
 and not r.deleted and r.data->'inventory'->>'archived' is distinct from 'true';
 if unit is null or need.revision is distinct from p_need_revision or not exists(
  select from public.items r where r.household_id=p_household and r.id=p_menu and r.kind='menu' and r.revision=p_menu_revision and not r.deleted)
 then raise exception 'Need changed; calculate again' using errcode='40001'; end if;
 if need.data ? 'shoppingReceiptId' or need.data->>'list'='bought' and coalesce(need.data->>'qty','') not like '0 %' then
  raise exception 'Confirm this historic purchase manually' using errcode='23514'; end if;
 amount:=greatest(p_shortage::numeric-public.mp_protected_unstocked_need(p_household,need.id),0);
 updated_qty:=trim_scale(amount/1000000)::text||' '||unit;
 perform public.mp_sync_items(p_household,jsonb_build_array(jsonb_build_object('id',need.id,'kind','shop',
  'data',need.data||jsonb_build_object('qty',updated_qty,'list',case when amount=0 then 'bought' else 'all' end),
  'expected',need.revision,'private',need.private,'deleted',false)));
 insert into public.mp_menu_need_adjustments(household_id,operation,shop_id,actor,shortage,previous_qty,result_qty)
 values(p_household,p_operation,need.id,auth.uid(),p_shortage::numeric,need.data->>'qty',updated_qty);
 return updated_qty;
end $$;
revoke all on function public.mp_reconcile_protected_need(uuid,text,text,text,uuid,integer,integer,integer,text) from public,anon;
grant execute on function public.mp_reconcile_protected_need(uuid,text,text,text,uuid,integer,integer,integer,text) to authenticated;
-- Report only counts of data already associated with the owner's own list.
-- The original apply transaction still enforces reverse references atomically.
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
  'unstableItems',count(*) filter(where nullif(r.data->>'id','') is null or r.id is distinct from 'shop:'||(r.data->>'id')),
  'legacyReturnLinks',count(*) filter(where r.data ? 'shoppingLegacyReturns'),
  'legacyExchangeLinks',count(*) filter(where r.data ? 'shoppingExchange'),
  'budgetLink',exists(select from public.items root where root.household_id=p_household and root.id=p_list
    and nullif(root.data->'shoppingList'->>'budgetId','') is not null),
  'review',md5(coalesce(string_agg(r.id||':'||r.revision::text,',' order by r.id),'')))
 into result from public.items r where r.household_id=p_household and r.kind='shop' and not r.deleted
  and 'templates:'||(r.data->>'shoppingListId')=p_list;
 return result;
end $$;
revoke all on function public.mp_shopping_access_preview(uuid,text) from public,anon;
grant execute on function public.mp_shopping_access_preview(uuid,text) to authenticated;

create or replace function public.mp_shopping_access_apply(p_household uuid,p_list text,p_revision integer,p_roles jsonb,p_review text)
returns void language plpgsql security definer set search_path='' as $$
declare root public.items%rowtype; review jsonb;
begin
 perform from public.households h where h.id=p_household for update;
 perform from public.members m where m.household_id=p_household and m.user_id=auth.uid() for share;
 if not found then raise exception 'Shopping list unavailable' using errcode='42501'; end if;
 review:=public.mp_shopping_access_preview(p_household,p_list);
 if review->>'review' is distinct from p_review then
  raise exception 'Shopping list changed; review access again' using errcode='40001'; end if;
 select * into root from public.items r where r.household_id=p_household and r.id=p_list;
 if root.revision is distinct from p_revision then
  raise exception 'Shopping list changed; review access again' using errcode='40001'; end if;
 if (review->>'unstableItems')::integer>0 and not exists(select from public.mp_shopping_access_scope s
  where s.household_id=p_household and s.item_id=p_list and s.list_id=p_list) then
  raise exception 'Historical shopping items lack stable IDs' using errcode='23514';
 end if;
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

commit;
