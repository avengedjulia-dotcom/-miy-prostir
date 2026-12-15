-- Local review only. Reuse the shopping and inventory write validators
-- while committing a recalculation under the household synchronization lock.
begin;
do $$
begin
 if to_regprocedure('public.mp_shopping_confirm_history(uuid,text,integer,jsonb,text,uuid,text)') is null then
  raise exception 'Install stage 5.6 first';
 end if;
end $$;
create or replace function public.mp_cooking_reconcile(p_household uuid,p_recipe text,p_list text,p_revisions jsonb,p_changes jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); change jsonb; current_row public.items%rowtype; root public.items%rowtype;
 snapshot jsonb; matches boolean:=true;
begin
 perform from public.households h where h.id=p_household for update;
 perform from public.members m where m.household_id=p_household and m.user_id=actor for share;
 if not found or not exists (
  select 1 from public.items r where r.household_id=p_household and r.id=p_recipe and r.kind='recipes'
   and not r.deleted and r.data->>'archived' is distinct from 'true'
   and public.mp_exchange_visible(p_household,r.id)
 )
 then raise exception 'Recipe unavailable' using errcode='42501'; end if;
 if p_list is not null then
  select * into root from public.items r where r.household_id=p_household and r.id=p_list and r.kind='templates'
   and not r.deleted and r.data ? 'shoppingList' and r.data->'shoppingList'->>'archived' is distinct from 'true';
  if root.id is null or not public.mp_exchange_visible(p_household,p_list) or root.data->'shoppingList' ? 'access' then
   raise exception 'Ordinary list unavailable' using errcode='42501'; end if;
 end if;
 if jsonb_typeof(p_changes) is distinct from 'array' or jsonb_array_length(p_changes) not between 1 and 100
  or jsonb_typeof(p_revisions) is distinct from 'object'
 then raise exception 'Invalid recalculation' using errcode='23514'; end if;
 for change in select value from jsonb_array_elements(p_changes) loop
  select * into current_row from public.items r where r.household_id=p_household and r.id=change->>'id';
  if change->>'kind' is distinct from 'shop' or not starts_with(change->>'id','shop:')
   or change->'data'->>'shoppingListId' is distinct from root.data->>'id'
   or not exists (
    select 1 from public.items r where r.household_id=p_household
     and r.id='homeItems:'||(change->'data'->>'inventoryId') and r.kind='homeItems' and not r.deleted
     and r.data ? 'inventory' and r.data->'inventory'->>'archived' is distinct from 'true'
     and public.mp_exchange_visible(p_household,r.id)
   )
   or change->'data' ? 'shoppingReceiptId'
   or coalesce((change->>'deleted')::boolean,false)
   or current_row.id is not null and (
    not public.mp_exchange_visible(p_household,current_row.id) or current_row.deleted
    or not public.mp_shopping_access(p_household,current_row.id,true)
    or current_row.private is distinct from (change->>'private')::boolean
   )
  then raise exception 'Shopping row unavailable' using errcode='42501'; end if;
  matches:=matches and current_row.id is not null and current_row.data=change->'data';
 end loop;
 -- A lost response may be retried, provided its exact result still exists
 -- and the actor retains all applicable access.
 if matches then return; end if;
 select coalesce(jsonb_object_agg(i.id,i.revision),'{}') into snapshot from public.items i
 where i.household_id=p_household and not i.deleted and i.kind in ('shop','menu','recipes','homeItems','templates')
  and public.mp_exchange_visible(p_household,i.id);
 if snapshot is distinct from p_revisions then
  raise exception 'Sources changed; recalculate' using errcode='40001'; end if;
 -- Report a stale snapshot before comparing purchase metadata. A concurrent
 -- acquisition can legitimately add history fields while the preview is open.
 if exists (
  select 1 from jsonb_array_elements(p_changes) c
  join public.items r on r.household_id=p_household and r.id=c->>'id'
  where (r.data-array['qty','inventoryNeed','shoppingSources','cookingCredits','cookingClosed','list'])
     is distinct from ((c->'data')-array['qty','inventoryNeed','shoppingSources','cookingCredits','cookingClosed','list'])
 ) then raise exception 'Shopping row unavailable' using errcode='42501'; end if;
 perform public.mp_sync_items(p_household,p_changes);
end $$;
revoke all on function public.mp_cooking_reconcile(uuid,text,text,jsonb,jsonb) from public,anon;
grant execute on function public.mp_cooking_reconcile(uuid,text,text,jsonb,jsonb) to authenticated;
commit;
