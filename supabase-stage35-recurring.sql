-- Apply after supabase-stage34-obligations.sql on an isolated test project.
-- Existing templates and transactions are unchanged.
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
    when 'wish' then public.mp_private_ref(p_household, 'wishLists', d->>'listId')
    else false
  end;
$$;

create or replace function public.mp_recurring_occurrence(series jsonb, occurrence date, respect_freeze boolean default true)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare
 rule jsonb;
 fixed jsonb;
 exception_row jsonb;
 anchor date;
 months integer;
 last_day date;
 selected_day integer;
 cadence integer;
 holds boolean;
begin
 fixed:=case when respect_freeze then series->'fixed'->occurrence::text end;
 exception_row:=series->'exceptions'->occurrence::text;
 if fixed is null then
  if occurrence<(series->>'start')::date or occurrence>nullif(series->>'end','')::date then return null; end if;
  select value into rule from jsonb_array_elements(series->'rules') where (value->>'since')::date<=occurrence
   order by value->>'since' desc limit 1;
  if not found then return null; end if;
  anchor:=(rule->>'start')::date;
  cadence:=(rule->>'every')::integer;
  if occurrence<anchor then return null; end if;
  case rule->>'unit'
   when 'once' then if occurrence<>anchor then return null; end if;
   when 'day' then if (occurrence-anchor)%cadence<>0 then return null; end if;
   when 'week' then if (occurrence-anchor)%(cadence*7)<>0 then return null; end if;
   when 'weekdays' then
    if not (rule->'weekdays') @> jsonb_build_array(extract(dow from occurrence)::integer)
      or ((occurrence-anchor+(extract(isodow from anchor)::integer-1))/7)%cadence<>0 then return null; end if;
   when 'month' then
    months:=(extract(year from occurrence)::integer-extract(year from anchor)::integer)*12
      +extract(month from occurrence)::integer-extract(month from anchor)::integer;
    last_day:=(date_trunc('month',occurrence::timestamp)+interval '1 month - 1 day')::date;
    selected_day:=least((rule->>'day')::integer,extract(day from last_day)::integer);
    if months%cadence<>0 or extract(day from occurrence)::integer<>selected_day then return null; end if;
   else return null;
  end case;
 end if;
 select exists(select 1 from jsonb_array_elements(coalesce(series->'holds','[]')) hold
  where occurrence>=(hold->>'from')::date and (hold->>'to' is null or occurrence<(hold->>'to')::date)) into holds;
 return jsonb_build_object('amount',coalesce(fixed->'amount',exception_row->'amount',rule->'amount'),
  'date',coalesce(fixed->>'date',exception_row->>'date',occurrence::text),
  'blocked',holds or coalesce(exception_row->>'skipped','false')='true'
     or (series->>'status' in ('cancelled','archive','paused') and occurrence>=coalesce(nullif(series->>'stopped','')::date,(series->>'start')::date))
     or (series->>'kind'='sub' and fixed is null and coalesce(exception_row->>'date',occurrence::text)<coalesce(nullif(series->>'trialEnd',''),'0001-01-01')));
end;
$$;

create or replace function public.mp_recurring_receipts(house uuid, series public.items, occurrence text, exclude text default null)
returns table(receipt text, amount numeric, complete boolean)
language sql stable set search_path = '' as $$
 select tx.id,(tx.data->>'amount')::numeric,coalesce(tx.data->>'seriesComplete','false')='true'
 from public.items tx where tx.household_id=house and tx.kind='finTx' and not tx.deleted
  and tx.id is distinct from exclude and tx.data->>'seriesId'=series.data->>'id' and tx.data->>'seriesKey'=occurrence
  and coalesce(tx.data->>'status','posted')='posted'
 union all
 select event->>'id',(event->'legs'->0->>'delta')::numeric,coalesce(event->>'seriesComplete','false')='true'
 from public.items book cross join lateral jsonb_array_elements(book.data->'events') event
 where book.household_id=house and book.kind='finReserves' and not book.deleted and event->>'id' is distinct from exclude
   and event->>'seriesId'=series.data->>'id' and event->>'seriesKey'=occurrence and not event ? 'reverses'
   and not exists(select 1 from jsonb_array_elements(book.data->'events') reverse_event where reverse_event->>'reverses'=event->>'id')
$$;

create or replace function public.mp_recurring_check_series(house uuid, series public.items, prior jsonb)
returns void language plpgsql set search_path = '' as $$
declare
 d jsonb:=series.data;
 rule jsonb;
 pair record;
 projected jsonb;
 book public.items%rowtype;
 linked public.items%rowtype;
