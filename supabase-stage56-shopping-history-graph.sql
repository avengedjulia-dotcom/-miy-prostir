-- Local review after shopping-history. Existing movement and payment records are read only.
begin;
do $$
begin
 if to_regprocedure('public.mp_shopping_migrate_payment(uuid,text,text,integer,jsonb,text,uuid)') is null then
  raise exception 'Install shopping history first';
 end if;
end $$;
create table if not exists public.mp_shopping_history_runs (
 household_id uuid not null references public.households(id) on delete cascade,
 operation uuid not null, list_id text not null, actor uuid not null, roles jsonb not null,
 links integer not null, primary key(household_id,operation)
);
alter table public.mp_shopping_history_runs enable row level security;
revoke all on public.mp_shopping_history_runs from public,anon,authenticated;

create or replace function public.mp_shopping_history_graph_impl(p_household uuid,p_list text,
 p_revision integer,p_roles jsonb,p_review text,p_operation uuid,p_probe text,p_kind text)
returns integer language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); root public.items%rowtype; item public.items%rowtype;
 target public.items%rowtype; meal public.items%rowtype; previous public.mp_shopping_history_runs%rowtype;
 payload jsonb; demand jsonb; events jsonb; event jsonb; movement jsonb; candidate jsonb;
 changes jsonb:='[]'; links jsonb:='[]'; link jsonb; units text; amount numeric; received numeric; qty_parts text[];
 menu_id text; stock_id text; count_links integer;
