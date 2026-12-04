-- Review on an isolated database after supabase-test-sync.sql.
-- The ledger uses the existing operation ID and leg as its stable key.
-- No operation data, IDs, owners or revisions are rewritten by this migration.
begin;

create or replace function public.mp_finance_legs(d jsonb)
returns table(leg integer, account_id text, delta numeric)
language sql immutable set search_path = '' as $$
  select movement.leg, movement.account_id, movement.delta
  from (values
    (1, nullif(d->>'accId',''), case d->>'type'
      when 'income' then (d->>'amount')::numeric
      when 'refund' then (d->>'amount')::numeric
      when 'adjust' then (d->>'amount')::numeric
      when 'expense' then -(d->>'amount')::numeric
      when 'transfer' then -(d->>'amount')::numeric - coalesce((d->>'fee')::numeric,0)
      when 'save' then case when nullif(d->>'accTo','') is not null then -(d->>'amount')::numeric end
      when 'unsave' then case when nullif(d->>'accTo','') is not null then -(d->>'amount')::numeric end
    end),
    (2, nullif(d->>'accTo',''), case
      when d->>'type'='transfer' or (d->>'type' in ('save','unsave') and nullif(d->>'accId','') is not null)
      then coalesce(nullif((d->>'amountTo')::numeric,0),(d->>'amount')::numeric)
    end)
  ) as movement(leg,account_id,delta)
  where movement.account_id is not null and movement.delta is not null
    and coalesce(d->>'status','') not in ('planned','cancelled');
$$;

create or replace function public.mp_finance_valid(d jsonb)
returns boolean language sql immutable set search_path = '' as $$
 select coalesce(
   d->>'type' in ('income','refund','adjust','expense','transfer','save','unsave')
   and d->>'date' ~ '^\d{4}-\d{2}-\d{2}$'
   and jsonb_typeof(d->'amount')='number'
   and d->>'amount' ~ '^-?\d{1,15}$'
   and (d->>'type'='adjust' or (d->>'amount')::numeric>0)
   and (d->'fee' is null or jsonb_typeof(d->'fee')='number' and d->>'fee' ~ '^\d{1,14}$')
   and (d->'amountTo' is null or jsonb_typeof(d->'amountTo')='number' and d->>'amountTo' ~ '^\d{1,15}$')
   and (d->>'type'<>'transfer' or (
       nullif(d->>'accId','') is not null and nullif(d->>'accTo','') is not null
       and d->>'accId'<>d->>'accTo'))
   and (not d ? 'status' or d->>'status' in ('posted','planned','cancelled'))
 ,false);
$$;

revoke all on function public.mp_finance_legs(jsonb), public.mp_finance_valid(jsonb) from public, anon, authenticated;

-- Stop on ambiguous legacy data. The owner can identify rows locally with the audit query in the guide.
do $$
begin
 if exists (
   select from public.items tx
   where tx.kind='finTx' and not tx.deleted
     and (not public.mp_finance_valid(tx.data) or exists (
       select from public.mp_finance_legs(tx.data) leg
       where not exists(select from public.items a where a.household_id=tx.household_id
         and a.id='finAccounts:'||leg.account_id and a.kind='finAccounts' and not a.deleted)
     ))
 ) then raise exception 'Review legacy financial operations before enabling the ledger'; end if;
end;
$$;

do $$
begin
 if to_regprocedure('public.mp_sync_items_v2_internal(uuid,jsonb)') is null then
  alter function public.mp_sync_items(uuid,jsonb) rename to mp_sync_items_v2_internal;
 end if;
end;
$$;
revoke all on function public.mp_sync_items_v2_internal(uuid,jsonb) from public, anon, authenticated;