begin
 if series.deleted or coalesce(d->>'kind','') not in ('sub','utilities','internet','insurance','rent','transfer','income','saving','pay') or
   coalesce(d->>'scope','') not in ('personal','family') or coalesce(d->>'status','') not in ('active','paused','cancelled','archive')
   or coalesce(d->>'cur','') not in ('UAH','USD','EUR','GBP','PLN','JPY','KWD')
   or coalesce(d->>'start','') !~ '^\d{4}-\d{2}-\d{2}$'
   or nullif(d->>'end','')::date<(d->>'start')::date
   or jsonb_typeof(d->'rules') is distinct from 'array' or jsonb_array_length(d->'rules') not between 1 and 200
   or jsonb_typeof(coalesce(d->'exceptions','{}')) is distinct from 'object'
   or jsonb_typeof(coalesce(d->'fixed','{}')) is distinct from 'object' then
  raise exception 'Invalid recurring series' using errcode='22023';
 end if;
 if prior->>'v'='35' and exists(select 1 from unnest(array['v','cur','start','kind']) field where prior->field is distinct from d->field) then
  raise exception 'Recurring series basis is immutable' using errcode='22023';
 end if;
 if (select count(distinct value->>'since') from jsonb_array_elements(d->'rules'))<>jsonb_array_length(d->'rules') then
  raise exception 'Repeated recurring rule date' using errcode='22023';
 end if;
 for rule in select value from jsonb_array_elements(d->'rules') loop
  if coalesce(rule->>'amount','') !~ '^[1-9][0-9]{0,14}$' or coalesce(rule->>'unit','') not in ('once','day','week','weekdays','month')
   or coalesce(rule->>'every','') !~ '^[1-9][0-9]{0,2}$' or (rule->>'every')::integer>120
   or coalesce(rule->>'since','') !~ '^\d{4}-\d{2}-\d{2}$' or coalesce(rule->>'start','') !~ '^\d{4}-\d{2}-\d{2}$'
   or (rule->>'start')::date<(d->>'start')::date or (rule->>'start')::date>(rule->>'since')::date
   or rule->>'unit'='month' and (coalesce(rule->>'day','') !~ '^\d{1,2}$' or (rule->>'day')::integer not between 1 and 31)
   or rule->>'unit'='weekdays' and (jsonb_typeof(rule->'weekdays') is distinct from 'array' or jsonb_array_length(rule->'weekdays')=0
      or exists(select 1 from jsonb_array_elements_text(rule->'weekdays') day where day !~ '^[0-6]$')) then
    raise exception 'Invalid recurrence rule' using errcode='22023';
  end if;
 end loop;
 if prior ? 'fixed' and exists(select 1 from jsonb_each(prior->'fixed') old
   where old.value is distinct from d->'fixed'->old.key) then
   raise exception 'Confirmed occurrence snapshots must be retained' using errcode='22023';
 end if;
 for pair in select key,value from jsonb_each(coalesce(d->'fixed','{}')) loop
  if prior->'fixed' ? pair.key then continue; end if;
  projected:=public.mp_recurring_occurrence(d,pair.key::date,false);
  if projected is null or projected->>'blocked'='true'
   or pair.value->>'amount' is distinct from projected->>'amount' or pair.value->>'date' is distinct from projected->>'date'
   or not (exists(select 1 from public.mp_recurring_receipts(house,series,pair.key))
    or exists(select 1 from public.items tx where tx.household_id=house and tx.kind='finTx' and not tx.deleted
      and tx.data->>'seriesId'=d->>'id' and tx.data->>'seriesKey'=pair.key
      and tx.data->>'status'='cancelled')
    or exists(select 1 from public.items rb cross join lateral jsonb_array_elements(rb.data->'events') event
      where rb.household_id=house and rb.kind='finReserves' and not rb.deleted
      and event->>'seriesId'=d->>'id' and event->>'seriesKey'=pair.key)) then
   raise exception 'Invalid confirmed occurrence snapshot' using errcode='22023';
  end if;
 end loop;
 if nullif(d->>'accId','') is not null then
  select * into linked from public.items item where item.household_id=house and item.id='finAccounts:'||(d->>'accId') and not item.deleted;
  if not found or linked.data->>'cur' is distinct from d->>'cur' or linked.private and linked.owner_id<>series.owner_id then
   raise exception 'Recurring account unavailable' using errcode='42501';
  end if;
 end if;
 if d->>'kind'='transfer' and (nullif(d->>'toId','') is null or d->>'toId'=d->>'accId' or not exists(
  select 1 from public.items a where a.household_id=house and a.id='finAccounts:'||(d->>'toId') and not a.deleted
   and (not a.private or a.owner_id=series.owner_id))) then
  raise exception 'Recurring transfer destination unavailable' using errcode='42501';
 end if;
 if d->>'kind'='saving' or nullif(d->>'reserveId','') is not null then
  select * into book from public.items item where item.household_id=house and item.kind='finReserves' and not item.deleted
   and item.id='finReserves:'||(d->>'reserveAccountId');
  if not found or (book.private and book.owner_id<>series.owner_id) or d->>'cur' is distinct from book.data->>'cur'
   or nullif(d->>'reserveId','') is null or not (book.data->'buckets' ? (d->>'reserveId'))
   or (d->>'kind'='saving' and series.private<>book.private) then
   raise exception 'Recurring reserve unavailable' using errcode='42501';
  end if;
 end if;
