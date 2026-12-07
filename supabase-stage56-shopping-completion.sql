-- Review only. Install after supabase-stage56-shopping.sql in an isolated database.
begin;
do $$
begin
 if to_regprocedure('public.mp_sync_items_v56(uuid,jsonb)') is null then
  alter function public.mp_sync_items(uuid,jsonb) rename to mp_sync_items_v56;
 end if;
end $$;
revoke all on function public.mp_sync_items_v56(uuid,jsonb) from public,anon,authenticated;
create or replace function public.mp_sync_items_v56_completion_impl(p_household uuid,p_changes jsonb)
returns table(id text,revision integer,deleted boolean,private boolean)
language plpgsql security definer set search_path='' as $$
declare prior jsonb;
begin
 if auth.uid() is null then raise exception 'Household access denied' using errcode='42501'; end if;
 perform 1 from public.households h where h.id=p_household for update;
 perform 1 from public.members m where m.household_id=p_household and m.user_id=auth.uid() for share;
 if not found then raise exception 'Household access denied' using errcode='42501'; end if;
 select jsonb_object_agg(r.id,r.data) into prior
 from public.items r where r.household_id=p_household and r.kind='shop' and not r.deleted
 and exists(select from jsonb_array_elements(p_changes) c where c->>'id'=r.id);
 return query select * from public.mp_sync_items_v56(p_household,p_changes);
 if exists(
  select from public.items r
  where r.household_id=p_household and r.kind='shop' and not r.deleted
   and nullif(r.data->>'shoppingListId','') is not null and not exists(
    select from public.items l where l.household_id=p_household and l.kind='templates' and not l.deleted
     and l.id='templates:'||(r.data->>'shoppingListId') and l.data ? 'shoppingList' and l.private=r.private
     and (not r.private or l.owner_id=r.owner_id))
 ) then raise exception 'Shopping list outside item scope' using errcode='23514'; end if;
 if exists(
  select from jsonb_each(coalesce(prior,'{}')) old
  left join public.items r on r.household_id=p_household and r.id=old.key and not r.deleted
  where (old.value ? 'shoppingPurchase' or old.value ? 'shoppingAssignments' or old.value ? 'shoppingReturns')
   and (r.id is null or r.data->'shoppingPurchase' is distinct from old.value->'shoppingPurchase'
    or not coalesce(r.data->'shoppingReturns','[]') @> coalesce(old.value->'shoppingReturns','[]')
    or not coalesce(r.data->'shoppingAssignments','[]') @> coalesce(old.value->'shoppingAssignments','[]'))
 ) then raise exception 'Shopping event history is immutable' using errcode='23514'; end if;
 if exists(
  select from public.items r
  left join public.items source on source.household_id=r.household_id and source.id='shop:'||(r.data->'shoppingPurchase'->>'sourceId') and not source.deleted
  left join public.items stock on stock.household_id=r.household_id and stock.id='homeItems:'||(r.data->>'inventoryId') and not stock.deleted
  cross join lateral (select r.data->'shoppingPurchase' as p) q
  where r.household_id=p_household and r.kind='shop' and not r.deleted and r.data ? 'shoppingPurchase'
   and (source.id is null or stock.id is null or source.private<>r.private or stock.private<>r.private
    or r.private and (source.owner_id<>r.owner_id or stock.owner_id<>r.owner_id)
    or r.data->>'list' is distinct from 'bought' or r.id is distinct from 'shop:shopping-event:'||(q.p->>'id')
    or coalesce(q.p->>'quantity','') !~ '^[1-9][0-9]{0,20}$'
    or coalesce(q.p->>'cover','') !~ '^[1-9][0-9]{0,20}$'
    or not coalesce(source.data->'shoppingEvents','[]') @> jsonb_build_array(jsonb_build_object('id',q.p->>'id'))
    or (q.p->>'deferred' is distinct from 'true' and not exists(select from jsonb_array_elements(coalesce(stock.data->'inventory'->'moves','[]')) m
      where m->>'id'=q.p->>'id' and m->>'lot'=q.p->>'lot' and m->>'qty'=q.p->>'quantity'
       and m->'meta'->>'shop'=source.data->>'id' and m->>'kind'='receive'))
    or exists(select from jsonb_array_elements(coalesce(r.data->'shoppingReturns','[]')) x
      where coalesce(x->>'quantity','') !~ '^[1-9][0-9]{0,20}$' or (not x ? 'parts' and not exists(
       select from jsonb_array_elements(coalesce(stock.data->'inventory'->'moves','[]')) m
        where m->>'id'='shopping-return:'||(x->>'id') and m->>'lot'=q.p->>'lot'
          and m->>'kind'='decrease' and m->>'qty'=x->>'quantity')))
    or (select count(*)<>count(distinct x->>'id') or coalesce(sum((x->>'quantity')::numeric),0)>(q.p->>'quantity')::numeric
      from jsonb_array_elements(coalesce(r.data->'shoppingReturns','[]')) x))
 ) then raise exception 'Invalid shopping purchase or return' using errcode='23514'; end if;
 if exists(
  select from public.items r
  cross join lateral jsonb_array_elements(coalesce(r.data->'shoppingReceipt'->'lines','[]')) line
  join public.items item on item.household_id=r.household_id and item.id='shop:'||(line->>'id') and not item.deleted
  where r.household_id=p_household and r.kind='shop' and not r.deleted and item.data ? 'shoppingPurchase'
    and (line->>'purchaseId' is distinct from item.data->'shoppingPurchase'->>'id'
      or line->>'quantity' is distinct from item.data->'shoppingPurchase'->>'quantity')
 ) then raise exception 'Receipt must identify the exact purchase' using errcode='23514'; end if;
end $$;
revoke all on function public.mp_sync_items_v56_completion_impl(uuid,jsonb) from public,anon,authenticated;
do $migration$
begin
 if to_regprocedure('public.mp_sync_items_v56_completion(uuid,jsonb)') is null then
  execute $wrapper$
   create or replace function public.mp_sync_items(p_household uuid,p_changes jsonb)
   returns table(id text,revision integer,deleted boolean,private boolean)
   language sql security definer set search_path='' as
   'select * from public.mp_sync_items_v56_completion_impl(p_household,p_changes)'
  $wrapper$;
  revoke all on function public.mp_sync_items(uuid,jsonb) from public,anon;
  grant execute on function public.mp_sync_items(uuid,jsonb) to authenticated;
 end if;
end $migration$;
commit;
