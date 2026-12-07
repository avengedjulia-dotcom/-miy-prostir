-- Local review only. Install after shopping-events.
begin;
create table if not exists public.mp_shopping_access_scope (
 household_id uuid not null references public.households(id) on delete cascade,
 item_id text not null,
 list_id text not null,
 primary key(household_id,item_id)
);
alter table public.mp_shopping_access_scope enable row level security;
revoke all on public.mp_shopping_access_scope from public,anon,authenticated;

create or replace function public.mp_shopping_access(p_household uuid,p_item text,p_write boolean)
returns boolean language sql stable security definer set search_path='' as $$
 select not exists (
  select from public.mp_shopping_access_scope s
  left join public.items l on l.household_id=s.household_id and l.id=s.list_id
  where s.household_id=p_household and s.item_id=p_item
   and not (l.owner_id=auth.uid() or
    case l.data->'shoppingList'->'access'->>auth.uid()::text
     when 'editor' then true when 'viewer' then not p_write else false end)
 );
$$;
revoke all on function public.mp_shopping_access(uuid,text,boolean) from public,anon,authenticated;

do $$
begin
 if to_regprocedure('public.mp_sync_items_v56_access_prior(uuid,jsonb)') is null then
  if to_regprocedure('public.mp_sync_items_v56_completion(uuid,jsonb)') is null then
   raise exception 'Install shopping events first';
  end if;
  alter function public.mp_sync_items(uuid,jsonb) rename to mp_sync_items_v56_access_prior;
  alter function public.mp_exchange_visible(uuid,text) rename to mp_exchange_visible_v56_prior;
 end if;
end $$;
revoke all on function public.mp_sync_items_v56_access_prior(uuid,jsonb) from public,anon,authenticated;
revoke all on function public.mp_exchange_visible_v56_prior(uuid,text) from public,anon,authenticated;

create or replace function public.mp_exchange_visible(p_household uuid,p_id text)
returns boolean language sql stable security definer set search_path='' as $$
 select public.mp_exchange_visible_v56_prior(p_household,p_id)
  and public.mp_shopping_access(p_household,p_id,false);
$$;
revoke all on function public.mp_exchange_visible(uuid,text) from public,anon;
grant execute on function public.mp_exchange_visible(uuid,text) to authenticated;
-- Rebind the policy to the new function OID after renaming the prior predicate.
drop policy if exists items_select on public.items;
create policy items_select on public.items for select to authenticated
 using (public.mp_exchange_visible(household_id,id));

-- Reparse the existing finance projection so it uses the current visibility predicate.
-- Protected lists cannot link to shared ledgers, so the movement projection has no hidden list data.
do $$
declare definition text;
begin
 select pg_get_functiondef('public.mp_finance_snapshot(uuid)'::regprocedure) into definition;
 execute definition;
end $$;

create or replace function public.mp_sync_items(p_household uuid,p_changes jsonb)
returns table(id text,revision integer,deleted boolean,private boolean)
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); change jsonb; old public.items%rowtype; target_list text; scope_list text;
 acl jsonb; batch jsonb:=coalesce(p_changes,'[]');