end;
$$;

create or replace function public.mp_recurring_check_total(house uuid, series public.items, key text)
returns void language plpgsql set search_path = '' as $$
declare
 frozen jsonb:=series.data->'fixed'->key;
 total numeric;
 partial numeric;
 completed integer;
begin
 if frozen is null then raise exception 'Missing occurrence snapshot' using errcode='22023'; end if;
 select coalesce(sum(amount),0),coalesce(sum(amount) filter(where not complete),0),count(*) filter(where complete)
 into total,partial,completed from public.mp_recurring_receipts(house,series,key);
 if completed>1 or completed=0 and total>(frozen->>'amount')::numeric
   or completed=1 and partial>=(frozen->>'amount')::numeric then
  raise exception 'The recurring occurrence is already paid' using errcode='40001';
 end if;
end;
$$;

create or replace function public.mp_recurring_check_tx(house uuid, tx public.items, prior jsonb)
returns void language plpgsql set search_path = '' as $$
declare
 series public.items%rowtype;
 key text:=tx.data->>'seriesKey';
 kind text;
 projected jsonb;
 old_series text:=nullif(prior->>'seriesId','');
 adopted boolean:=coalesce(tx.data->>'seriesAdopted','false')='true';
 immutable_fields text[]:=array['seriesId','seriesKey','seriesTarget','seriesComplete','seriesAdopted','payId','payDate'];
begin
 if tx.deleted and old_series is not null then raise exception 'Use recurring payment cancellation' using errcode='22023'; end if;
 if old_series is not null and nullif(tx.data->>'seriesId','') is null then
  if coalesce(prior->>'seriesAdopted','false')<>'true' or (tx.data-immutable_fields) is distinct from (prior-immutable_fields)
     or tx.data ?| immutable_fields then
   raise exception 'Only the link to an adopted operation can be removed' using errcode='22023';
  end if;
  return;
 end if;
 select * into series from public.items item where item.household_id=house and item.kind='finPay' and not item.deleted
  and item.id='finPay:'||coalesce(nullif(tx.data->>'seriesId',''),tx.data->>'payId') and item.data->>'v'='35';
 if not found and nullif(tx.data->>'seriesId','') is null then return; end if;
 if not found or tx.private<>series.private or tx.private and tx.owner_id<>series.owner_id then
  raise exception 'Recurring series unavailable' using errcode='42501';
 end if;
 kind:=case series.data->>'kind' when 'income' then 'income' when 'transfer' then 'transfer' when 'saving' then null else 'expense' end;
 if kind is null or tx.data->>'type' is distinct from kind or
   key is distinct from tx.data->>'payDate' or tx.data->>'seriesId' is distinct from tx.data->>'payId'
   or coalesce(key,'') !~ '^\d{4}-\d{2}-\d{2}$' or tx.data->>'cur' is distinct from series.data->>'cur'
   or nullif(tx.data->>'debtId','') is not null or nullif(tx.data->>'sharedId','') is not null
   or (kind='transfer' and tx.data->>'accTo' is distinct from series.data->>'toId')
   or coalesce(tx.data->>'status','posted') not in ('posted','cancelled') then
  raise exception 'Invalid recurring posting' using errcode='22023';
 end if;
 if old_series is not null then
  if (prior-ARRAY['status','reserveParts']) is distinct from (tx.data-ARRAY['status','reserveParts'])
    or coalesce(prior->>'status','posted')<>'posted' or tx.data->>'status' is distinct from 'cancelled'
    or coalesce(tx.data->'reserveParts','[]')<>'[]' then
   raise exception 'Recurring posting must be cancelled before correction' using errcode='22023';
  end if;
  return;
 end if;
 if (tx.data->>'date')::date>timezone('Europe/Kyiv',now())::date+1 then
  raise exception 'A projected receipt cannot be posted' using errcode='22023';
 end if;
 if adopted then
  if prior is null or (prior-immutable_fields) is distinct from (tx.data-immutable_fields)
   or exists(select 1 from unnest(immutable_fields) key where nullif(prior->>key,'') is not null) or nullif(prior->>'refundOf','') is not null
   or nullif(prior->>'debtId','') is not null or nullif(prior->>'sharedId','') is not null then
   raise exception 'Existing operation cannot be relinked' using errcode='22023';
  end if;
 elsif prior is not null then raise exception 'Operation already exists' using errcode='22023';
 end if;
 projected:=public.mp_recurring_occurrence(series.data,key::date);
 if projected is null or projected->>'blocked'='true' or tx.data->>'seriesTarget' is distinct from projected->>'amount' then
  raise exception 'Recurring occurrence unavailable' using errcode='22023';
 end if;
 perform public.mp_recurring_check_total(house,series,key);
