-- Apply to an isolated project after supabase-stage3-ledger.sql. Existing records are not rewritten.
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
      when 'fee' then -(d->>'amount')::numeric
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
   d->>'type' in ('income','refund','adjust','expense','fee','transfer','save','unsave')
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

create or replace function public.mp_must_be_private(p_household uuid, p_kind text, d jsonb)
returns boolean language sql stable set search_path = '' as $$
  select coalesce(d->>'private' = 'true', false) or case p_kind
    when 'archiveItems' then true
    when 'trashItems' then true
    when 'log' then public.mp_private_ref(p_household, 'tasks', d->>'tid')
    when 'finAccounts' then d->>'shared' is distinct from 'true'
    when 'finTx' then public.mp_private_ref(p_household, 'finTx', d->>'refundOf')
      or coalesce(d->>'scope' = 'personal', false)
      or public.mp_private_ref(p_household, 'finAccounts', d->>'accId')
      or public.mp_private_ref(p_household, 'finAccounts', d->>'accTo')
      or public.mp_private_ref(p_household, 'finGoals', d->>'goalId')
      or public.mp_private_ref(p_household, 'finPay', d->>'payId')
      or public.mp_private_ref(p_household, 'wish', d->>'wishId')
    when 'finPay' then public.mp_private_ref(p_household, 'finAccounts', d->>'accId')
    when 'finGoals' then coalesce(d->>'family' = 'false', false)
      or public.mp_private_ref(p_household, 'finAccounts', d->>'accId')
      or public.mp_private_ref(p_household, 'wish', d->>'wishId')
    when 'finBudgets' then coalesce(d->>'scope' = 'personal', false)
    when 'tasks' then public.mp_private_ref(p_household, 'finPay', d->>'payId')
    when 'events' then public.mp_private_ref(p_household, 'wishLists', d->>'listId')
    when 'wish' then public.mp_private_ref(p_household, 'wishLists', d->>'listId')
    else false
  end;
$$;

create or replace function public.mp_finance32_guard() returns trigger
language plpgsql set search_path = '' as $$
declare
  source public.items%rowtype;
  account_record public.items%rowtype;
  account_ref text;
  total numeric;
  part jsonb;
  first_refund_date text;
begin
  if tg_op='UPDATE' and new.kind='finTx' and old.data->>'type'='expense' and not old.deleted then
    select coalesce(sum((item.data->>'amount')::numeric),0), min(item.data->>'date')
      into total, first_refund_date
      from public.items item where item.household_id=new.household_id and item.kind='finTx'
        and not item.deleted and item.data->>'refundOf'=old.data->>'id'
        and coalesce(item.data->>'status','posted')='posted';
    if total>0 and (new.deleted or new.data->>'type' is distinct from 'expense'
      or coalesce(new.data->>'status','posted')<>'posted'
      or new.data->>'cur' is distinct from old.data->>'cur'
      or new.data->>'date'>first_refund_date or coalesce((new.data->>'amount')::numeric,0)<total) then
      raise exception 'Review the linked refunds first' using errcode='22023';
    end if;
  end if;
  if new.deleted then return new; end if;
  if new.kind='finAccounts' then
    if tg_op='UPDATE' and not old.deleted and
       (coalesce(old.data->>'init','0') is distinct from coalesce(new.data->>'init','0')
        or coalesce(old.data->>'openedOn','') is distinct from coalesce(new.data->>'openedOn','')) then
      raise exception 'Use a separate reconciliation operation' using errcode='22023';
    end if;
    if nullif(new.data->>'openedOn','') is not null then perform (new.data->>'openedOn')::date; end if;
    return new;
  end if;
  if new.kind<>'finTx' then return new; end if;

  perform (new.data->>'date')::date;
  for account_ref in select distinct ref
    from unnest(array[new.data->>'accId',new.data->>'accTo']) ref
    where nullif(ref,'') is not null
  loop
    select * into account_record from public.items a where a.household_id=new.household_id
      and a.id='finAccounts:'||account_ref and a.kind='finAccounts' and not a.deleted;
    if not found then continue; end if; -- The enclosing RPC checks account existence and ownership.
    if nullif(account_record.data->>'openedOn','') is not null
       and (new.data->>'date')::date < (account_record.data->>'openedOn')::date then
      raise exception 'Operation precedes account opening' using errcode='22023';
    end if;
    if (account_ref=new.data->>'accId' and nullif(new.data->>'cur','') is not null and
        new.data->>'cur' is distinct from account_record.data->>'cur') or
       (account_ref=new.data->>'accTo' and nullif(new.data->>'toCur','') is not null and
        new.data->>'toCur' is distinct from account_record.data->>'cur') then
      raise exception 'The operation currency must match the account currency' using errcode='22023';
    end if;
  end loop;
  if new.data ? 'splits' then
    total := 0;
    for part in select value from jsonb_array_elements(new.data->'splits') loop
      if new.data->>'type'<>'expense' or coalesce(part->>'amount','') !~ '^[1-9][0-9]{0,14}$'
        or nullif(part->>'catId','') is null then
        raise exception 'Invalid split' using errcode='22023';
      end if;
      total := total+(part->>'amount')::numeric;
    end loop;
    if total>0 and total<>(new.data->>'amount')::numeric then
      raise exception 'Split amounts must sum to operation amount' using errcode='22023';
    end if;
  end if;
  if nullif(new.data->>'refundOf','') is not null then
    select * into source from public.items item where item.household_id=new.household_id
      and item.id='finTx:'||(new.data->>'refundOf') and item.kind='finTx' and not item.deleted
      and (not item.private or item.owner_id=auth.uid());
    if not found or new.id=source.id or source.data->>'type' is distinct from 'expense'
       or new.data->>'type' is distinct from 'refund'
       or coalesce(source.data->>'status','posted')<>'posted'
       or source.data->>'cur' is distinct from new.data->>'cur'
       or source.data->>'date'>new.data->>'date' then
      raise exception 'Refund source unavailable' using errcode='22023';
    end if;
    if coalesce(new.data->>'status','posted')='posted' then
      select coalesce(sum((item.data->>'amount')::numeric),0) into total
      from public.items item where item.household_id=new.household_id and item.kind='finTx'
       and item.id<>new.id and not item.deleted and item.data->>'refundOf'=source.data->>'id'
       and coalesce(item.data->>'status','posted')='posted';
      if total+(new.data->>'amount')::numeric>(source.data->>'amount')::numeric then
        raise exception 'Refund exceeds remaining amount' using errcode='22023';
      end if;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.mp_finance32_guard() from public, anon, authenticated;
drop trigger if exists finance32_guard on public.items;
create trigger finance32_guard before insert or update on public.items
for each row execute function public.mp_finance32_guard();
commit;
