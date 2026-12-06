-- Review only. Apply after the stage 4.8 RPC in an isolated test database.
begin;
do $$
begin
 if to_regprocedure('public.mp_sync_items_v48(uuid,jsonb)') is null then
  alter function public.mp_sync_items(uuid,jsonb) rename to mp_sync_items_v48;
 end if;
end $$;
revoke all on function public.mp_sync_items_v48(uuid,jsonb) from public,anon,authenticated;

create or replace function public.mp_inventory_validate(p_item jsonb)
returns void
language plpgsql immutable set search_path='' as $$
declare
 lots jsonb:='{}'; holds jsonb:='{}'; seen jsonb:='{}';
 m jsonb; lot jsonb; hold jsonb; id text; batch text; mode text; target text; reserve_id text;
 q numeric; actual numeric; reserved numeric;
begin
 if jsonb_typeof(p_item) is distinct from 'object'
  or length(coalesce(btrim(p_item->>'unit'),'')) not between 1 and 40 or p_item->>'unit'='упак.'
  or jsonb_typeof(p_item->'moves') is distinct from 'array' then
  raise exception 'Invalid inventory journal' using errcode='23514';
 end if;
 for m in select value from jsonb_array_elements(p_item->'moves') loop
  id:=nullif(m->>'id',''); batch:=nullif(m->>'lot',''); mode:=m->>'kind'; target:=nullif(m->>'to','');
  if id is null or batch is null or length(id)>512 or length(batch)>512 or seen ? id
   or coalesce(m->>'qty','') !~ '^[1-9][0-9]{0,20}$' or coalesce(m->>'date','') !~ '^\d{4}-\d\d-\d\d$' then
   raise exception 'Invalid inventory movement' using errcode='23514';
  end if;
  perform (m->>'date')::date;
  seen:=seen||jsonb_build_object(id,true);
  q:=(m->>'qty')::numeric;
  lot:=lots->batch;
  if mode in ('opening','receive','return') then
   if lot is not null or jsonb_typeof(m->'meta') is distinct from 'object' then
    raise exception 'Invalid receipt batch' using errcode='23514';
   end if;
   lot:=jsonb_build_object('actual',0,'reserved',0,'place',coalesce(m->'meta'->>'place',''));
  end if;
  if lot is null then raise exception 'Unknown inventory batch' using errcode='23514'; end if;
  actual:=(lot->>'actual')::numeric; reserved:=(lot->>'reserved')::numeric;
  if mode in ('opening','receive','return','increase') then
   actual:=actual+q;
  elsif mode in ('use','discard','decrease','transfer','reserve') then
   if q>actual-reserved then raise exception 'Insufficient available inventory' using errcode='23514'; end if;
   if mode='reserve' then
    reserved:=reserved+q;
    holds:=holds||jsonb_build_object(id,jsonb_build_object('lot',batch,'qty',q));
   else
    actual:=actual-q;
    if mode='transfer' then
     if target is null or length(target)>512 or batch=target or lots ? target or
      nullif(m->'meta'->>'place','') is null or m->'meta'->>'place'=lot->>'place' then
      raise exception 'Invalid inventory transfer' using errcode='23514';
     end if;
     lots:=lots||jsonb_build_object(target,jsonb_build_object('actual',q,'reserved',0,'place',m->'meta'->>'place'));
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

create or replace function public.mp_sync_items(p_household uuid,p_changes jsonb)
returns table(id text,revision integer,deleted boolean,private boolean)
language plpgsql security definer set search_path='' as $$
declare
 actor uuid:=auth.uid(); previous jsonb; current_item record; old_item jsonb; old_moves jsonb; journal jsonb;
 movement jsonb; idx bigint;