end;
$$;

create or replace function public.mp_recurring_check_book(house uuid, book public.items,prior jsonb)
returns void language plpgsql set search_path = '' as $$
declare
 event jsonb;
 original jsonb;
 series public.items%rowtype;
 projected jsonb;
 key text;
 delta bigint;
 reverses text;
 index integer:=0;
begin
 if book.deleted then return; end if;
 for event in select value from jsonb_array_elements(book.data->'events') loop
  index:=index+1;
  if index<=jsonb_array_length(coalesce(prior->'events','[]')) then continue; end if;
  reverses:=nullif(event->>'reverses','');
  if reverses is not null then
   select value into original from jsonb_array_elements(book.data->'events') with ordinality orig(value,ord)
    where value->>'id'=reverses and ord<index;
   if original ? 'seriesId' then
    if event ? 'seriesId' or event->>'id' is distinct from ('undo-'||reverses)
     or jsonb_array_length(event->'legs')<>1
     or event->'legs'->0->>'id' is distinct from original->'legs'->0->>'id'
     or (event->'legs'->0->>'delta')::numeric<>-(original->'legs'->0->>'delta')::numeric
     or (select count(*) from jsonb_array_elements(book.data->'events') undo where undo->>'reverses'=reverses)>1 then
     raise exception 'Invalid savings reversal' using errcode='22023';
    end if;
   elsif exists(select 1 from jsonb_array_elements(book.data->'events') e where e->>'id'=reverses and e ? 'seriesId') then
    raise exception 'A savings reversal cannot precede its receipt' using errcode='22023';
   end if;
   continue;
  end if;
  if not event ? 'seriesId' then continue; end if;
  select * into series from public.items item where item.household_id=house and item.kind='finPay' and not item.deleted
   and item.id='finPay:'||(event->>'seriesId') and item.data->>'v'='35' and item.data->>'kind'='saving';
  if not found or series.private<>book.private or series.private and series.owner_id<>book.owner_id
    or 'finReserves:'||(series.data->>'reserveAccountId') is distinct from book.id
    or book.data->>'cur' is distinct from series.data->>'cur' then
   raise exception 'Recurring savings source unavailable' using errcode='42501';
  end if;
  key:=event->>'seriesKey';
  delta:=(event->'legs'->0->>'delta')::bigint;
  projected:=public.mp_recurring_occurrence(series.data,key::date);
  if jsonb_array_length(event->'legs')<>1 or delta<=0
   or event->'legs'->0->>'id' is distinct from series.data->>'reserveId'
   or projected is null or projected->>'blocked'='true' or event->>'seriesTarget' is distinct from projected->>'amount' then
   raise exception 'Invalid recurring savings posting' using errcode='22023';
  end if;
  perform public.mp_recurring_check_total(house,series,key);
 end loop;
end;
$$;

do $$
begin
 if to_regprocedure('public.mp_sync_items_v34(uuid,jsonb)') is null then
  alter function public.mp_sync_items(uuid,jsonb) rename to mp_sync_items_v34;
 end if;
end;
$$;
revoke all on function public.mp_sync_items_v34(uuid,jsonb) from public, anon, authenticated;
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
 return query select result.* from public.mp_sync_items_v34(p_household,p_changes) result;
 for requested in select value from jsonb_array_elements(p_changes) loop
  select * into candidate from public.items item where item.household_id=p_household and item.id=requested->>'id';
  if candidate.revision=(old_rows->candidate.id->>'revision')::integer then continue; end if;
  prior:=old_rows->candidate.id->'data';
  if candidate.kind='finPay' and (candidate.data->>'v'='35' or prior->>'v'='35') then
   perform public.mp_recurring_check_series(p_household,candidate,prior);
  elsif candidate.kind='finTx' then
   perform public.mp_recurring_check_tx(p_household,candidate,prior);
  elsif candidate.kind='finReserves' then
   perform public.mp_recurring_check_book(p_household,candidate,prior);
  end if;
 end loop;
end;
$$;
revoke all on function public.mp_recurring_occurrence(jsonb,date,boolean),
 public.mp_recurring_receipts(uuid,public.items,text,text), public.mp_recurring_check_series(uuid,public.items,jsonb),
 public.mp_recurring_check_total(uuid,public.items,text), public.mp_recurring_check_tx(uuid,public.items,jsonb),
 public.mp_recurring_check_book(uuid,public.items,jsonb), public.mp_sync_items(uuid,jsonb)
 from public, anon, authenticated;
grant execute on function public.mp_sync_items(uuid,jsonb) to authenticated;
commit;