create or replace function public.mp_sync_items(p_household uuid,p_changes jsonb)
returns table(id text,revision integer,deleted boolean,private boolean)
language plpgsql security definer set search_path = '' as $$
declare c record;
declare account_ref text;
declare actor uuid := auth.uid();
begin
 if actor is null or not public.is_member(p_household) then
   raise exception 'Household access denied' using errcode='42501';
 end if;
 perform 1 from public.households h where h.id=p_household for update;
 perform 1 from public.members m where m.household_id=p_household and m.user_id=actor for share;
 if not found then raise exception 'Household access denied' using errcode='42501'; end if;

 -- Exact retries return the existing revisions. Stale requests with different contents still fail.
 if jsonb_typeof(p_changes)='array' and jsonb_array_length(p_changes)>0 and not exists(
   select from jsonb_to_recordset(p_changes) as ch(id text,kind text,data jsonb,private boolean,deleted boolean,expected integer)
   left join public.items item on item.household_id=p_household and item.id=ch.id
   where item.id is null or item.kind is distinct from ch.kind or item.updated_by is distinct from actor
    or item.revision is distinct from coalesce(ch.expected,0)+1 or item.deleted is distinct from ch.deleted
    or (not item.deleted and (item.private is distinct from ch.private or item.data is distinct from ch.data))
 ) then
  return query select item.id,item.revision,item.deleted,item.private from public.items item
    join jsonb_array_elements(p_changes) elem on item.id=elem->>'id'
    where item.household_id=p_household;
  return;
 end if;

 for c in
  select ch.*,previous.data as old_data,previous.owner_id as old_owner,
    previous.private as old_private,previous.deleted as old_deleted
  from jsonb_to_recordset(p_changes) as ch(id text,kind text,data jsonb,private boolean,deleted boolean,expected integer)
  left join public.items previous on previous.household_id=p_household and previous.id=ch.id
 loop
  if c.old_private and c.old_owner<>actor then
   raise exception 'Item access denied' using errcode='42501';
  end if;
  if c.kind='finAccounts' then
   if c.old_owner is not null and c.old_owner<>actor then
    raise exception 'Only the account owner may edit account settings' using errcode='42501';
   end if;
   if not c.deleted and (c.data->>'cur' is null or
      not coalesce(c.data->>'init','0') ~ '^-?\d{1,15}$') then
    raise exception 'Invalid account currency or opening balance' using errcode='22023';
   end if;
   if c.old_data is not null and (c.deleted or c.data->>'cur' is distinct from c.old_data->>'cur')
     and exists (select from public.items tx where tx.household_id=p_household and tx.kind='finTx' and not tx.deleted
       and (tx.data->>'accId'=c.old_data->>'id' or tx.data->>'accTo'=c.old_data->>'id')) then
     raise exception 'An account with operations must be archived and retain its currency' using errcode='22023';
   end if;
  elsif c.kind='finTx' then
   if not c.deleted and not public.mp_finance_valid(c.data) then
    raise exception 'Invalid financial operation' using errcode='22023';
   end if;
   for account_ref in
    select distinct ref from unnest(array[c.old_data->>'accId',c.old_data->>'accTo',
      c.data->>'accId',c.data->>'accTo']) as refs(ref) where nullif(ref,'') is not null
   loop
    if not exists(
     select from public.items a where a.household_id=p_household and a.id='finAccounts:'||account_ref
      and a.kind='finAccounts' and not a.deleted and (not a.private or a.owner_id=actor)
    ) and not exists(
     select from jsonb_array_elements(p_changes) item
     where item->>'id'='finAccounts:'||account_ref and item->>'kind'='finAccounts'
       and item->'expected'='null'::jsonb and item->'deleted'='false'::jsonb
       and not exists(select from public.items a where a.household_id=p_household and a.id='finAccounts:'||account_ref)
    ) then
     raise exception 'Account unavailable' using errcode='42501';
    end if;
   end loop;
  end if;
 end loop;
 return query select result.* from public.mp_sync_items_v2_internal(p_household,p_changes) result;
end;
$$;
revoke all on function public.mp_sync_items(uuid,jsonb) from public, anon;
grant execute on function public.mp_sync_items(uuid,jsonb) to authenticated;

-- One statement supplies items and the missing share of their balance in the same database snapshot.
-- The JSON projection exposes only a shared account ID, booking date and net minor units.
create or replace function public.mp_finance_snapshot(p_household uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
 select jsonb_build_object(
  'rows', (select coalesce(jsonb_agg(to_jsonb(item) order by item.id),'[]'::jsonb)
   from public.items item where item.household_id=p_household and (not item.private or item.owner_id=auth.uid())),
  'movements', (select coalesce(jsonb_agg(to_jsonb(net) order by net.account_id,net.date),'[]'::jsonb) from (
    select leg.account_id,tx.data->>'date' as date,sum(leg.delta)::text as delta
    from public.items tx
    cross join lateral public.mp_finance_legs(tx.data) leg
    join public.items shared on shared.household_id=tx.household_id and shared.id='finAccounts:'||leg.account_id
      and shared.kind='finAccounts' and not shared.deleted and not shared.private and shared.data->>'shared'='true'
    where tx.household_id=p_household and tx.kind='finTx' and not tx.deleted and tx.private and tx.owner_id<>auth.uid()
    group by leg.account_id,tx.data->>'date' having sum(leg.delta)<>0
   ) net))
 where auth.uid() is not null and public.is_member(p_household);
$$;
revoke all on function public.mp_finance_snapshot(uuid) from public, anon;
grant execute on function public.mp_finance_snapshot(uuid) to authenticated;
commit;
