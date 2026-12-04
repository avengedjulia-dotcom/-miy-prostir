-- Apply after supabase-stage35-recurring.sql on an isolated test project.
-- Local links and import journals stay on the device. Existing item data is preserved.
begin;

create or replace function public.mp_must_be_private(p_household uuid, p_kind text, d jsonb)
returns boolean language sql stable set search_path = '' as $$
  select coalesce(d->>'private' = 'true', false) or case p_kind
    when 'archiveItems' then true
    when 'trashItems' then true
    when 'log' then public.mp_private_ref(p_household, 'tasks', d->>'tid')
    when 'finAccounts' then d->>'shared' is distinct from 'true'
    when 'finDebts' then d->>'scope' is distinct from 'family'
      or public.mp_private_ref(p_household,'finAccounts',d->>'accId')
      or public.mp_private_ref(p_household,'finAccounts',d->>'reserveAccountId')
      or public.mp_private_ref(p_household,'notes',d->>'noteId')
      or public.mp_private_ref(p_household,'shop',d->>'shopId')
      or public.mp_private_ref(p_household,'wish',d->>'wishId')
    when 'finShared' then d->>'scope' is distinct from 'family'
    when 'finTx' then coalesce(d->>'type' in ('settlementOut','settlementIn'),false)
      or public.mp_private_ref(p_household,'finDebts',d->>'debtId')
      or public.mp_private_ref(p_household, 'finTx', d->>'refundOf')
      or coalesce(d->>'scope' = 'personal', false)
      or public.mp_private_ref(p_household, 'finAccounts', d->>'accId')
      or public.mp_private_ref(p_household, 'finAccounts', d->>'accTo')
      or public.mp_private_ref(p_household, 'finGoals', d->>'goalId')
      or public.mp_private_ref(p_household, 'finPay', d->>'payId')
      or public.mp_private_ref(p_household, 'wish', d->>'wishId')
      or exists (select 1 from public.items w where w.household_id=p_household
       and w.id='wish:'||(d->>'wishId') and w.data->>'secret'='true')
      or exists (select 1 from jsonb_array_elements_text(coalesce(d->'shopIds','[]')) source
       where public.mp_private_ref(p_household,'shop',source))
    when 'finPay' then coalesce(d->>'scope'='personal',false)
      or public.mp_private_ref(p_household,'finAccounts',d->>'accId')
      or public.mp_private_ref(p_household,'finAccounts',d->>'toId')
      or public.mp_private_ref(p_household,'finAccounts',d->>'reserveAccountId')
      or public.mp_private_ref(p_household,'finBudgets',d->>'budgetId')
    when 'finGoals' then coalesce(d->>'family' = 'false', false)
      or public.mp_private_ref(p_household, 'finAccounts', d->>'accId')
      or public.mp_private_ref(p_household, 'wish', d->>'wishId')
    when 'finReserves' then d->>'scope' is distinct from 'family'
      or public.mp_private_ref(p_household, 'finAccounts', d->>'accId')
      or exists (select 1 from jsonb_each(coalesce(d->'buckets','{}')) bucket
        where public.mp_private_ref(p_household,'finGoals',bucket.value->>'goalId')
           or public.mp_private_ref(p_household,'wish',bucket.value->>'wishId'))
    when 'finBudgets' then coalesce(d->>'scope' in ('personal','all'), false)
      or public.mp_private_ref(p_household, 'finGoals', d->>'goalId')
      or exists (select 1 from jsonb_array_elements_text(coalesce(d->'accounts','[]')) account_id
        where public.mp_private_ref(p_household,'finAccounts',account_id))
    when 'tasks' then public.mp_private_ref(p_household, 'finPay', d->>'payId')
    when 'events' then public.mp_private_ref(p_household, 'wishLists', d->>'listId')
    when 'wish' then coalesce(d->>'secret'='true',false) or public.mp_private_ref(p_household, 'wishLists', d->>'listId')
    else false
  end;
$$;

