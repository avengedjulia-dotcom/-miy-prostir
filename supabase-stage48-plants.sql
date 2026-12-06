-- Review migration. Apply after stages 4.1 through 4.7 in an isolated database.
begin;
do $$
begin
 if to_regprocedure('public.mp_sync_items_v47(uuid,jsonb)') is null then
  alter function public.mp_sync_items(uuid,jsonb) rename to mp_sync_items_v47;
 end if;
end $$;
revoke all on function public.mp_sync_items_v47(uuid,jsonb) from public, anon, authenticated;

create or replace function public.mp_sync_items(p_household uuid,p_changes jsonb)
returns table(id text,revision integer,deleted boolean,private boolean)
language plpgsql security definer set search_path='' as $$
declare invalid boolean;
begin
 -- The existing RPC serializes household writes, checks revisions and actors, and
 -- prevents replacing a terminal mark. A failed validation rolls back its changes.
 return query select r.* from public.mp_sync_items_v47(p_household,p_changes) r;
 with items as (
  select i.* from public.items i where i.household_id=p_household and not i.deleted
 ), plants as (
  select i.*,i.data->'plant' profile
  from items i where i.kind='homeItems' and i.data ? 'plant'
 ), care as (
  select i.*,i.data->'chore' series from items i where i.kind='tasks' and i.data->'chore' ? 'plantId'
 ), refs as (
  select p.*, r.target,r.kind_ref,r.type_ref
  from plants p cross join lateral (
   select p.data->>'spaceId','homeItems','space'
   union all select p.data->>'roomId','homeItems','room'
   union all select p.profile->>'parent','homeItems','plant'
   union all select v->>'child','homeItems','plant' from jsonb_array_elements(coalesce(p.profile->'propagate','[]')) v
   union all select x,'finTx','' from jsonb_array_elements_text(coalesce(p.data->'txIds','[]')) x
   union all select x,'shop','' from jsonb_array_elements_text(coalesce(p.data->'shopIds','[]')) x
   union all select p.profile->>'fundBook','finReserves',''
   union all select p.profile->>'wishId','wish',''
   union all select p.profile->>'person','people',''
   union all select x,'homeItems','measurement' from jsonb_array_elements(coalesce(p.profile->'growth','[]')) v
    cross join lateral jsonb_array_elements_text(coalesce(v->'also','[]')) x
  ) r(target,kind_ref,type_ref) where nullif(r.target,'') is not null
 )
 select exists(
  select 1 from plants p
  where jsonb_typeof(p.profile) is distinct from 'object' or p.data ?| array['homeType','pet','appliance','utility','renovation']
   or coalesce((p.data->>'private')::boolean,false) is distinct from p.private
  union all
  select 1 from refs r left join items i on i.id=r.kind_ref||':'||r.target
  where i.id is null or i.private and (not r.private or i.owner_id<>r.owner_id)
   or r.type_ref in ('room','space') and i.data->>'homeType' is distinct from r.type_ref
   or r.type_ref='room' and i.data->>'spaceId' is distinct from r.data->>'spaceId'
   or r.type_ref in ('plant','measurement') and (not i.data ? 'plant' or i.id=r.id or i.private<>r.private)
   or r.type_ref='measurement' and (nullif(r.data->>'roomId','') is null or i.data->>'roomId' is distinct from r.data->>'roomId')
  union all
  select 1 from plants p join plants parent on parent.id='homeItems:'||(p.profile->>'parent')
   where not exists(select 1 from jsonb_array_elements(coalesce(parent.profile->'propagate','[]')) v
    where v->>'id'=p.profile->>'propagation' and v->>'child'=p.data->>'id')
  union all
  select 1 from plants p cross join lateral jsonb_array_elements(coalesce(p.profile->'propagate','[]')) v
   left join plants child on child.id='homeItems:'||(v->>'child')
   where nullif(v->>'child','') is not null
    and (child.profile->>'parent' is distinct from p.data->>'id' or child.profile->>'propagation' is distinct from v->>'id')
  union all
  select 1 from care c left join plants p on p.id='homeItems:'||(c.series->>'plantId')
  where p.id is null or p.private<>c.private or p.private and p.owner_id<>c.owner_id
   or c.series ?| array['petId','deviceId','med']
  union all
  select 1 from care c join plants p on p.id='homeItems:'||(c.series->>'plantId')
   cross join lateral jsonb_each(coalesce(c.data->'choreMarks','{}')) m
  where m.value ? 'use' and (
   m.value->>'status' is distinct from 'done'
   or coalesce(m.value->'use'->>'amount','') !~ '^[0-9]+([.,/][0-9]+)?$'
   or coalesce(m.value->'use'->>'amount','') ~ '^(0+([.,]0+)?|[0-9]+/0+)$'
   or not exists (
    select 1 from jsonb_array_elements(coalesce(p.profile->'supplies','[]')) supply
    where supply->>'id'=m.value->'use'->>'id' and supply->>'unit'=m.value->'use'->>'unit')
  )
 ) into invalid;
 if invalid then raise exception 'Invalid plant relation or care mark' using errcode='23514'; end if;
end $$;
revoke all on function public.mp_sync_items(uuid,jsonb) from public, anon;
grant execute on function public.mp_sync_items(uuid,jsonb) to authenticated;
commit;
