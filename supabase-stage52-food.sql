-- Review only. Apply after the stage 5.1 migration in an isolated database.
begin;
create or replace function public.mp_inventory_validate(p_item jsonb)
returns void
language plpgsql immutable set search_path='' as $$
declare
 lots jsonb:='{}'; holds jsonb:='{}'; seen jsonb:='{}';
 m jsonb; lot jsonb; hold jsonb; id text; batch text; mode text; target text; reserve_id text;
 q numeric; actual numeric; reserved numeric; food_data jsonb; prior_food jsonb; action text; state text; date_key text; day text; allowed text[];
begin
 if jsonb_typeof(p_item) is distinct from 'object'
  or length(coalesce(btrim(p_item->>'unit'),'')) not between 1 and 40 or p_item->>'unit'='упак.'
  or jsonb_typeof(p_item->'moves') is distinct from 'array' then
  raise exception 'Invalid inventory journal' using errcode='23514';
 end if;
 for m in select value from jsonb_array_elements(p_item->'moves') loop
  id:=nullif(m->>'id',''); batch:=nullif(m->>'lot',''); mode:=m->>'kind'; target:=nullif(m->>'to','');
  if id is null or batch is null or length(id)>512 or length(batch)>512 or seen ? id
   or coalesce(m->>'qty','') !~ '^(0|[1-9][0-9]{0,20})$' or coalesce(m->>'date','') !~ '^\d{4}-\d\d-\d\d$' then
   raise exception 'Invalid inventory movement' using errcode='23514';
  end if;
  perform (m->>'date')::date;
  seen:=seen||jsonb_build_object(id,true);
  q:=(m->>'qty')::numeric;
  if q=0 and mode is distinct from 'foodUpdate' then
   raise exception 'Zero inventory quantity' using errcode='23514';
  end if;
  food_data:=m->'meta'->'food';
  if mode in ('foodUpdate','foodSplit') or food_data is not null then
   if p_item->>'group' is distinct from 'food' or jsonb_typeof(food_data) is distinct from 'object'
    or coalesce(food_data->>'state','sealed') not in ('sealed','open','frozen','thawing','thawed')
    or coalesce(food_data->>'mark','unknown') not in ('use','best','unknown') then
    raise exception 'Invalid food batch metadata' using errcode='23514';
   end if;
   foreach date_key in array array['made','packed','opened','prepared','frozen','lastFrozen','thawStart','thawed',
    'openUntil','cookedUntil','frozenUntil','thawedUntil','reviewUntil'] loop
    day:=nullif(food_data->>date_key,'');
    if day is not null then
     if day !~ '^\d{4}-\d\d-\d\d$' then raise exception 'Invalid food date' using errcode='23514'; end if;
     perform day::date;
    end if;
   end loop;
   if nullif(food_data->>'openUntil','')<nullif(food_data->>'opened','')
    or nullif(food_data->>'cookedUntil','')<nullif(food_data->>'prepared','')
    or nullif(food_data->>'frozenUntil','')<nullif(food_data->>'frozen','')
    or nullif(food_data->>'thawStart','')<nullif(food_data->>'frozen','')
    or nullif(food_data->>'thawed','')<nullif(food_data->>'thawStart','')
    or nullif(food_data->>'thawedUntil','')<nullif(food_data->>'thawed','') then
    raise exception 'Inconsistent food dates' using errcode='23514';
   end if;
  end if;
  if m ? 'foodReason' and (p_item->>'group' is distinct from 'food' or mode is distinct from 'discard'
   or coalesce(length(m->>'foodReason'),0) not between 1 and 120) then
   raise exception 'Invalid food waste reason' using errcode='23514';
  end if;
  lot:=lots->batch;
  if mode in ('opening','receive','return') then
   if lot is not null or jsonb_typeof(m->'meta') is distinct from 'object' then
    raise exception 'Invalid receipt batch' using errcode='23514';
   end if;
   lot:=jsonb_build_object('actual',0,'reserved',0,'place',coalesce(m->'meta'->>'place',''),'food',coalesce(food_data,case when nullif(m->'meta'->>'opened','') is not null then
     jsonb_build_object('opened',m->'meta'->>'opened','state','open') else '{}'::jsonb end));
  end if;
  if lot is null then raise exception 'Unknown inventory batch' using errcode='23514'; end if;
  actual:=(lot->>'actual')::numeric; reserved:=(lot->>'reserved')::numeric;
  if mode in ('foodUpdate','foodSplit') then
   prior_food:=coalesce(lot->'food','{}');
   action:=m->>'foodAction'; state:=coalesce(prior_food->>'state','sealed');
   allowed:=case action
    when 'open' then array['state','opened','openUntil','time']
    when 'freeze' then array['state','frozen','lastFrozen','frozenUntil','review']
    when 'start' then array['state','thawStart','thawed','thawedUntil','frozenUntil']
    when 'finish' then array['state','thawed','thawedUntil']
    when 'review' then array['reviewUntil','priority','review']
    when 'portion' then array[]::text[]
   end;
   if actual<=0 or allowed is null or (food_data-allowed) is distinct from (prior_food-allowed)
    or prior_food ? 'frozen' and food_data->>'frozen' is distinct from prior_food->>'frozen'
    or action='open' and (state<>'sealed' or food_data->>'state' is distinct from 'open' or food_data->>'opened' is distinct from m->>'date')
    or action='freeze' and (state in ('frozen','thawing') or food_data->>'state' is distinct from 'frozen' or food_data->>'lastFrozen' is distinct from m->>'date')
    or action='start' and (state<>'frozen' or food_data->>'state' is distinct from 'thawing' or food_data->>'thawStart' is distinct from m->>'date')
    or action='finish' and (state<>'thawing' or food_data->>'state' is distinct from 'thawed' or food_data->>'thawed' is distinct from m->>'date') then
    raise exception 'Invalid food batch transition or provenance' using errcode='23514';
   end if;
  end if;
  if mode='foodUpdate' then
   if q<>0 or coalesce(m->>'foodAction','') not in ('review','start','finish') then
    raise exception 'Invalid food batch update' using errcode='23514';
   end if;
   lot:=lot||jsonb_build_object('food',food_data);
  elsif mode in ('opening','receive','return','increase') then
   actual:=actual+q;
  elsif mode in ('use','discard','decrease','transfer','foodSplit','reserve') then
   if q>actual-reserved then raise exception 'Insufficient available inventory' using errcode='23514'; end if;
   if mode='reserve' then
    reserved:=reserved+q;
    holds:=holds||jsonb_build_object(id,jsonb_build_object('lot',batch,'qty',q));
   else
    actual:=actual-q;
    if mode='foodSplit' then
     if target is null or length(target)>512 or batch=target or lots ? target or
      coalesce(m->>'foodAction','') not in ('open','freeze','portion','start') then
      raise exception 'Invalid food batch split' using errcode='23514';
     end if;
     lots:=lots||jsonb_build_object(target,jsonb_build_object('actual',q,'reserved',0,'place',m->'meta'->>'place','food',food_data));
    elsif mode='transfer' then
     if target is null or length(target)>512 or batch=target or lots ? target or
      nullif(m->'meta'->>'place','') is null or m->'meta'->>'place'=lot->>'place' then
      raise exception 'Invalid inventory transfer' using errcode='23514';
     end if;
     lots:=lots||jsonb_build_object(target,jsonb_build_object('actual',q,'reserved',0,'place',m->'meta'->>'place','food',lot->'food'));
    end if;
   end if;
  elsif mode in ('release','consume') then
   reserve_id:=m->>'reserve';hold:=holds->reserve_id;
   if hold is null or hold->>'lot'<>batch or q>(hold->>'qty')::numeric then
    raise exception 'Invalid inventory reservation' using errcode='23514';
   end if;
   holds:=holds||jsonb_build_object(reserve_id,hold||jsonb_build_object('qty',(hold->>'qty')::numeric-q));
   reserved:=reserved-q;
   if mode='consume' then actual:=actual-q; end if;
  else
   raise exception 'Unknown inventory movement' using errcode='23514';
  end if;
  lots:=lots||jsonb_build_object(batch,lot||jsonb_build_object('actual',actual,'reserved',reserved));
 end loop;
