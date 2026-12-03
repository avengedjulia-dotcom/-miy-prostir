-- Apply after supabase-stage33-reserves.sql on a test project. No existing records are converted.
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
    when 'finPay' then public.mp_private_ref(p_household, 'finAccounts', d->>'accId')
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
    when 'wish' then public.mp_private_ref(p_household, 'wishLists', d->>'listId')
    else false
  end;
$$;

create or replace function public.mp_sync_items_v2_internal(p_household uuid, p_changes jsonb)
returns table(id text, revision integer, deleted boolean, private boolean)
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  change record;
  changed public.items%rowtype;
begin
  if actor is null or not public.is_member(p_household) then
    raise exception 'Household access denied' using errcode = '42501';
  end if;

  -- Serialize complete changesets in this household, including derived privacy.
  perform 1 from public.households h where h.id = p_household for update;
  perform 1 from public.members m where m.household_id = p_household and m.user_id = actor for share;
  if not found then raise exception 'Household access denied' using errcode = '42501'; end if;

  for change in
    select c.* from jsonb_to_recordset(p_changes)
      as c(id text, kind text, data jsonb, private boolean, deleted boolean, expected integer)
    order by c.id
  loop
    if change.kind is null or change.kind not in (
      'people','finSet','finCats','finAccounts','finGoals','finPay','finBudgets','finReserves','finDebts','finShared','wishLists',
      'tasks','events','shop','stock','recipes','menu','templates','wish','notes','hist',
      'log','finTx','homeItems','trashItems','archiveItems'
    ) or change.private is null or change.deleted is null
      or change.id is null or length(change.id) > 300
      or split_part(change.id, ':', 1) <> change.kind
      or position(':' in change.id) = 0
      or (not change.deleted and (
        jsonb_typeof(change.data) is distinct from 'object'
        or change.data->>'id' is distinct from substring(change.id from length(change.kind)+2)
      ))
    then raise exception 'Invalid item' using errcode = '22023'; end if;

    if change.kind = 'people' and exists (
      select 1 from public.items i where i.household_id=p_household and i.id=change.id
      and nullif(i.data->>'uid','') is not null and i.data->>'uid'<>actor::text
      and (change.deleted or i.data->>'uid' is distinct from change.data->>'uid')
    ) then raise exception 'Member identity cannot be changed' using errcode = '42501'; end if;

    if change.kind = 'people' and not change.deleted and nullif(change.data->>'uid','') is not null
      and change.data->>'uid' <> actor::text
      and not exists (
        select 1 from public.items i where i.household_id=p_household and i.id=change.id
        and i.data->>'uid'=change.data->>'uid'
      )
    then raise exception 'Invalid member identity' using errcode = '42501'; end if;

    if change.expected is not null and not change.deleted and exists (
      select 1 from public.items i where i.household_id=p_household and i.id=change.id
      and not i.private and i.owner_id<>actor and change.private
    ) then
      raise exception 'Only the item owner can change visibility' using errcode = '42501';
    end if;

    if change.expected is null then
      if change.deleted then raise exception 'Invalid deletion' using errcode = '22023'; end if;
      insert into public.items as i (household_id,id,kind,owner_id,data,private)
      values (p_household, change.id, change.kind, actor, change.data, change.private)
      on conflict on constraint items_pkey do nothing returning i.* into changed;
    else
      update public.items i
      set data = case when change.deleted then '{}'::jsonb else change.data end,
          deleted = change.deleted,
          private = case when change.deleted then i.private else change.private end
      where i.household_id = p_household and i.id = change.id and i.kind = change.kind
        and i.revision = change.expected
        and (not i.private or i.owner_id = actor)
        and (change.deleted or i.private = change.private or i.owner_id = actor)
      returning i.* into changed;
    end if;

    if not found then raise exception 'Item changed or is no longer writable' using errcode = '40001'; end if;
    id := changed.id;
    revision := changed.revision;
    deleted := changed.deleted;
    private := changed.private;
    return next;
  end loop;

  if exists (
    select 1 from public.items i
    where i.household_id = p_household and not i.deleted and not i.private
      and public.mp_must_be_private(p_household,i.kind,i.data)
  ) then
    raise exception 'A linked item must be private. Review its visibility and owner.' using errcode = '23514';
  end if;
