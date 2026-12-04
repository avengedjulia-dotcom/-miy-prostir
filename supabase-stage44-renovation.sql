begin;

do $$
begin
 if to_regprocedure('public.mp_sync_items_v43(uuid,jsonb)') is null then
  alter function public.mp_sync_items(uuid,jsonb) rename to mp_sync_items_v43;
 end if;
end $$;
revoke all on function public.mp_sync_items_v43(uuid,jsonb) from public, anon, authenticated;

create or replace function public.mp_sync_items(p_household uuid,p_changes jsonb)
returns table(id text,revision integer,deleted boolean,private boolean)
language plpgsql security definer set search_path='' as $$
declare invalid boolean;
begin
 return query select result.* from public.mp_sync_items_v43(p_household,p_changes) result;
 with recursive projects as (
  select i.* from public.items i where i.household_id=p_household and i.kind='homeItems'
   and not i.deleted and i.data ? 'renovation'
 ), stages as (
  select p.id,s.part from projects p cross join lateral
   jsonb_array_elements(coalesce(p.data->'renovation'->'stages','[]')) s(part)
 ), links as (
  select p.id,p.owner_id,p.private,l.kind,l.target
  from projects p cross join lateral (
   select p.data part
   union all select x from jsonb_array_elements(coalesce(p.data->'renovation'->'stages','[]')) x
   union all select x from jsonb_array_elements(coalesce(p.data->'renovation'->'materials','[]')) x
  ) a cross join lateral (
   select 'tasks',x from jsonb_array_elements_text(coalesce(a.part->'taskIds','[]')) x
   union all select 'finTx',x from jsonb_array_elements_text(coalesce(a.part->'txIds','[]')) x
   union all select 'shop',x from jsonb_array_elements_text(coalesce(a.part->'shopIds','[]')) x
   union all select 'notes',x from jsonb_array_elements_text(coalesce(a.part->'noteIds','[]')) x
   union all select 'homeItems',x from jsonb_array_elements_text(coalesce(a.part->'itemIds','[]')) x
   union all select 'homeItems',a.part->>'itemId'
   union all select 'people',a.part->>'person'
  ) l(kind,target) where nullif(l.target,'') is not null
  union all
  select p.id,p.owner_id,p.private,l.kind,l.target from projects p cross join lateral (
   select 'homeItems',p.data->>'spaceId'
   union all select 'homeItems',x from jsonb_array_elements_text(coalesce(p.data->'renovation'->'rooms','[]')) x
   union all select 'homeItems',x->>'id' from jsonb_array_elements(coalesce(p.data->'renovation'->'deviceLinks','[]')) x
   union all select 'finReserves',p.data->'renovation'->>'fundBook'
   union all select 'people',p.data->'renovation'->>'person'
   union all select 'people',x from jsonb_array_elements_text(coalesce(p.data->'renovation'->'participants','[]')) x
  ) l(kind,target) where nullif(l.target,'') is not null
 ), edges as (
  select s.id,s.part->>'id' source,x target from stages s cross join lateral
   jsonb_array_elements_text(coalesce(s.part->'dependencies','[]')) x
 ), walk(id,source,target) as (
  select e.id,e.source,e.target from edges e
  union
  select w.id,w.source,e.target from walk w join edges e on e.id=w.id and e.source=w.target
 )
 select exists (
  select 1 from projects p where jsonb_typeof(p.data->'renovation') is distinct from 'object'
   or coalesce((p.data->>'private')::boolean,false) is distinct from p.private
   or not exists(select 1 from public.items h where h.household_id=p_household and h.id='homeItems:'||(p.data->>'spaceId') and h.data->>'homeType'='space')
   or exists(select 1 from jsonb_array_elements_text(coalesce(p.data->'renovation'->'rooms','[]')) r(room)
    where not exists(select 1 from public.items h where h.household_id=p_household and h.id='homeItems:'||r.room
     and h.data->>'homeType'='room' and h.data->>'spaceId'=p.data->>'spaceId'))
  union all
  select 1 from links l left join public.items i on i.household_id=p_household and i.id=l.kind||':'||l.target
   where i.id is null or i.private and (not l.private or i.owner_id<>l.owner_id)
  union all
  select 1 from projects p cross join lateral jsonb_array_elements(coalesce(p.data->'renovation'->'deviceLinks','[]')) x
  where x->>'kind' not in ('warranties','repairs') or not exists (
   select 1 from public.items i cross join lateral jsonb_array_elements(coalesce(i.data->'appliance'->(x->>'kind'),'[]')) entry
    where i.household_id=p_household and i.id='homeItems:'||(x->>'id') and entry->>'id'=x->>'key')
  union all
  select 1 from walk w where w.source=w.target
   or not exists(select 1 from stages s where s.id=w.id and s.part->>'id'=w.target)
 ) into invalid;
 if invalid then raise exception 'Review renovation access and dependencies' using errcode='23514'; end if;
end $$;

revoke all on function public.mp_sync_items(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.mp_sync_items(uuid,jsonb) to authenticated;
commit;