end $$;
revoke all on function public.mp_inventory_validate(jsonb) from public,anon,authenticated;

do $$
begin
 if to_regprocedure('public.mp_sync_items_v51(uuid,jsonb)') is null then
  alter function public.mp_sync_items(uuid,jsonb) rename to mp_sync_items_v51;
 end if;
end $$;
revoke all on function public.mp_sync_items_v51(uuid,jsonb) from public,anon,authenticated;

create or replace function public.mp_sync_items(p_household uuid,p_changes jsonb)
returns table(id text,revision integer,deleted boolean,private boolean)
language plpgsql security definer set search_path='' as $$
begin
 return query select r.* from public.mp_sync_items_v51(p_household,p_changes) r;
 if exists(
  select 1 from public.items src left join public.items recipe
   on recipe.household_id=src.household_id and recipe.kind='recipes'
   and recipe.id='recipes:'||(src.data->'inventory'->'food'->>'recipe') and not recipe.deleted
  where src.household_id=p_household and not src.deleted and nullif(src.data->'inventory'->'food'->>'recipe','') is not null
   and (recipe.id is null or recipe.private and (not src.private or src.owner_id<>recipe.owner_id))
 ) then raise exception 'Invalid food recipe link' using errcode='23514'; end if;
 if exists(
  select 1 from public.items src left join public.items stock
   on stock.household_id=src.household_id and stock.kind='homeItems'
   and stock.id='homeItems:'||(src.data->>'foodStockId') and not stock.deleted
  where src.household_id=p_household and not src.deleted and src.kind='events' and src.data ? 'foodStockId'
   and (stock.id is null or stock.data->'inventory'->>'group' is distinct from 'food'
    or stock.private<>src.private or stock.private and stock.owner_id<>src.owner_id
    or not exists(select 1 from jsonb_array_elements(stock.data->'inventory'->'moves') m
     where (m->>'kind' in ('receive','return','opening') and m->>'lot'=src.data->>'foodLotId')
      or (m->>'kind' in ('transfer','foodSplit') and m->>'to'=src.data->>'foodLotId')))
 ) then raise exception 'Invalid food calendar link' using errcode='23514'; end if;
end $$;
revoke all on function public.mp_sync_items(uuid,jsonb) from public,anon;
grant execute on function public.mp_sync_items(uuid,jsonb) to authenticated;
commit;