end;
$$;

create or replace function public.mp_finance_legs(d jsonb)
returns table(leg integer, account_id text, delta numeric)
language sql immutable set search_path = '' as $$
  select movement.leg, movement.account_id, movement.delta
  from (values
    (1, nullif(d->>'accId',''), case d->>'type'
      when 'debtIn' then (d->>'amount')::numeric
      when 'debtOut' then -(d->>'amount')::numeric
      when 'settlementIn' then (d->>'amount')::numeric
      when 'settlementOut' then -(d->>'amount')::numeric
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
      when d->>'type'='debtIn' then -(d->>'principal')::numeric
      when d->>'type'='debtOut' then (d->>'principal')::numeric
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
   d->>'type' in ('income','refund','adjust','expense','fee','transfer','save','unsave','debtIn','debtOut','settlementIn','settlementOut')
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

create or replace function public.mp_reserve_positions(p_household uuid, book jsonb, asof date, p_private boolean, p_owner uuid, excluded text default null)
returns table(bucket text, amount numeric)
language sql stable set search_path = '' as $$
 with expenses as (
   select e.id,e.data from public.items e
   where e.household_id=p_household and e.kind='finTx' and not e.deleted and e.id is distinct from excluded
     and e.private=p_private and (not p_private or e.owner_id=p_owner)
     and (e.data->>'type'='expense' or e.data->>'type'='debtOut' and e.data->>'debtRole'='repay') and e.data->>'accId'=book->>'accId' and (e.data->>'date')::date<=asof
     and coalesce(e.data->>'status','posted')='posted' and jsonb_array_length(coalesce(e.data->'reserveParts','[]'))>0
 ),
 refunded as (
   select e.id,coalesce(sum((r.data->>'amount')::numeric),0) as total
   from expenses e left join public.items r on r.household_id=p_household and r.kind='finTx'
    and not r.deleted and r.private=p_private and (not p_private or r.owner_id=p_owner)
    and r.data->>'type'='refund' and r.data->>'accId'=book->>'accId' and 'finTx:'||(r.data->>'refundOf')=e.id
    and (r.data->>'date')::date<=asof and coalesce(r.data->>'status','posted')='posted'
   group by e.id
 ),
 legs as (
   select leg->>'id' as id,(leg->>'delta')::numeric as delta
   from jsonb_array_elements(book->'events') event
   cross join lateral jsonb_array_elements(event->'legs') leg
   where (event->>'date')::date<=asof
   union all
   select part->>'id',-(part->>'amount')::numeric+
    case when coalesce(book->'buckets'->(part->>'id')->>'restore','true')='false' then 0 else
     trunc((part->>'amount')::numeric*least(refunded.total,(e.data->>'amount')::numeric)/(e.data->>'amount')::numeric) end
   from expenses e join refunded on refunded.id=e.id
   cross join lateral jsonb_array_elements(e.data->'reserveParts') part
 )
 select id,sum(delta) from legs group by id;
$$;

create or replace function public.mp_reserve_validate_expense(p_household uuid, tx public.items, asof date)
returns void language plpgsql set search_path = '' as $$
declare
 b public.items%rowtype;
 part jsonb;
 total numeric := 0;
 available numeric;
begin
 if tx.deleted or not tx.data ? 'reserveParts' then return; end if;
 if jsonb_typeof(tx.data->'reserveParts') is distinct from 'array' then
  raise exception 'Invalid reserve allocation' using errcode='22023';
 end if;
 if jsonb_array_length(tx.data->'reserveParts')=0 then return; end if;
 select * into b from public.items book where book.household_id=p_household and book.kind='finReserves' and not book.deleted
  and book.id='finReserves:'||(tx.data->>'accId');
 if not found or b.private<>tx.private or (b.private and b.owner_id<>tx.owner_id)
    or b.data->>'cur' is distinct from tx.data->>'cur' then
  raise exception 'Reserve unavailable' using errcode='42501';
 end if;
 if tx.data->>'type'='debtOut' and tx.data->>'status'='cancelled' then return; end if;
 if not (tx.data->>'type'='expense' or tx.data->>'type'='debtOut' and tx.data->>'debtRole'='repay')
   or coalesce(tx.data->>'status','posted')<>'posted'
   or (tx.data->>'date')::date>asof+1
   or (select count(distinct p->>'id') from jsonb_array_elements(tx.data->'reserveParts') p)<>jsonb_array_length(tx.data->'reserveParts') then
  raise exception 'Invalid reserve allocation' using errcode='22023';
 end if;
 for part in select value from jsonb_array_elements(tx.data->'reserveParts') loop
  if coalesce(part->>'amount','') !~ '^[1-9][0-9]{0,14}$'
   or b.data->'buckets'->(part->>'id')->>'kind' is distinct from 'envelope' then
   raise exception 'Invalid reserve allocation' using errcode='22023';
  end if;
  select amount into available
   from public.mp_reserve_positions(p_household,b.data,greatest(asof,(tx.data->>'date')::date),b.private,b.owner_id,tx.id)
   where bucket=part->>'id';
  if coalesce(available,0)<(part->>'amount')::numeric then
   raise exception 'Insufficient reserve position' using errcode='40001';
  end if;
  total:=total+(part->>'amount')::numeric;
 end loop;
 if total>(tx.data->>'amount')::numeric then
  raise exception 'Reserve allocation exceeds expense' using errcode='22023';
 end if;
end;
$$;

create or replace function public.mp_obligation_member(p_household uuid, p_person text)
returns uuid language sql stable set search_path = '' as $$
 select member.user_id from public.items person join public.members member on member.household_id=person.household_id
   and member.user_id::text=person.data->>'uid'
 where person.household_id=p_household and person.id='people:'||p_person and not person.deleted and not person.private
 limit 1;
$$;

create or replace function public.mp_shared_visible(p_household uuid,p_id text)
returns boolean language sql stable security definer set search_path = '' as $$
 select public.is_member(p_household) and exists(
  select 1 from public.items item where item.household_id=p_household and item.id=p_id and item.kind='finShared'
   and (item.owner_id=auth.uid() or not item.private and exists(
    select 1 from jsonb_array_elements(coalesce(item.data->'shares','[]')) share
     where public.mp_obligation_member(p_household,share->>'id')=auth.uid())));
$$;
revoke all on function public.mp_shared_visible(uuid,text) from public, anon;
grant execute on function public.mp_shared_visible(uuid,text) to authenticated;

drop policy if exists items_select on public.items;
create policy items_select on public.items for select to authenticated using (
 public.is_member(household_id) and (not private or owner_id=auth.uid())
 and (kind<>'finShared' or public.mp_shared_visible(household_id,id))
);

create or replace function public.mp_finance_snapshot(p_household uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
 select jsonb_build_object(
  'rows', (select coalesce(jsonb_agg(to_jsonb(item) order by item.id),'[]'::jsonb)
   from public.items item where item.household_id=p_household and (not item.private or item.owner_id=auth.uid())
    and (item.kind<>'finShared' or public.mp_shared_visible(p_household,item.id))),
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

create or replace function public.mp_debt_check(p_household uuid,debt public.items,before_debt jsonb)
returns void language plpgsql set search_path = '' as $$
declare
 tx public.items%rowtype;
 opening numeric;
 borrowed numeric:=0;
 repaid numeric:=0;
 originated integer:=0;
 deposits integer:=0;
 forgiven numeric:=0;
 terms jsonb;
 part jsonb;
 linked public.items%rowtype;
 expected_end text;
begin
 if debt.deleted or coalesce(debt.data->>'opening','') !~ '^\d{1,15}$'
    or coalesce(debt.data->>'kind','') not in ('debt','loan','card','installment')
    or coalesce(debt.data->>'direction','') not in ('owed','receivable')
    or coalesce(debt.data->>'cur','') not in ('UAH','USD','EUR','GBP','PLN','JPY','KWD')
    or coalesce(debt.data->>'status','') not in ('active','archive')
    or coalesce(debt.data->>'start','') !~ '^\d{4}-\d{2}-\d{2}$' then
  raise exception 'Invalid obligation' using errcode='22023';
 end if;
 perform (debt.data->>'start')::date;
 if nullif(debt.data->>'due','') is not null and (debt.data->>'due')::date<(debt.data->>'start')::date then
  raise exception 'Invalid maturity date' using errcode='22023';
 end if;
 if before_debt is not null and exists(select 1 from unnest(array['opening','kind','cur','direction','scope','start']) key
   where before_debt->key is distinct from debt.data->key) then
  raise exception 'Obligation basis is immutable' using errcode='22023';
 end if;
 if nullif(debt.data->>'accId','') is not null then
  select * into linked from public.items a where a.household_id=p_household and a.id='finAccounts:'||(debt.data->>'accId') and not a.deleted;
  if not found or linked.data->>'cur' is distinct from debt.data->>'cur' or linked.private and linked.owner_id<>debt.owner_id then
   raise exception 'Obligation account unavailable' using errcode='42501';
  end if;
  if linked.data->>'type'='credit' and exists(select 1 from public.items other
    where other.household_id=p_household and other.kind='finDebts' and not other.deleted and other.id<>debt.id
      and other.data->>'accId'=linked.data->>'id' and other.data->>'status'<>'archive') then
   raise exception 'The credit account already represents another obligation' using errcode='22023';
  end if;
 end if;
 if nullif(debt.data->>'reserveId','') is not null and not exists(
  select 1 from public.items book where book.household_id=p_household and book.kind='finReserves' and not book.deleted
   and book.id='finReserves:'||(debt.data->>'reserveAccountId') and book.data->>'cur'=debt.data->>'cur'
   and (not book.private or debt.private and book.owner_id=debt.owner_id)
   and book.data->'buckets'->(debt.data->>'reserveId')->>'kind'='envelope') then
  raise exception 'Obligation reserve unavailable' using errcode='42501';
 end if;
 opening:=(debt.data->>'opening')::numeric;
 if debt.data->>'kind'='installment' and (
    coalesce(debt.data->>'cost','') !~ '^[1-9][0-9]{0,14}$' or coalesce(debt.data->>'deposit','') !~ '^\d{1,15}$'
    or (debt.data->>'cost')::numeric<>(debt.data->>'deposit')::numeric+opening or opening<=0) then
  raise exception 'Invalid installment funding' using errcode='22023';
 end if;
 terms:=coalesce(debt.data->'terms','[]');
 if jsonb_typeof(terms) is distinct from 'array' or jsonb_array_length(terms)>360 or
   (select count(distinct term->>'id') from jsonb_array_elements(terms) term)<>jsonb_array_length(terms) then
  raise exception 'Invalid schedule' using errcode='22023';
 end if;
 if exists(select 1 from jsonb_array_elements(terms) term where coalesce(term->>'date','') !~ '^\d{4}-\d{2}-\d{2}$'
   or (term->>'date')::date<(debt.data->>'start')::date or exists(select 1 from unnest(array['principal','interest','fee']) component
    where coalesce(term->>component,'') !~ '^\d{1,15}$')) then
  raise exception 'Invalid schedule components' using errcode='22023';
 end if;
 if (select count(distinct charge->>'id') from jsonb_array_elements(coalesce(debt.data->'charges','[]')) charge)
   <>jsonb_array_length(coalesce(debt.data->'charges','[]')) then
  raise exception 'Repeated obligation adjustment' using errcode='22023';
 end if;
 for part in select value from jsonb_array_elements(coalesce(debt.data->'charges','[]')) loop
  if coalesce(part->>'amount','') !~ '^[1-9][0-9]{0,14}$'
   or coalesce(part->>'kind','') not in ('forgive','interest','fee') then
   raise exception 'Invalid obligation adjustment' using errcode='22023';
  end if;
  if part->>'kind'='forgive' then forgiven:=forgiven+(part->>'amount')::numeric; end if;
 end loop;
 if before_debt ? 'charges' and exists(select 1 from jsonb_array_elements(before_debt->'charges') charge
   where not coalesce(debt.data->'charges','[]') @> jsonb_build_array(charge)) then
  raise exception 'Obligation adjustments must be retained' using errcode='22023';
 end if;
 for tx in select * from public.items item where item.household_id=p_household and item.kind='finTx' and not item.deleted
   and item.data->>'debtId'=debt.data->>'id'
 loop
  if tx.private<>debt.private or tx.private and tx.owner_id<>debt.owner_id
    or tx.data->>'cur' is distinct from debt.data->>'cur'
    or (tx.data->>'date')::date<(debt.data->>'start')::date
    or coalesce(tx.data->>'debtRole','') not in ('originate','repay','deposit')
    or coalesce(tx.data->>'principal','') !~ '^\d{1,15}$'
    or coalesce(tx.data->>'interest','') !~ '^\d{1,15}$'
    or coalesce(tx.data->>'fee','') !~ '^\d{1,15}$' then
   raise exception 'Invalid obligation movement' using errcode='22023';
  end if;
  expected_end:=case when (debt.data->>'direction'='owed')=(tx.data->>'debtRole'='originate') and tx.data->>'debtRole'<>'deposit'
    then 'debtIn' else 'debtOut' end;
  if tx.data->>'type' is distinct from expected_end or
    (tx.data->>'principal')::numeric+(tx.data->>'interest')::numeric+(tx.data->>'fee')::numeric<>(tx.data->>'amount')::numeric or
    nullif(tx.data->>'accTo','') is distinct from (case when linked.data->>'type'='credit' and debt.data->>'direction'='owed'
     and tx.data->>'debtRole'<>'deposit' then linked.data->>'id' end) then
   raise exception 'Invalid obligation posting' using errcode='22023';
  end if;
  if coalesce(tx.data->>'status','posted')<>'posted' then continue; end if;
  if nullif(tx.data->>'termId','') is not null and not (tx.data->>'termId'='due' and debt.data->>'kind'='debt'
    or exists(select 1 from jsonb_array_elements(terms) term where term->>'id'=tx.data->>'termId' and coalesce(term->>'cancelled','false')<>'true')) then
   raise exception 'The scheduled payment is unavailable' using errcode='22023';
  end if;
  if tx.data->>'debtRole'='originate' then
   originated:=originated+1;
   borrowed:=borrowed+(tx.data->>'principal')::numeric;
   if opening<>0 or tx.data->>'amount'<>tx.data->>'principal' then raise exception 'Duplicate originating balance' using errcode='22023'; end if;
  elsif tx.data->>'debtRole'='deposit' then
   deposits:=deposits+1;
   if debt.data->>'kind'<>'installment' or tx.data->>'principal' is distinct from debt.data->>'deposit' or tx.data->>'amount'<>tx.data->>'principal' then
    raise exception 'Invalid installment deposit' using errcode='22023';
   end if;
  else repaid:=repaid+(tx.data->>'principal')::numeric;
  end if;
 end loop;
 if originated>1 or deposits>1 or opening+borrowed<repaid+forgiven or
    debt.data->>'status'='archive' and opening+borrowed<>repaid+forgiven then
  raise exception 'Obligation principal is already committed' using errcode='40001';
 end if;
end;
$$;

create or replace function public.mp_shared_check(p_household uuid, shared public.items, before_share jsonb, actor uuid)
returns void language plpgsql set search_path = '' as $$
declare
 payer text:=shared.data->>'payer';
 person text;
 share jsonb;
 payment jsonb;
 old_payment jsonb;
 settlement_total numeric;
begin
 if shared.deleted or coalesce(shared.data->>'amount','') !~ '^[1-9][0-9]{0,14}$'
   or jsonb_typeof(shared.data->'shares') is distinct from 'array'
   or jsonb_typeof(shared.data->'settlements') is distinct from 'array'
   or exists(select key from jsonb_object_keys(shared.data) key
     where key not in ('id','title','scope','cur','amount','date','payer','method','catId','shares','settlements','status'))
   or (not shared.private and not public.mp_shared_visible(p_household,shared.id)) then
  raise exception 'Invalid shared expense' using errcode='42501';
 end if;
 if (before_share is null and actor<>shared.owner_id)
  or (not shared.private and public.mp_obligation_member(p_household,payer) is distinct from shared.owner_id) then
  raise exception 'Payer unavailable' using errcode='42501';
 end if;
 if coalesce(before_share->'settlements','[]')<>'[]'::jsonb then
  if before_share-'settlements' is distinct from shared.data-'settlements' or
    exists(select 1 from jsonb_array_elements(before_share->'settlements') old
     where not exists(select 1 from jsonb_array_elements(shared.data->'settlements') new
       where new->>'id'=old->>'id')) then
   raise exception 'Settled shares must be retained' using errcode='22023';
  end if;
 elsif before_share is not null and actor<>shared.owner_id and before_share-'settlements' is distinct from shared.data-'settlements' then
  raise exception 'Only the payer can edit shares' using errcode='42501';
 end if;
 if jsonb_array_length(shared.data->'shares')<2 or
   (select count(distinct share_row->>'id') from jsonb_array_elements(shared.data->'shares') share_row)<>jsonb_array_length(shared.data->'shares') or
   not exists(select 1 from jsonb_array_elements(shared.data->'shares') share_row where share_row->>'id'=payer) then
  raise exception 'Invalid shares' using errcode='22023';
 end if;
 for share in select value from jsonb_array_elements(shared.data->'shares') loop
  if coalesce(share->>'amount','') !~ '^\d{1,15}$'
   or exists(select key from jsonb_object_keys(share) key where key not in ('id','amount'))
   or (not shared.private and public.mp_obligation_member(p_household,share->>'id') is null) then
   raise exception 'Invalid share' using errcode='22023';
  end if;
  select coalesce(sum((s->>'amount')::numeric),0) into settlement_total
   from jsonb_array_elements(shared.data->'settlements') s
   where s->>'person'=share->>'id' and coalesce(s->>'cancelled','false')<>'true';
  if settlement_total>(share->>'amount')::numeric then raise exception 'Share already settled' using errcode='40001'; end if;
 end loop;
 if (select sum((s->>'amount')::numeric) from jsonb_array_elements(shared.data->'shares') s)<>(shared.data->>'amount')::numeric
  or (select count(distinct s->>'id') from jsonb_array_elements(shared.data->'settlements') s)<>jsonb_array_length(shared.data->'settlements') then
  raise exception 'Shares or settlements do not balance' using errcode='22023';
 end if;
 for payment in select value from jsonb_array_elements(shared.data->'settlements') loop
  person:=payment->>'person';
  if person=payer or coalesce(payment->>'amount','') !~ '^[1-9][0-9]{0,14}$'
   or not exists(select 1 from jsonb_array_elements(shared.data->'shares') s where s->>'id'=person)
   or exists(select key from jsonb_object_keys(payment) key where key not in ('id','person','amount','date','cancelled')) then
   raise exception 'Invalid settlement' using errcode='22023';
  end if;
  select value into old_payment from jsonb_array_elements(coalesce(before_share->'settlements','[]')) where value->>'id'=payment->>'id';
  if old_payment is not distinct from payment then continue; end if;
  if not shared.private and public.mp_obligation_member(p_household,person) is distinct from actor then
   raise exception 'Only a participant can change their own settlement' using errcode='42501';
  end if;
  if old_payment is not null and (old_payment-'cancelled' is distinct from payment-'cancelled'
    or coalesce(old_payment->>'cancelled','false')='true' or payment->>'cancelled' is distinct from 'true') then
   raise exception 'Previous settlement is immutable' using errcode='22023';
  end if;
  if not exists(select 1 from public.items tx where tx.household_id=p_household and tx.kind='finTx' and not tx.deleted
    and tx.owner_id=actor and tx.private and tx.data->>'type'='settlementOut'
    and tx.data->>'sharedId'=shared.data->>'id' and tx.data->>'settlementId'=payment->>'id'
    and tx.data->>'amount'=payment->>'amount' and tx.data->>'cur'=shared.data->>'cur' and tx.data->>'date'=payment->>'date'
    and coalesce(tx.data->>'status','posted')=(case when payment->>'cancelled'='true' then 'cancelled' else 'posted' end))
    or payment->>'cancelled'='true' and exists(select 1 from public.items receipt where receipt.household_id=p_household
      and receipt.kind='finTx' and not receipt.deleted and receipt.data->>'type'='settlementIn' and receipt.data->>'sharedId'=shared.data->>'id'
      and receipt.data->>'settlementId'=payment->>'id' and coalesce(receipt.data->>'status','posted')='posted') then
   raise exception 'Settlement movement is unavailable or already received' using errcode='40001';
  end if;
 end loop;
end;
$$;

create or replace function public.mp_obligation_tx_check(p_household uuid, tx public.items, prior jsonb)
returns void language plpgsql set search_path = '' as $$
declare
 shared public.items%rowtype;
 debt public.items%rowtype;
 payment jsonb;
 direction text;
 expected uuid;
begin
 if tx.deleted then
  if nullif(prior->>'debtId','') is not null or nullif(prior->>'sharedId','') is not null then
   raise exception 'Use a documented cancellation' using errcode='22023';
  end if;
  return;
 end if;
 if nullif(prior->>'debtId','') is not null and prior->>'debtId' is distinct from tx.data->>'debtId'
  or nullif(prior->>'sharedId','') is not null and prior->>'sharedId' is distinct from tx.data->>'sharedId' then
  raise exception 'Financial link cannot be replaced' using errcode='22023';
 end if;
 direction:=tx.data->>'type';
 if direction in ('debtIn','debtOut') or nullif(tx.data->>'debtId','') is not null then
  select * into debt from public.items item where item.household_id=p_household and item.id='finDebts:'||(tx.data->>'debtId') and not item.deleted;
  if not found or debt.private and debt.owner_id<>tx.owner_id or not coalesce(tx.data->>'status','posted') in ('posted','cancelled') then
   raise exception 'Obligation unavailable' using errcode='42501';
  end if;
  if prior is not null and nullif(prior->>'debtId','') is null and (
   prior->>'type' is distinct from (case when direction='debtIn' then 'income' else 'expense' end)
   or prior->>'amount' is distinct from tx.data->>'amount' or prior->>'accId' is distinct from tx.data->>'accId'
   or prior->>'date' is distinct from tx.data->>'date' or coalesce(prior->>'status','posted')<>'posted'
   or (select count(*) from unnest(array['sharedId','refundOf','payId','wishId']) key where nullif(prior->>key,'') is not null)>0
   or coalesce(prior->'shopIds','[]')<>'[]' or coalesce(prior->'reserveParts','[]')<>'[]') then
   raise exception 'Existing operation has another financial use' using errcode='22023';
  end if;
  if prior ? 'debtId' and prior->>'debtRole' is distinct from tx.data->>'debtRole' then
   raise exception 'Operation role cannot be changed' using errcode='22023';
  end if;
  perform public.mp_debt_check(p_household,debt,null);
 elsif direction in ('settlementIn','settlementOut') or nullif(tx.data->>'sharedId','') is not null then
  select * into shared from public.items item where item.household_id=p_household and item.id='finShared:'||(tx.data->>'sharedId') and not item.deleted;
  if not found or not public.mp_shared_visible(p_household,shared.id) then
   raise exception 'Shared expense unavailable' using errcode='42501';
  end if;
  if tx.data->>'sharedRole'='original' then
   if direction<>'expense' or not tx.private or tx.owner_id<>shared.owner_id or tx.data->>'amount' is distinct from shared.data->>'amount'
    or tx.data->>'cur' is distinct from shared.data->>'cur' or tx.data->>'date' is distinct from shared.data->>'date'
    or coalesce(tx.data->>'status','posted')<>'posted'
    or exists(select 1 from public.items item where item.household_id=p_household and item.kind='finTx' and not item.deleted
      and item.id<>tx.id and item.data->>'sharedId'=shared.data->>'id' and item.data->>'sharedRole'='original') then
    raise exception 'Original expense unavailable' using errcode='22023';
   end if;
   return;
  end if;
  select value into payment from jsonb_array_elements(shared.data->'settlements') where value->>'id'=tx.data->>'settlementId';
  expected:=case when shared.private then shared.owner_id when direction='settlementIn' then shared.owner_id
   else public.mp_obligation_member(p_household,payment->>'person') end;
  if not found or not tx.private or direction not in ('settlementIn','settlementOut') or tx.owner_id is distinct from expected
   or payment->>'amount' is distinct from tx.data->>'amount' or shared.data->>'cur' is distinct from tx.data->>'cur'
   or nullif(tx.data->>'accTo','') is not null or nullif(tx.data->>'debtId','') is not null
   or not exists(select 1 from public.items a where a.household_id=p_household and a.kind='finAccounts'
      and a.id='finAccounts:'||(tx.data->>'accId') and not a.deleted and a.private and a.owner_id=tx.owner_id)
   or direction='settlementOut' and (payment->>'date' is distinct from tx.data->>'date'
     or coalesce(tx.data->>'status','posted')<>(case when payment->>'cancelled'='true' then 'cancelled' else 'posted' end))
   or direction='settlementIn' and payment->>'cancelled'='true' and coalesce(tx.data->>'status','posted')='posted'
   or exists(select 1 from public.items item where item.household_id=p_household and item.kind='finTx' and not item.deleted
    and item.id<>tx.id and item.data->>'sharedId'=shared.data->>'id' and item.data->>'type'=direction
    and item.data->>'settlementId'=payment->>'id' and coalesce(item.data->>'status','posted')='posted') then
   raise exception 'Invalid or duplicate settlement movement' using errcode='22023';
  end if;
 end if;
end;
$$;

-- Wrap the existing locked, idempotent financial write and validate its complete candidate state.
do $$
begin
 if to_regprocedure('public.mp_sync_items_v33(uuid,jsonb)') is null then
  alter function public.mp_sync_items(uuid,jsonb) rename to mp_sync_items_v33;
 end if;
end;
$$;
revoke all on function public.mp_sync_items_v33(uuid,jsonb) from public, anon, authenticated;
create or replace function public.mp_sync_items(p_household uuid,p_changes jsonb)
returns table(id text,revision integer,deleted boolean,private boolean)
language plpgsql security definer set search_path = '' as $$
declare
 actor uuid:=auth.uid();
 old_rows jsonb;
 prior jsonb;
 requested jsonb;
 candidate public.items%rowtype;
begin
 if actor is null or not public.is_member(p_household) then raise exception 'Household access denied' using errcode='42501'; end if;
 perform 1 from public.households h where h.id=p_household for update;
 perform 1 from public.members m where m.household_id=p_household and m.user_id=actor for share;
 if not found then raise exception 'Household access denied' using errcode='42501'; end if;
 select jsonb_object_agg(item.id,jsonb_build_object('data',item.data,'revision',item.revision)) into old_rows
 from public.items item join jsonb_array_elements(p_changes) entry on entry->>'id'=item.id
 where item.household_id=p_household;
 return query select result.* from public.mp_sync_items_v33(p_household,p_changes) result;
 for requested in select value from jsonb_array_elements(p_changes) loop
  select * into candidate from public.items item where item.household_id=p_household and item.id=requested->>'id';
  if candidate.revision=(old_rows->candidate.id->>'revision')::integer then continue; end if;
  prior:=old_rows->candidate.id->'data';
  if candidate.kind='finDebts' then
   perform public.mp_debt_check(p_household,candidate,prior);
  elsif candidate.kind='finShared' then
   perform public.mp_shared_check(p_household,candidate,prior,actor);
  elsif candidate.kind='finTx' then
   perform public.mp_obligation_tx_check(p_household,candidate,prior);
  elsif candidate.kind='finAccounts' and prior is not null and exists(
   select 1 from public.items debt where debt.household_id=p_household and debt.kind='finDebts' and not debt.deleted
     and debt.data->>'accId'=coalesce(candidate.data->>'id',prior->>'id')
     and (candidate.deleted or candidate.data->>'cur' is distinct from prior->>'cur'
       or candidate.data->>'shared' is distinct from prior->>'shared'
       or (candidate.data->>'type'='credit') is distinct from (prior->>'type'='credit'))
  ) then
   raise exception 'The obligation account must retain its currency, visibility and credit status' using errcode='22023';
  end if;
 end loop;
end;
$$;

revoke all on function public.mp_obligation_member(uuid,text),
 public.mp_debt_check(uuid,public.items,jsonb), public.mp_shared_check(uuid,public.items,jsonb,uuid),
 public.mp_obligation_tx_check(uuid,public.items,jsonb),
 public.mp_sync_items(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.mp_sync_items(uuid,jsonb) to authenticated;
commit;