begin
 perform from public.households h where h.id=p_household for update;
 perform from public.members m where m.household_id=p_household and m.user_id=actor for share;
 if not found then raise exception 'List unavailable' using errcode='42501'; end if;
 perform public.mp_shopping_access_preview(p_household,p_list);
 select * into root from public.items r where r.household_id=p_household and r.id=p_list;
 select * into previous from public.mp_shopping_history_runs r where r.household_id=p_household and r.operation=p_operation;
 if found then
  if previous.list_id=p_list and previous.actor=actor and previous.roles=p_roles
   and root.data->'shoppingList'->'access'=p_roles then return previous.links; end if;
  raise exception 'Operation key already used or permissions changed' using errcode='40001';
 end if;
 if p_operation is null or root.revision is distinct from p_revision
  or public.mp_shopping_access_preview(p_household,p_list)->>'review' is distinct from p_review then
  raise exception 'Historical list changed' using errcode='40001'; end if;

 for item in select r.* from public.items r where r.household_id=p_household and r.kind='shop'
  and not r.deleted and r.data->>'shoppingListId'=root.data->>'id' and (p_probe is null or r.id=p_probe) order by r.id
 loop
  payload:=item.data;
  if p_probe is not null then
   if p_kind<>'payment' then payload:=payload-'txId'; end if;
   if p_kind<>'stock' and p_kind<>'menu' then
    payload:=payload-array['inventoryId','mealDemand','shoppingSources','shoppingPurchase','shoppingReceipts'];
   end if;
   if p_kind<>'legacy' then payload:=payload-array['shoppingRefund','shoppingExchange','shoppingLegacyReturns']; end if;
  end if;
  demand:=payload->'mealDemand';
  stock_id:='homeItems:'||nullif(payload->>'inventoryId','');
  if payload ?| array['shoppingRefund','shoppingExchange','shoppingLegacyReturns'] then
   raise exception 'Historic return or exchange requires reconciliation' using errcode='23514'; end if;

  if nullif(payload->>'txId','') is not null then
   select * into target from public.items r where r.household_id=p_household and r.id='finTx:'||(payload->>'txId')
    and r.kind='finTx' and r.owner_id=actor and r.private and not r.deleted;
   if target.id is null then raise exception 'Personal payment unavailable' using errcode='42501'; end if;
   if not payload ? 'shoppingReceipt' or item.owner_id<>actor
    or target.data->>'type' is distinct from 'expense' or coalesce(target.data->>'status','posted')<>'posted'
    or target.data->>'amount' is distinct from payload->'shoppingReceipt'->>'total'
    or target.data->>'cur' is distinct from payload->'shoppingReceipt'->>'currency'
    or target.data ? 'shoppingPrivateReceipt' or coalesce(target.data->'shopIds','[]')<>'[]'
    or not exists(select from public.items a where a.household_id=p_household
     and a.id='finAccounts:'||(target.data->>'accId') and a.private and a.owner_id=actor and not a.deleted)
    or exists(select from public.mp_shopping_links l where l.household_id=p_household and l.mode='payment' and l.target_id=target.id)
   then
    raise exception 'Historical payment requires reconciliation' using errcode='23514'; end if;
   links:=links||jsonb_build_array(jsonb_build_object('mode','payment','source',item.id,'target',target.id,'revision',target.revision));
   payload:=payload-'txId';
  end if;

  if stock_id is not null or demand is not null or payload ?| array['shoppingPurchase','shoppingReceipts','shoppingSources'] then
   select * into target from public.items r where r.household_id=p_household and r.id=stock_id
    and r.kind='homeItems' and not r.private and not r.deleted;
   if not public.mp_exchange_visible(p_household,stock_id) and exists(
    select from public.items r where r.household_id=p_household and r.id=stock_id and not r.deleted)
   then raise exception 'Stock source unavailable' using errcode='42501'; end if;
   units:=target.data->'inventory'->>'unit';
   qty_parts:=regexp_match(coalesce(payload->>'qty',''),'^([0-9]{1,12})(?:[.,]([0-9]{1,6}))? (.+)$');
   if item.private or item.owner_id<>actor or units is null or qty_parts is null or qty_parts[3]<>units
    or not public.mp_exchange_visible(p_household,stock_id) then
    raise exception 'Historical product or quantity requires reconciliation' using errcode='23514'; end if;
   amount:=qty_parts[1]::numeric*1000000+rpad(coalesce(qty_parts[2],''),6,'0')::numeric;
   if amount<=0 then raise exception 'Invalid historical quantity' using errcode='23514'; end if;
   if demand is not null then
    if payload->>'list' not in ('all','trip') or demand->>'source' is distinct from 'meal-plan'
     or demand->>'productId' is distinct from payload->>'inventoryId' or demand->>'unit' is distinct from units
     or demand->>'amount' is distinct from amount::text or payload->>'inventoryNeed' is distinct from amount::text
     or jsonb_typeof(demand->'dishIds') is distinct from 'array'
     or jsonb_array_length(demand->'dishIds')<>1 or nullif(demand->>'key','') is null
     or (payload ? 'shoppingSources' and payload->'shoppingSources' is distinct from jsonb_build_object(demand->>'key',demand))
     or payload ?| array['shoppingPurchase','shoppingReceipts','shoppingReceiptId']
    then raise exception 'Historical menu needs exact single-source reconciliation' using errcode='23514'; end if;
    menu_id:='menu:'||(demand->'dishIds'->>0);
    select * into meal from public.items r where r.household_id=p_household and r.id=menu_id and r.kind='menu' and not r.deleted;
    if meal.id is not null and (not public.mp_exchange_visible(p_household,menu_id)
     or not public.mp_exchange_visible(p_household,'recipes:'||(meal.data->>'recipeId')))
    then raise exception 'Menu or recipe unavailable' using errcode='42501'; end if;
    if meal.id is null
     or meal.data->>'date' is distinct from demand->>'firstUse'
     or coalesce(meal.data->'mealPlan'->>'status','') not in ('planned','partial')
     or not public.mp_exchange_visible(p_household,'recipes:'||(meal.data->>'recipeId'))
     or not exists(select from public.items recipe where recipe.household_id=p_household
      and recipe.id='recipes:'||(meal.data->>'recipeId') and not recipe.deleted
      and recipe.data->'book'->'ingredients' @> jsonb_build_array(jsonb_build_object('productId',payload->>'inventoryId')))
     or exists(select from public.mp_shopping_links l where l.household_id=p_household and l.mode='menu'
      and l.target_id=menu_id and l.product_id=stock_id)
     or links @> jsonb_build_array(jsonb_build_object('mode','menu','target',menu_id,'product',stock_id))
    then raise exception 'Historical menu source is missing, changed or already linked' using errcode='23514'; end if;
    links:=links||jsonb_build_array(jsonb_build_object('mode','menu','source',item.id,'target',menu_id,
     'product',stock_id,'quantity',amount,'unit',units));
   else
    if item.private or payload->>'list' is distinct from 'bought' or payload ?| array['shoppingSources','shoppingPurchase','shoppingReceipts'] then
     raise exception 'Historical stock link needs neutral confirmed receipt events' using errcode='23514'; end if;
    select jsonb_agg(jsonb_build_object('id',e->>'id','lot',e->>'id','quantity',
     trim_scale((e->>'amount')::numeric*1000000)::text,'actor',e->>'actor') order by e->>'id') into events
    from jsonb_array_elements(payload->'shoppingEvents') e
    where e->>'productId'=payload->>'inventoryId' and e->>'unit'=units
     and coalesce(e->>'amount','') ~ '^[0-9]{1,12}(\.[0-9]{1,6})?$';
    if jsonb_typeof(events) is distinct from 'array' or jsonb_array_length(events) not between 1 and 50 then
     raise exception 'Historical stock link lacks stable receipt events' using errcode='23514'; end if;
    received:=0;
    for event in select value from jsonb_array_elements(events) loop
     movement:=null;
     for candidate in select value from jsonb_array_elements(target.data->'inventory'->'moves') loop
      if candidate->>'id'=event->>'id' then movement:=candidate; exit; end if;
     end loop;
     if movement is null or movement->>'kind' is distinct from 'receive'
      or nullif(event->>'lot','') is null or movement->>'lot' is distinct from event->>'lot'
      or movement->>'id' is distinct from movement->>'lot'
      or coalesce(event->>'quantity','') !~ '^[1-9][0-9]{0,20}$'
      or movement->>'qty' is distinct from event->>'quantity'
      or movement->>'actor' is distinct from event->>'actor'
      or event->>'actor' is distinct from actor::text
      or nullif(movement->'meta'->>'shop','') is not null
      or exists(select from public.mp_shopping_links l where l.household_id=p_household and l.mode='stock'
       and l.target_id=stock_id and l.move_id=movement->>'id')
      or links @> jsonb_build_array(jsonb_build_object('mode','stock','target',stock_id,'move',movement->>'id'))
     then raise exception 'Historical receipt event does not prove the stock movement' using errcode='23514'; end if;
     received:=received+(event->>'quantity')::numeric;
     links:=links||jsonb_build_array(jsonb_build_object('mode','stock','source',item.id,'target',stock_id,
      'move',movement->>'id','quantity',event->>'quantity','date',movement->>'date','unit',units));
    end loop;
    if received>amount then raise exception 'Historical receipts exceed purchase quantity' using errcode='23514'; end if;
   end if;
   payload:=payload-array['inventoryId','inventoryNeed','mealDemand','shoppingSources','shoppingPurchase','shoppingReceipts'];
  end if;
  if payload is distinct from item.data then
   changes:=changes||jsonb_build_array(jsonb_build_object('id',item.id,'kind','shop','data',payload,
    'expected',item.revision,'private',item.private,'deleted',false));
  end if;
 end loop;

 if p_probe is not null then return jsonb_array_length(links); end if;
 if jsonb_array_length(changes)>0 then perform public.mp_sync_items(p_household,changes); end if;
 -- Existing list validation rejects all still-unresolved outgoing and reverse references.
 perform public.mp_shopping_access_apply(p_household,p_list,p_revision,p_roles,
  public.mp_shopping_access_preview(p_household,p_list)->>'review');
 for link in select value from jsonb_array_elements(links) loop
  if link->>'mode'='payment' then
   select * into item from public.items r where r.household_id=p_household and r.id=link->>'source';
   perform public.mp_shopping_link_commit(p_household,item.id,'payment',link->>'target',gen_random_uuid(),
    item.revision,(link->>'revision')::integer,null,null);
  else
   insert into public.mp_shopping_links(household_id,shop_id,mode,operation,target_id,quantity,unit,actor,recorded_on,product_id,move_id)
   values(p_household,link->>'source',link->>'mode',gen_random_uuid(),link->>'target',(link->>'quantity')::numeric,
    link->>'unit',actor,coalesce((link->>'date')::date,current_date),link->>'product',link->>'move');
  end if;
 end loop;
 count_links:=jsonb_array_length(links);
 insert into public.mp_shopping_history_runs values(p_household,p_operation,p_list,actor,p_roles,count_links);
 return count_links;
end $$;
revoke all on function public.mp_shopping_history_graph_impl(uuid,text,integer,jsonb,text,uuid,text,text) from public,anon,authenticated;

create or replace function public.mp_shopping_history_graph(p_household uuid,p_list text,
 p_revision integer,p_roles jsonb,p_review text,p_operation uuid)
returns integer language sql security definer set search_path='' as $$
 select public.mp_shopping_history_graph_impl(p_household,p_list,p_revision,p_roles,p_review,p_operation,null,null);
$$;
revoke all on function public.mp_shopping_history_graph(uuid,text,integer,jsonb,text,uuid) from public,anon;
grant execute on function public.mp_shopping_history_graph(uuid,text,integer,jsonb,text,uuid) to authenticated;
commit;