begin
 if actor is null then raise exception 'Household access denied' using errcode='42501'; end if;
 perform 1 from public.households h where h.id=p_household for update;
 perform 1 from public.members member where member.household_id=p_household and member.user_id=actor for share;
 if not found then raise exception 'Household access denied' using errcode='42501'; end if;
 select coalesce(jsonb_object_agg(i.id,i.data->'inventory'),'{}') into previous from public.items i
 where i.household_id=p_household and not i.deleted and i.data ? 'inventory'
  and exists (select 1 from jsonb_array_elements(p_changes) c where c->>'id'=i.id);
 return query select r.* from public.mp_sync_items_v48(p_household,p_changes) r;
 if exists(select 1 from jsonb_object_keys(previous) k
  where not exists(select 1 from public.items i where i.household_id=p_household and i.id=k and not i.deleted and i.data ? 'inventory')) then
  raise exception 'Archive inventory to preserve its history' using errcode='23514';
 end if;
 for current_item in
  select i.* from public.items i where i.household_id=p_household and not i.deleted and i.data ? 'inventory'
   and exists(select 1 from jsonb_array_elements(p_changes) c where c->>'id'=i.id)
 loop
  if current_item.kind<>'homeItems' or current_item.data ?| array['homeType','pet','plant','renovation','utility','appliance']
   or coalesce((current_item.data->>'private')::boolean,false)<>current_item.private then
   raise exception 'Invalid inventory scope' using errcode='23514';
  end if;
  journal:=current_item.data->'inventory';
  perform public.mp_inventory_validate(journal);
  old_item:=previous->current_item.id;
  old_moves:=coalesce(old_item->'moves','[]');
  if old_item is not null and (journal->>'unit' is distinct from old_item->>'unit'
   or journal->'legacy' is distinct from old_item->'legacy' or jsonb_array_length(journal->'moves')<jsonb_array_length(old_moves)) then
   raise exception 'Inventory history is immutable' using errcode='23514';
  end if;
  for movement,idx in select value,ordinality from jsonb_array_elements(journal->'moves') with ordinality loop
   if idx<=jsonb_array_length(old_moves) then
    if old_moves->(idx::integer-1) is distinct from movement then
     raise exception 'Inventory history is immutable' using errcode='23514';
    end if;
   elsif movement->>'actor' is distinct from actor::text then
    raise exception 'Invalid movement author' using errcode='42501';
   end if;
  end loop;
 end loop;
 if exists(
  with rows as (select i.* from public.items i where i.household_id=p_household and not i.deleted),
  refs as (
   select i.id,i.owner_id,i.private,r.kind_ref,r.target,r.role
   from rows i cross join lateral (
    select 'homeItems',v,'module' from jsonb_array_elements_text(coalesce(i.data->'inventory'->'links','[]')) v
    union all select 'homeItems',m->'meta'->>'place','place' from jsonb_array_elements(coalesce(i.data->'inventory'->'moves','[]')) m
    union all select 'shop',m->'meta'->>'shop','shop' from jsonb_array_elements(coalesce(i.data->'inventory'->'moves','[]')) m
    union all select 'finTx',m->'meta'->>'tx','finance' from jsonb_array_elements(coalesce(i.data->'inventory'->'moves','[]')) m
    union all select 'homeItems',i.data->>'inventoryId','inventory' where i.kind='shop'
   ) r(kind_ref,target,role) where nullif(r.target,'') is not null
  )
  select 1 from refs r left join rows i on i.id=r.kind_ref||':'||r.target
  where i.id is null or i.private and (not r.private or i.owner_id<>r.owner_id)
   or r.role='inventory' and (not i.data ? 'inventory' or i.private<>r.private)
   or r.role='place' and coalesce(i.data->>'homeType','') not in ('space','room','place')
   or r.role='module' and not (i.data ?| array['pet','plant','renovation','appliance'] or coalesce(i.data->>'homeType','')='item')
   or r.role='finance' and coalesce(i.data->>'type','') not in ('expense','refund')
 ) then raise exception 'Invalid inventory link' using errcode='23514'; end if;
end $$;
revoke all on function public.mp_sync_items(uuid,jsonb) from public,anon;
grant execute on function public.mp_sync_items(uuid,jsonb) to authenticated;
commit;
