begin;

do $$
begin
 if to_regprocedure('public.mp_sync_items_v38(uuid,jsonb)') is null then
  alter function public.mp_sync_items(uuid,jsonb) rename to mp_sync_items_v38;
 end if;
end $$;

revoke all on function public.mp_sync_items_v38(uuid,jsonb) from public, anon, authenticated;

create or replace function public.mp_sync_items(p_household uuid,p_changes jsonb)
returns table(id text,revision integer,deleted boolean,private boolean)
language plpgsql security definer set search_path = '' as $$
declare
 invalid boolean;
begin
 return query select result.* from public.mp_sync_items_v38(p_household,p_changes) result;
 -- The earlier RPC holds the household lock until commit. Validate the resulting graph.
 with homes as (
  select i.* from public.items i
  where i.household_id=p_household and i.kind='homeItems' and not i.deleted and i.data ? 'homeType'
 ), links as (
  select h.id, h.owner_id, h.private, ref.kind, ref.target
  from homes h cross join lateral (
   select 'homeItems',h.data->>'spaceId' union all select 'homeItems',h.data->>'roomId'
   union all select 'homeItems',h.data->>'placeId' union all select 'homeItems',h.data->>'parentId'
   union all select 'homeItems',value->>'roomId' from jsonb_array_elements(coalesce(h.data->'moves','[]'))
   union all select 'homeItems',value->>'placeId' from jsonb_array_elements(coalesce(h.data->'moves','[]'))
   union all select 'people',h.data->>'person'
   union all select 'people',value from jsonb_array_elements_text(coalesce(h.data->'members','[]'))
   union all select 'tasks',value from jsonb_array_elements_text(coalesce(h.data->'taskIds','[]'))
   union all select 'notes',value from jsonb_array_elements_text(coalesce(h.data->'noteIds','[]'))
   union all select 'shop',value from jsonb_array_elements_text(coalesce(h.data->'shopIds','[]'))
   union all select 'finTx',value from jsonb_array_elements_text(coalesce(h.data->'txIds','[]'))
  ) as ref(kind,target)
  where nullif(ref.target,'') is not null
 )
 select exists (
  select 1 from homes h
  where h.data->>'homeType' not in ('space','room','place','item')
   or coalesce((h.data->>'private')::boolean,false) is distinct from h.private
   or (nullif(h.data->>'author','') is not null and h.data->>'author'<>h.owner_id::text)
  union all
  select 1 from links l join public.items t
   on t.household_id=p_household and t.id=l.kind||':'||l.target
  where not t.deleted and t.private and (not l.private or t.owner_id<>l.owner_id)
  union all
  select 1 from public.items tx cross join lateral jsonb_array_elements_text(coalesce(tx.data->'shopIds','[]')) as receipt(shop_id)
  join public.items shop on shop.household_id=tx.household_id and shop.id='shop:'||receipt.shop_id
  where tx.household_id=p_household and tx.kind='finTx' and not tx.deleted and not tx.private
   and not shop.deleted and shop.private
 ) into invalid;
 if invalid then raise exception 'Review home record visibility and links' using errcode='23514'; end if;
end $$;

revoke all on function public.mp_sync_items(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.mp_sync_items(uuid,jsonb) to authenticated;

commit;