begin
 if actor is null then raise exception 'Household access denied' using errcode='42501'; end if;
 perform from public.households h where h.id=p_household for update;
 perform from public.members m where m.household_id=p_household and m.user_id=actor for share;
 if not found then raise exception 'Household access denied' using errcode='42501'; end if;

 for change in select value from jsonb_array_elements(batch) loop
  select * into old from public.items r where r.household_id=p_household and r.id=change->>'id';
  select s.list_id into scope_list from public.mp_shopping_access_scope s
   where s.household_id=p_household and s.item_id=change->>'id';
  target_list:=null;
  if change->>'kind'='shop' and nullif(change->'data'->>'shoppingListId','') is not null then
   target_list:='templates:'||(change->'data'->>'shoppingListId');
  end if;
  if not public.mp_shopping_access(p_household,change->>'id',true)
    or target_list is not null and not public.mp_shopping_access(p_household,target_list,true) then
   raise exception 'Shopping list access denied' using errcode='42501';
  end if;
  if scope_list is not null and change->>'kind'='shop'
   and not coalesce((change->>'deleted')::boolean,false) and target_list is distinct from scope_list then
   raise exception 'Protected shopping item cannot leave its list' using errcode='23514';
  end if;

  acl:=change->'data'->'shoppingList'->'access';
  if change->>'kind'='templates' and (acl is not null or scope_list is not null) then
   if coalesce((change->>'deleted')::boolean,false) then
    raise exception 'Archive the protected list instead' using errcode='23514';
   end if;
   if old.id is not null and old.owner_id<>actor and acl is distinct from old.data->'shoppingList'->'access' then
    raise exception 'Only the list owner manages access' using errcode='42501';
   end if;
   if jsonb_typeof(acl) is distinct from 'object' or (change->>'private')::boolean
     or exists(select from jsonb_each_text(acl) a where a.value not in ('editor','viewer')
       or (not coalesce(old.data->'shoppingList'->'access','{}') @> jsonb_build_object(a.key,a.value)
        and not exists(select from public.members m where m.household_id=p_household and m.user_id::text=a.key))) then
    raise exception 'Invalid shopping list access' using errcode='23514';
   end if;
   if scope_list is null and old.id is not null and exists(select from public.items r where r.household_id=p_household
    and r.kind='shop' and r.data->>'shoppingListId'=old.data->>'id' and not r.deleted) then
    raise exception 'Protect a new or empty shopping list' using errcode='23514';
   end if;
   insert into public.mp_shopping_access_scope values(p_household,change->>'id',change->>'id') on conflict do nothing;
  end if;
 end loop;

 for change in select value from jsonb_array_elements(batch) loop
  if change->>'kind'<>'shop' or coalesce((change->>'deleted')::boolean,false) then continue; end if;
  target_list:='templates:'||nullif(change->'data'->>'shoppingListId','');
  if not exists(select from public.mp_shopping_access_scope s where s.household_id=p_household and s.item_id=target_list) then continue; end if;
  if not public.mp_shopping_access(p_household,target_list,true) or exists(
   select from public.items r where r.household_id=p_household and r.id=change->>'id' and not r.deleted
    and ('templates:'||(r.data->>'shoppingListId')) is distinct from target_list
  ) then raise exception 'Protected shopping item cannot be transferred' using errcode='42501'; end if;
  insert into public.mp_shopping_access_scope values(p_household,change->>'id',target_list) on conflict do nothing;
 end loop;
 return query select * from public.mp_sync_items_v56_access_prior(p_household,batch);

 -- Validate the final batch, including reverse references. Cross-scope projections are
 -- rejected rather than exposing stock movements, shared account balances or receipt IDs.
 if exists(
  select from public.mp_shopping_access_scope s
  join public.items r on r.household_id=s.household_id and r.id=s.item_id and not r.deleted
  where s.household_id=p_household and (
   (r.kind='shop' and (nullif(r.data->>'inventoryId','') is not null or nullif(r.data->>'txId','') is not null
    or r.data ?| array['mealDemand','shoppingSources','shoppingPurchase','shoppingExchange','shoppingRefund','shoppingLegacyReturns']))
   or (r.kind='shop' and r.data ? 'shoppingReceiptId' and not exists(
    select from public.mp_shopping_access_scope anchor where anchor.household_id=s.household_id
      and anchor.item_id='shop:'||(r.data->>'shoppingReceiptId') and anchor.list_id=s.list_id))
   or (r.kind='templates' and nullif(r.data->'shoppingList'->>'budgetId','') is not null)
   or exists(select from public.items external
    left join public.mp_shopping_access_scope e on e.household_id=external.household_id and e.item_id=external.id
    where external.household_id=s.household_id and not external.deleted and e.list_id is distinct from s.list_id
      and (jsonb_path_exists(external.data,'$.** ? (@ == $raw || @ == $full)',
        jsonb_build_object('raw',r.data->>'id','full',r.id))
       or position(r.id in external.data::text)>0))
  )
 ) then raise exception 'Protected shopping records cannot cross list scope' using errcode='23514'; end if;
end $$;
revoke all on function public.mp_sync_items(uuid,jsonb) from public,anon;
grant execute on function public.mp_sync_items(uuid,jsonb) to authenticated;
commit;
