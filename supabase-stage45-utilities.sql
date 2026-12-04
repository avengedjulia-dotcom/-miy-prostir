begin;
do $$
begin
 if to_regprocedure('public.mp_sync_items_v44(uuid,jsonb)') is null then
  alter function public.mp_sync_items(uuid,jsonb) rename to mp_sync_items_v44;
 end if;
end $$;
revoke all on function public.mp_sync_items_v44(uuid,jsonb) from public, anon, authenticated;

create or replace function public.mp_sync_items(p_household uuid,p_changes jsonb)
returns table(id text,revision integer,deleted boolean,private boolean)
language plpgsql security definer set search_path='' as $$
declare
 invalid boolean;
 actor uuid := auth.uid();
 previous jsonb;
begin
 if actor is null then raise exception 'Household access denied' using errcode='42501'; end if;
 perform 1 from public.households h where h.id=p_household for update;
 perform 1 from public.members m where m.household_id=p_household and m.user_id=actor for share;
 if not found then raise exception 'Household access denied' using errcode='42501'; end if;

 select coalesce(jsonb_object_agg(i.id,i.data->'utility'->'meters'),'{}') into previous
 from public.items i where i.household_id=p_household and i.kind='homeItems' and i.data ? 'utility'
  and (not i.private or i.owner_id=actor) and not i.deleted
  and exists(select 1 from jsonb_array_elements(p_changes) c where c->>'id'=i.id);
 return query select result.* from public.mp_sync_items_v44(p_household,p_changes) result;

 with services as (
  select i.* from public.items i where i.household_id=p_household and i.kind='homeItems'
   and not i.deleted and i.data ? 'utility'
 ), meters as (
  select s.id,s.data->>'spaceId' space,s.owner_id,s.private,m.part
  from services s cross join lateral jsonb_array_elements(coalesce(s.data->'utility'->'meters','[]')) m(part)
 ), readings as (
  select m.id,m.part->>'id' meter,r.part
  from meters m cross join lateral jsonb_array_elements(coalesce(m.part->'readings','[]')) r(part)
 ), bills as (
  select s.id,s.owner_id,s.private,s.data->'utility'->>'currency' cur,b.part
  from services s cross join lateral jsonb_array_elements(coalesce(s.data->'utility'->'bills','[]')) b(part)
 ), allocations as (
  select b.id,b.owner_id,b.private,b.cur,a.target,a.amount::numeric amount
  from bills b cross join lateral jsonb_each_text(coalesce(b.part->'allocations','{}')) a(target,amount)
 ), refs as (
  select s.id,s.owner_id,s.private,'homeItems' kind,s.data->>'spaceId' target from services s
  union all select m.id,m.owner_id,m.private,'homeItems',m.part->>'room' from meters m
  union all select m.id,m.owner_id,m.private,'homeItems',m.part->>'item' from meters m
  union all select s.id,s.owner_id,s.private,'tasks',x from services s cross join lateral
   jsonb_array_elements_text(coalesce(s.data->'utility'->'taskIds','[]')) x
  union all select s.id,s.owner_id,s.private,'finPay',x from services s cross join lateral
   jsonb_array_elements_text(coalesce(s.data->'utility'->'seriesIds','[]')) x
  union all select a.id,a.owner_id,a.private,'finTx',a.target from allocations a
 )
 select exists(
  select 1 from services s where jsonb_typeof(s.data->'utility') is distinct from 'object'
   or coalesce((s.data->>'private')::boolean,false) is distinct from s.private
   or not exists(select 1 from public.items i where i.household_id=p_household and i.id='homeItems:'||(s.data->>'spaceId')
    and i.data->>'homeType'='space')
  union all
  select 1 from meters m where nullif(m.part->>'room','') is not null and not exists(
   select 1 from public.items i where i.household_id=p_household and i.id='homeItems:'||(m.part->>'room')
    and i.data->>'homeType'='room' and i.data->>'spaceId'=m.space)
  union all
  select 1 from refs r left join public.items i on i.household_id=p_household and i.id=r.kind||':'||r.target
   where nullif(r.target,'') is not null and (i.id is null or i.private and (not r.private or i.owner_id<>r.owner_id))
  union all
  select 1 from services s
   cross join lateral jsonb_array_elements(coalesce(nullif(previous->s.id,'null'::jsonb), '[]')) archived_meter(value)
   cross join lateral jsonb_array_elements(coalesce(archived_meter.value->'readings','[]')) archived_reading(value)
   where not exists(select 1 from readings r where r.id=s.id and r.meter=(archived_meter.value->>'id') and r.part=archived_reading.value)
  union all
  select 1 from readings r where nullif(r.part->>'id','') is null or nullif(r.part->>'zone','') is null
   or (r.part->>'value') !~ '^[0-9]{1,9}([.,][0-9]{1,6})?$'
  union all
  select 1 from readings r group by r.id,r.meter,r.part->>'id' having count(*)>1
  union all
  select 1 from readings r where nullif(r.part->>'corrects','') is not null and
   not exists(select 1 from readings old where old.id=r.id and old.meter=r.meter and old.part->>'id'=r.part->>'corrects'
    and old.part->>'id'<>r.part->>'id' and old.part->>'date'=r.part->>'date' and old.part->>'zone'=r.part->>'zone')
  union all
  select 1 from readings r where r.part->>'status'<>'Чернетка' and not exists(
   select 1 from readings corrected where corrected.id=r.id and corrected.meter=r.meter and corrected.part->>'corrects'=r.part->>'id')
   group by r.id,r.meter,r.part->>'zone',r.part->>'date' having count(*)>1
  union all
  select 1 from allocations a join public.items tx on tx.household_id=p_household and tx.id='finTx:'||a.target
   where a.amount<=0 or trunc(a.amount)<>a.amount or not tx.deleted and
    (tx.data->>'type' not in ('expense','refund') or tx.data->>'cur' is distinct from a.cur)
  union all
  select 1 from allocations a join public.items tx on tx.household_id=p_household and tx.id='finTx:'||a.target
   where not tx.deleted group by a.target,tx.data having sum(a.amount)>(tx.data->>'amount')::numeric
 ) into invalid;
 if invalid then raise exception 'Review utility relationships, readings and allocations' using errcode='23514'; end if;
end $$;

revoke all on function public.mp_sync_items(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.mp_sync_items(uuid,jsonb) to authenticated;
commit;
