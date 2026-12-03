-- Apply after supabase-stage32-operations.sql in an isolated test project.
-- Reserve journals are separate from the financial ledger. No existing data is rewritten.
begin;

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
      'people','finSet','finCats','finAccounts','finGoals','finPay','finBudgets','finReserves','wishLists',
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


-- Resolve and validate the complete result under the same household lock as the financial ledger.
create or replace function public.mp_reserve_positions(p_household uuid, book jsonb, asof date, p_private boolean, p_owner uuid, excluded text default null)
returns table(bucket text, amount numeric)
language sql stable set search_path = '' as $$
 with expenses as (
   select e.id,e.data from public.items e
   where e.household_id=p_household and e.kind='finTx' and not e.deleted and e.id is distinct from excluded
     and e.private=p_private and (not p_private or e.owner_id=p_owner)
     and e.data->>'type'='expense' and e.data->>'accId'=book->>'accId' and (e.data->>'date')::date<=asof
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

create or replace function public.mp_reserve_validate_book(p_household uuid, b public.items, before_book jsonb, asof date)
returns void language plpgsql set search_path = '' as $$
declare
 a public.items%rowtype;
 entry jsonb;
 leg jsonb;
 bucket jsonb;
 bucket_id text;
 prior_count integer := jsonb_array_length(coalesce(before_book->'events','[]'));
 event_count integer;
 event_index integer := 0;
 running_book jsonb;
 current_reserved numeric;
 old_reserved numeric;
 funding numeric;
 legacy numeric;
 book_accounts integer;
 bank_count integer;
 leg_count integer;
begin
 if b.deleted or jsonb_typeof(b.data->'events') is distinct from 'array' or jsonb_typeof(b.data->'buckets') is distinct from 'object'
  or b.id is distinct from ('finReserves:'||(b.data->>'accId')) then
  raise exception 'Invalid reserve book' using errcode='22023';
 end if;
 select * into a from public.items account where account.household_id=p_household and account.kind='finAccounts'
  and account.id='finAccounts:'||(b.data->>'accId') and not account.deleted;
 if not found or a.private<>b.private or (a.private and a.owner_id<>b.owner_id)
    or b.data->>'scope' is distinct from (case when a.private then 'personal' else 'family' end)
    or a.data->>'cur' is distinct from b.data->>'cur' then
  raise exception 'Reserve source unavailable' using errcode='42501';
 end if;
 if before_book is not null and exists(select from jsonb_object_keys(before_book->'buckets') k where not b.data->'buckets' ? k) then
  raise exception 'Reserve records must be archived' using errcode='22023';
 end if;

 select count(*) filter(where asset->>'status'<>'archive'),
        count(*) filter(where asset->>'mode'='bank' and asset->>'status'<>'archive')
 into book_accounts,bank_count from jsonb_each(b.data->'buckets') bucket(key,asset);
 if bank_count>0 and (book_accounts<>1 or a.data->>'type' not in ('savings','deposit')) then
  raise exception 'The savings account is already committed' using errcode='22023';
 end if;
 for bucket_id,bucket in select key,value from jsonb_each(b.data->'buckets') loop
  if bucket->>'id' is distinct from bucket_id or coalesce(bucket->>'kind','') not in ('envelope','fund')
    or coalesce(bucket->>'status','') not in ('active','done','archive')
    or coalesce(bucket->>'target','') !~ '^\d{1,15}$'
    or (before_book->'buckets' ? bucket_id and before_book->'buckets'->bucket_id->>'kind' is distinct from bucket->>'kind') then
   raise exception 'Invalid reserve bucket' using errcode='22023';
  end if;
  if not b.private and (public.mp_private_ref(p_household,'finGoals',bucket->>'goalId')
     or public.mp_private_ref(p_household,'wish',bucket->>'wishId')) then
   raise exception 'Reserve links must have the same visibility' using errcode='42501';
  end if;
  if before_book->'buckets' ? bucket_id and before_book->'buckets'->bucket_id->>'restore' is distinct from bucket->>'restore'
   and exists(select 1 from public.items tx
      cross join lateral jsonb_array_elements(coalesce(tx.data->'reserveParts','[]')) part
      where tx.household_id=p_household and tx.kind='finTx' and not tx.deleted and tx.data->>'accId'=b.data->>'accId'
       and part->>'id'=bucket_id) then
   raise exception 'Return policy is fixed after reserve usage' using errcode='22023';
  end if;
 end loop;

 event_count:=jsonb_array_length(b.data->'events');
 if event_count<prior_count or (
  select count(distinct e->>'id') from jsonb_array_elements(b.data->'events') e
 )<>event_count then raise exception 'Reserve journal must be append-only' using errcode='22023'; end if;
 select coalesce(sum(movement.delta),0)+coalesce((a.data->>'init')::numeric,0) into funding
 from public.items tx cross join lateral public.mp_finance_legs(tx.data) movement
 where tx.household_id=p_household and tx.kind='finTx' and not tx.deleted
  and movement.account_id=b.data->>'accId' and tx.data->>'date'<=asof::text
  and tx.data->>'date'>=coalesce(nullif(a.data->>'openedOn',''),'0001-01-01');
 if coalesce(nullif(a.data->>'openedOn',''),'0001-01-01')>asof::text or
    a.data->>'archived'='true' or a.data->>'inAvail'='false' or a.data->>'type'='credit' then funding:=0; end if;
 with previous_savings as (
  select sum(case when tx.data->>'type'='save' then (tx.data->>'amount')::numeric else -(tx.data->>'amount')::numeric end) as outstanding,
    array_agg(distinct coalesce(tx.data->>'accId','')) filter(where tx.data->>'type'='save') as sources
  from public.items tx
  where tx.household_id=p_household and tx.kind='finTx' and not tx.deleted
    and tx.private=b.private and (not b.private or tx.owner_id=b.owner_id)
    and (tx.data->>'type'='save' and nullif(tx.data->>'accTo','') is null
     or tx.data->>'type'='unsave' and nullif(tx.data->>'accId','') is null)
    and coalesce(tx.data->>'status','posted')='posted' and tx.data->>'date'<=asof::text
  group by tx.data->>'goalId',coalesce(tx.data->>'cur',b.data->>'cur')
 )
 select case when coalesce(bool_or(outstanding>0 and (cardinality(sources)<>1 or ''=any(sources))),false)
   then null
   else coalesce(sum(outstanding) filter(where outstanding>0 and (b.data->>'accId')=any(sources)),0) end
 into legacy from previous_savings;

 running_book:=jsonb_set(b.data,'{events}',coalesce(before_book->'events','[]'));
 for entry in select value from jsonb_array_elements(b.data->'events') loop
  if event_index<prior_count then
   if entry is distinct from (before_book->'events'->event_index) then
    raise exception 'Reserve journal must be append-only' using errcode='22023';
   end if;
  else
   if jsonb_typeof(entry->'legs') is distinct from 'array'
    or coalesce(entry->>'id','') !~ '^[A-Za-z0-9_-]{1,100}$'
    or coalesce(entry->>'date','') !~ '^\d{4}-\d{2}-\d{2}$'
    or (entry->>'date')::date>asof+1 or bank_count>0 then
    raise exception 'Invalid reserve movement' using errcode='22023';
   end if;
   leg_count:=jsonb_array_length(entry->'legs');
   if leg_count not between 1 and 2 or
    (select count(distinct x->>'id') from jsonb_array_elements(entry->'legs') x)<>leg_count then
    raise exception 'Invalid reserve movement' using errcode='22023';
   end if;
   for leg in select value from jsonb_array_elements(entry->'legs') loop
    if coalesce(leg->>'delta','') !~ '^-?[1-9][0-9]{0,14}$' or
       not b.data->'buckets' ? (leg->>'id') then
     raise exception 'Invalid reserve leg' using errcode='22023';
    end if;
   end loop;
   if leg_count=2 and (select sum((x->>'delta')::numeric) from jsonb_array_elements(entry->'legs') x)<>0 then
    raise exception 'A reserve transfer must balance' using errcode='22023';
   end if;
   select coalesce(sum(greatest(0,amount)),0) into old_reserved
    from public.mp_reserve_positions(p_household,running_book,greatest(asof,(entry->>'date')::date),b.private,b.owner_id);
   running_book:=jsonb_set(running_book,'{events}',running_book->'events'||jsonb_build_array(entry));
   if exists(select 1 from public.mp_reserve_positions(p_household,running_book,greatest(asof,(entry->>'date')::date),b.private,b.owner_id) pos
       join jsonb_array_elements(entry->'legs') x on x->>'id'=pos.bucket where (x->>'delta')::numeric<0 and pos.amount<0) then
    raise exception 'Insufficient reserve position' using errcode='22023';
   end if;
   select coalesce(sum(greatest(0,amount)),0) into current_reserved
    from public.mp_reserve_positions(p_household,running_book,greatest(asof,(entry->>'date')::date),b.private,b.owner_id);
   if current_reserved>old_reserved and (legacy is null or current_reserved+legacy>funding) then
    raise exception 'Insufficient available account balance' using errcode='22023';
   end if;
  end if;
  event_index:=event_index+1;
 end loop;
 if exists(select 1 from public.mp_reserve_positions(p_household,b.data,asof,b.private,b.owner_id) position
   where b.data->'buckets'->position.bucket->>'status'='archive'
    and coalesce(before_book->'buckets'->position.bucket->>'status','active')<>'archive'
    and position.amount<>0) then
  raise exception 'Release the reserve before archiving' using errcode='22023';
 end if;
 if bank_count>0 and (legacy is null or legacy>0 or exists(select 1 from public.mp_reserve_positions(p_household,b.data,asof,b.private,b.owner_id) where amount<>0)) then
  raise exception 'Bank savings and virtual reserves overlap' using errcode='22023';
 end if;
end;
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
 if tx.data->>'type'<>'expense' or coalesce(tx.data->>'status','posted')<>'posted'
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

-- Keep the existing atomic RPC available only to this wrapper. Preserve its revision and retry semantics.
do $$
begin
 if to_regprocedure('public.mp_sync_items_v32(uuid,jsonb)') is null then
  alter function public.mp_sync_items(uuid,jsonb) rename to mp_sync_items_v32;
 end if;
end;
$$;
revoke all on function public.mp_sync_items_v32(uuid,jsonb) from public, anon, authenticated;
revoke all on function public.mp_sync_items_v2_internal(uuid,jsonb) from public, anon, authenticated;

create or replace function public.mp_sync_items(p_household uuid, p_changes jsonb)
returns table(id text,revision integer,deleted boolean,private boolean)
language plpgsql security definer set search_path = '' as $$
declare
 candidate public.items%rowtype;
 previous jsonb;
 change jsonb;
 asof date := timezone('Europe/Kyiv',now())::date;
 actor uuid := auth.uid();
begin
 if actor is null or not public.is_member(p_household) then
  raise exception 'Household access denied' using errcode='42501';
 end if;
 perform 1 from public.households h where h.id=p_household for update;
 perform 1 from public.members m where m.household_id=p_household and m.user_id=actor for share;
 if not found then raise exception 'Household access denied' using errcode='42501'; end if;

 select jsonb_object_agg(item.id,jsonb_build_object('data',item.data,'revision',item.revision)) into previous
 from public.items item join jsonb_array_elements(p_changes) requested on requested->>'id'=item.id
 where item.household_id=p_household;
 return query select result.* from public.mp_sync_items_v32(p_household,p_changes) result;

 for change in select value from jsonb_array_elements(p_changes) loop
  select * into candidate from public.items item where item.household_id=p_household and item.id=change->>'id';
  if candidate.revision=(previous->candidate.id->>'revision')::integer then continue; end if;
  if candidate.kind='finReserves' then
   perform public.mp_reserve_validate_book(p_household,candidate,previous->candidate.id->'data',asof);
  elsif candidate.kind='finTx' then
   perform public.mp_reserve_validate_expense(p_household,candidate,asof);
  elsif candidate.kind='finAccounts' and exists(
   select from public.items book where book.household_id=p_household and book.kind='finReserves' and not book.deleted
    and book.data->>'accId'=coalesce(candidate.data->>'id',previous->candidate.id->'data'->>'id')
    and (candidate.deleted or candidate.private<>book.private or candidate.data->>'cur' is distinct from book.data->>'cur')
  ) then
   raise exception 'An account with reserve history must retain its currency and visibility' using errcode='22023';
  end if;
 end loop;
end;
$$;
revoke all on function public.mp_reserve_positions(uuid,jsonb,date,boolean,uuid,text),
 public.mp_reserve_validate_book(uuid,public.items,jsonb,date), public.mp_reserve_validate_expense(uuid,public.items,date)
 from public, anon, authenticated;
revoke all on function public.mp_sync_items(uuid,jsonb) from public, anon;
grant execute on function public.mp_sync_items(uuid,jsonb) to authenticated;
commit;
