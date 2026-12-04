begin;

do $$
begin
 if to_regprocedure('public.mp_sync_items_v42(uuid,jsonb)') is null then
  alter function public.mp_sync_items(uuid,jsonb) rename to mp_sync_items_v42;
 end if;
end $$;
revoke all on function public.mp_sync_items_v42(uuid,jsonb) from public, anon, authenticated;

create or replace function public.mp_sync_items(p_household uuid,p_changes jsonb)
returns table(id text,revision integer,deleted boolean,private boolean)
language plpgsql security definer set search_path='' as $$
declare invalid boolean;
begin
 return query select result.* from public.mp_sync_items_v42(p_household,p_changes) result;

 with devices as (
  select item.* from public.items item
  where item.household_id=p_household and item.kind='homeItems' and not item.deleted and item.data ? 'appliance'
 ), entries as (
  select d.id,d.owner_id,d.private,child.entry
  from devices d cross join lateral (
   select x from jsonb_array_elements(coalesce(d.data->'appliance'->'faults','[]')) x
   union all select x from jsonb_array_elements(coalesce(d.data->'appliance'->'repairs','[]')) x
   union all select x from jsonb_array_elements(coalesce(d.data->'appliance'->'supplies','[]')) x
  ) child(entry)
 ), refs as (
  select e.id,e.owner_id,e.private,r.kind,r.target from entries e cross join lateral (
   select 'finTx',x from jsonb_array_elements_text(coalesce(e.entry->'txIds','[]')) x
   union all select 'tasks',x from jsonb_array_elements_text(coalesce(e.entry->'taskIds','[]')) x
   union all select 'shop',x from jsonb_array_elements_text(coalesce(e.entry->'shopIds','[]')) x
  ) r(kind,target)
  union all
  select d.id,d.owner_id,d.private,'homeItems',r.target from devices d cross join lateral (
   values (d.data->'appliance'->>'replaces'),(d.data->'appliance'->>'replacement')
  ) r(target) where nullif(r.target,'') is not null
  union all
  select t.id,t.owner_id,t.private,'homeItems',t.data->'chore'->>'deviceId'
  from public.items t where t.household_id=p_household and t.kind='tasks' and not t.deleted
   and nullif(t.data->'chore'->>'deviceId','') is not null
 )
 select exists (
  select 1 from devices d where d.data->>'homeType' is distinct from 'item'
   or jsonb_typeof(d.data->'appliance') is distinct from 'object'
  union all
  select 1 from refs r left join public.items t on t.household_id=p_household and t.id=r.kind||':'||r.target
  where t.id is null or t.private and (not r.private or t.owner_id<>r.owner_id)
   or r.kind='homeItems' and not t.deleted and not (t.data ? 'appliance')
 ) into invalid;

 if invalid then raise exception 'Review appliance ownership and linked records' using errcode='23514'; end if;
end $$;

revoke all on function public.mp_sync_items(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.mp_sync_items(uuid,jsonb) to authenticated;
commit;