-- The same predicate protects REST reads and the financial snapshot, including older secret wishes.
create or replace function public.mp_exchange_visible(p_household uuid,p_id text)
returns boolean language sql stable security definer set search_path = '' as $$
 select public.is_member(p_household) and exists(
  select 1 from public.items item where item.household_id=p_household and item.id=p_id
   and (item.owner_id=auth.uid() or not item.private and
    case when item.kind in ('wish','finTx','finGoals','finDebts','finReserves')
      then not public.mp_must_be_private(p_household,item.kind,item.data) else true end)
   and (item.kind<>'finShared' or public.mp_shared_visible(p_household,item.id)));
$$;
revoke all on function public.mp_exchange_visible(uuid,text) from public, anon;
grant execute on function public.mp_exchange_visible(uuid,text) to authenticated;
drop policy if exists items_select on public.items;
create policy items_select on public.items for select to authenticated
 using (public.mp_exchange_visible(household_id,id));

create or replace function public.mp_finance_snapshot(p_household uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
 select jsonb_build_object(
  'rows', (select coalesce(jsonb_agg(to_jsonb(item) order by item.id),'[]'::jsonb)
   from public.items item where item.household_id=p_household and public.mp_exchange_visible(p_household,item.id)),
  'movements', (select coalesce(jsonb_agg(to_jsonb(net) order by net.account_id,net.date),'[]'::jsonb) from (
    select leg.account_id,tx.data->>'date' as date,sum(leg.delta)::text as delta
    from public.items tx cross join lateral public.mp_finance_legs(tx.data) leg
    join public.items shared on shared.household_id=tx.household_id and shared.id='finAccounts:'||leg.account_id
      and shared.kind='finAccounts' and not shared.deleted and not shared.private and shared.data->>'shared'='true'
    where tx.household_id=p_household and tx.kind='finTx' and not tx.deleted and not public.mp_exchange_visible(p_household,tx.id)
    group by leg.account_id,tx.data->>'date' having sum(leg.delta)<>0
   ) net))
 where auth.uid() is not null and public.is_member(p_household);
$$;
revoke all on function public.mp_finance_snapshot(uuid) from public, anon;
grant execute on function public.mp_finance_snapshot(uuid) to authenticated;

create index if not exists items_fin_exchange_links on public.items using gin(data jsonb_path_ops) where kind='finTx' and not deleted;

create or replace function public.mp_exchange_check_tx(house uuid,tx public.items,prior jsonb,actor uuid)
returns void language plpgsql set search_path = '' as $$
declare
 entry jsonb;
 source text;
 bucket text:=tx.data->>'importBatchId';
begin
 if prior ? 'importBatchId' and (tx.deleted or prior->>'importBatchId' is distinct from bucket
   or prior->'importEntries' is distinct from tx.data->'importEntries'
   or coalesce(prior->>'status','posted')<>coalesce(tx.data->>'status','posted') and actor<>tx.owner_id) then
  raise exception 'Imported history belongs to its owner' using errcode='42501';
 end if;
 if tx.deleted then return; end if;
 if bucket is not null and not coalesce(prior ? 'importBatchId',false) then
  if prior is not null or bucket !~ '^[A-Za-z0-9_-]{1,100}$'
    or tx.data->>'id' !~ '^bank-[a-f0-9]{40}(-fee)?$'
    or jsonb_typeof(tx.data->'importEntries') is distinct from 'array'
    or jsonb_array_length(tx.data->'importEntries')>2
    or tx.data->>'type'='transfer' and jsonb_array_length(tx.data->'importEntries')<>2
    or tx.data->>'type'<>'transfer' and jsonb_array_length(tx.data->'importEntries')<>1 and tx.data->>'id' !~ '-fee$'
    or tx.data->>'id' ~ '-fee$' and (tx.data->>'type' is distinct from 'fee' or jsonb_array_length(tx.data->'importEntries')<>0) then
   raise exception 'Invalid import identity' using errcode='22023';
  end if;
  for entry in select value from jsonb_array_elements(tx.data->'importEntries') loop
   if coalesce(entry->>'key','') !~ '^[a-f0-9]{64}$' or coalesce(entry->>'signature','') !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid import identity' using errcode='22023';
   end if;
   if exists(select 1 from public.items other where other.household_id=house and other.kind='finTx' and not other.deleted and other.id<>tx.id
      and other.data @> jsonb_build_object('importEntries',jsonb_build_array(jsonb_build_object('key',entry->>'key')))) then
    raise exception 'Bank operation is already registered' using errcode='40001';
   end if;
  end loop;
 end if;
 if coalesce(tx.data->>'status','posted')='posted' and (
    coalesce(prior->>'status','')<>'posted' or coalesce(prior->'shopIds','[]') is distinct from coalesce(tx.data->'shopIds','[]')) then
  for source in select value from jsonb_array_elements_text(coalesce(tx.data->'shopIds','[]')) loop
   if not exists(select 1 from public.items item where item.household_id=house and item.kind='shop' and not item.deleted
     and item.id='shop:'||source and (not item.private or item.owner_id=actor)) then
    raise exception 'Shopping item unavailable' using errcode='42501';
   end if;
   if exists(select 1 from public.items other where other.household_id=house and other.kind='finTx' and not other.deleted and other.id<>tx.id
    and other.data @> jsonb_build_object('shopIds',jsonb_build_array(source)) and coalesce(other.data->>'status','posted')='posted') then
    raise exception 'Shopping receipt is already registered' using errcode='40001';
   end if;
  end loop;
 end if;
 source:=nullif(tx.data->>'wishId','');
 if source is not null and tx.data->>'type'='expense' and coalesce(tx.data->>'status','posted')<>'cancelled'
   and (source is distinct from prior->>'wishId' or tx.data->>'status' is distinct from prior->>'status') then
  if not public.mp_exchange_visible(house,'wish:'||source) then raise exception 'Wish unavailable' using errcode='42501'; end if;
  if exists(select 1 from public.items other where other.household_id=house and other.kind='finTx' and not other.deleted and other.id<>tx.id
   and other.data @> jsonb_build_object('wishId',source,'type','expense') and coalesce(other.data->>'status','posted')<>'cancelled') then
   raise exception 'Wish purchase is already registered' using errcode='40001';
  end if;
 end if;
end;
$$;
do $$
begin
 if to_regprocedure('public.mp_sync_items_v35(uuid,jsonb)') is null then
  alter function public.mp_sync_items(uuid,jsonb) rename to mp_sync_items_v35;
 end if;
end;
$$;
revoke all on function public.mp_sync_items_v35(uuid,jsonb) from public, anon, authenticated;
create or replace function public.mp_sync_items(p_household uuid,p_changes jsonb)
returns table(id text,revision integer,deleted boolean,private boolean)
language plpgsql security definer set search_path = '' as $$
declare
 actor uuid:=auth.uid();
 old_rows jsonb;
 candidate public.items%rowtype;
 request jsonb;
begin
 if actor is null or not public.is_member(p_household) then raise exception 'Household access denied' using errcode='42501'; end if;
 perform 1 from public.households h where h.id=p_household for update;
 perform 1 from public.members m where m.household_id=p_household and m.user_id=actor for share;
 if not found then raise exception 'Household access denied' using errcode='42501'; end if;
 select jsonb_object_agg(item.id,jsonb_build_object('data',item.data,'revision',item.revision)) into old_rows
 from public.items item join jsonb_array_elements(p_changes) requested on requested->>'id'=item.id
 where item.household_id=p_household;
 return query select result.* from public.mp_sync_items_v35(p_household,p_changes) result;
 for request in select value from jsonb_array_elements(p_changes) loop
  select * into candidate from public.items item where item.household_id=p_household and item.id=request->>'id';
  if candidate.revision=(old_rows->candidate.id->>'revision')::integer then continue; end if;
  if candidate.kind='finTx' then perform public.mp_exchange_check_tx(p_household,candidate,old_rows->candidate.id->'data',actor); end if;
 end loop;
end;
$$;
revoke all on function public.mp_exchange_check_tx(uuid,public.items,jsonb,uuid),
 public.mp_sync_items(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.mp_sync_items(uuid,jsonb) to authenticated;
commit;
