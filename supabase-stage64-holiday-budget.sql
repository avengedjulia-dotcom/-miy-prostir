-- Apply after stage 6.3 in an isolated review database.
begin;
create unique index if not exists mp_holiday_budget_occurrence on public.items
 (household_id, (case when private then owner_id::text else '' end), (data->>'source'), (data->>'day'))
 where kind='finBudgets' and not deleted and data->>'holidayBudget'='true';

create or replace function public.mp_holiday_budget_period(kind text, source jsonb, day date)
returns boolean language plpgsql immutable set search_path='' as $$
declare
 start_day date;
 month_start date;
 period_index integer;
 cadence integer;
 spacing integer;
 frequency text;
 month_no integer;
 day_no integer;
begin
 if kind='homeItems' then
  month_no:=(source->'personCard'->'birthday'->>'month')::integer;
  day_no:=(source->'personCard'->'birthday'->>'day')::integer;
  month_start:=make_date(extract(year from day)::integer,month_no,1);
  return day=least(month_start+day_no-1,(month_start+interval '1 month')::date-1);
 end if;
 start_day:=(source->>'date')::date;
 if start_day is null or day<start_day then return false; end if;
 frequency:=coalesce(nullif(source->>'frequency',''),case when source->>'yearly'='true' then 'yearly' end);
 spacing:=greatest(1,coalesce((source->>'interval')::integer,1));
 if frequency in ('daily','weekly') then
  cadence:=spacing*(case when frequency='weekly' then 7 else 1 end);
  if (day-start_day)%cadence<>0 then return false; end if;
  period_index:=(day-start_day)/cadence;
 elsif frequency in ('monthly','yearly') then
  cadence:=case when frequency='yearly' then 12 else 1 end;
  if spacing>1 then cadence:=least(366,cadence*spacing); end if;
  period_index:=(extract(year from day)::integer-extract(year from start_day)::integer)*12
     +extract(month from day)::integer-extract(month from start_day)::integer;
  if period_index%cadence<>0 then return false; end if;
  period_index:=period_index/cadence;
  month_start:=date_trunc('month',day::timestamp)::date;
  if day<>least(month_start+extract(day from start_day)::integer-1,(month_start+interval '1 month')::date-1)
     or period_index>2400 then return false; end if;
 else
  return day=start_day;
 end if;
 return coalesce((source->>'limit')::integer,0)=0 or period_index<(source->>'limit')::integer;
end $$;
revoke all on function public.mp_holiday_budget_period(text,jsonb,date) from public,anon,authenticated;

create or replace function public.mp_holiday_budget_validate()
returns trigger language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); prior jsonb; current_row public.items%rowtype;
 target public.items%rowtype; target_id text; targets text[]; source_id text;
begin
 if actor is null then return null; end if;
 if tg_op='UPDATE' then prior:=old.data; end if;
 select * into current_row from public.items where household_id=new.household_id and id=new.id;
 if new.kind='finBudgets' and (prior->>'holidayBudget'='true' or current_row.data->>'holidayBudget'='true') then
  if current_row.owner_id<>actor or not public.is_member(new.household_id) or current_row.deleted or
    current_row.data->>'holidayBudget' is distinct from 'true' then
   raise exception 'Holiday budget relation unavailable' using errcode='42501';
  end if;
  if (current_row.data->>'scope' is null or current_row.data->>'scope' not in ('personal','family'))
    or current_row.private is distinct from (current_row.data->>'scope'='personal')
    or current_row.data ? 'plan'
    or coalesce(current_row.data->>'cur','') !~ '^[A-Z]{3}$'
    or coalesce(current_row.data->>'limit','') !~ '^[0-9]{1,16}$'
    or (current_row.data->>'limit')::numeric > 9007199254740991
    or coalesce(current_row.data->>'day','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or ((nullif(current_row.data->>'fundBookId','') is null) <> (nullif(current_row.data->>'fundId','') is null))
    or (nullif(current_row.data->>'fundBookId','') is not null and nullif(current_row.data->>'goalId','') is not null)
    or jsonb_typeof(current_row.data->'wishIds') is distinct from 'array'
    or jsonb_typeof(current_row.data->'expenseIds') is distinct from 'array'
    or (prior->>'holidayBudget'='true' and (
     prior->>'source' is distinct from current_row.data->>'source' or prior->>'day' is distinct from current_row.data->>'day')) then
   raise exception 'Invalid holiday budget' using errcode='22023';
  end if;
  perform (current_row.data->>'day')::date;
  source_id:=case when current_row.data->>'source' like 'person-birthday:%'
    then 'homeItems:'||substr(current_row.data->>'source',17)
    else 'events:'||(current_row.data->>'source') end;
  targets:=array[source_id];
  if nullif(current_row.data->>'goalId','') is not null then
   targets:=array_append(targets,'finGoals:'||(current_row.data->>'goalId'));
  end if;
  if nullif(current_row.data->>'fundBookId','') is not null then
   targets:=array_append(targets,'finReserves:'||(current_row.data->>'fundBookId'));
  end if;
  targets:=targets||array(select 'wish:'||value from jsonb_array_elements_text(current_row.data->'wishIds'))
   ||array(select 'finTx:'||value from jsonb_array_elements_text(current_row.data->'expenseIds'));
  foreach target_id in array targets loop
   select * into target from public.items where household_id=new.household_id and id=target_id and not deleted;
   if not found then
    if prior->>'holidayBudget'='true' and
      (target_id=source_id or target_id='finGoals:'||(prior->>'goalId') or target_id='finReserves:'||(prior->>'fundBookId') or
       target_id in (select 'wish:'||value from jsonb_array_elements_text(prior->'wishIds')
                     union all select 'finTx:'||value from jsonb_array_elements_text(prior->'expenseIds')))
      and (current_row.private or not old.private) then continue; end if;
    raise exception 'Holiday budget relation unavailable' using errcode='42501';
   end if;
   if not public.mp_exchange_visible(new.household_id,target_id) or
     (not current_row.private and (target.private or public.mp_must_be_private(new.household_id,target.kind,target.data))) or
     (target.kind='events' and coalesce(target.data->>'type','') not in ('holiday','anniversary','familyHoliday')) or
     (target.kind='homeItems' and target.data->'personCard'->>'birthday' is null) or
     (target.kind='finReserves' and target.data->'buckets'->(current_row.data->>'fundId')->>'kind' is distinct from 'fund') or
     (target.kind='finTx' and (target.data->>'type' is distinct from 'expense' or
      coalesce(target.data->>'status','posted')<>'posted')) then
    raise exception 'Holiday budget relation unavailable' using errcode='42501';
   end if;
   if target_id=source_id and prior->>'holidayBudget' is distinct from 'true'
      and public.mp_holiday_budget_period(target.kind,target.data,(current_row.data->>'day')::date) is distinct from true then
    raise exception 'Invalid holiday budget period' using errcode='22023';
   end if;
  end loop;
  if exists(select from public.items w where w.household_id=new.household_id and w.kind='wish'
     and not w.deleted and w.data->>'secret'='true' and current_row.data->'wishIds' ? (w.data->>'id'))
    and exists(select from public.items finance where finance.household_id=new.household_id
     and not finance.deleted and not finance.private and (
      finance.kind='finTx' and current_row.data->'expenseIds' ? (finance.data->>'id')
      or finance.kind='finGoals' and finance.id='finGoals:'||(current_row.data->>'goalId')
      or finance.kind='finReserves' and finance.id='finReserves:'||(current_row.data->>'fundBookId'))) then
   raise exception 'Holiday budget relation unavailable' using errcode='42501';
  end if;
  if exists(select from public.items other where other.household_id=new.household_id and other.id<>new.id and
     other.kind='finBudgets' and not other.deleted and other.data->>'holidayBudget'='true' and
     other.data->'expenseIds' ?| array(select jsonb_array_elements_text(current_row.data->'expenseIds'))) then
   raise exception 'Holiday budget relation unavailable' using errcode='42501';
  end if;
 elsif current_row.kind in ('events','homeItems','wish','finGoals','finReserves','finTx') and
   (current_row.deleted or current_row.private or public.mp_must_be_private(new.household_id,current_row.kind,current_row.data)) then
  if exists(select from public.items budget where budget.household_id=new.household_id and
     budget.kind='finBudgets' and not budget.deleted and not budget.private and budget.data->>'holidayBudget'='true' and
     case current_row.kind
     when 'events' then budget.data->>'source'=current_row.data->>'id'
     when 'homeItems' then budget.data->>'source'='person-birthday:'||(current_row.data->>'id')
     when 'wish' then budget.data->'wishIds' ? (current_row.data->>'id')
     when 'finGoals' then budget.data->>'goalId'=current_row.data->>'id'
     when 'finReserves' then budget.data->>'fundBookId'=current_row.data->>'id'
     when 'finTx' then budget.data->'expenseIds' ? (current_row.data->>'id') end) then
   raise exception 'Holiday budget relation unavailable' using errcode='42501';
  end if;
 end if;
 return null;
end $$;
revoke all on function public.mp_holiday_budget_validate() from public,anon,authenticated;
drop trigger if exists mp_holiday_budget_validate on public.items;
create constraint trigger mp_holiday_budget_validate after insert or update on public.items
 deferrable initially deferred for each row execute function public.mp_holiday_budget_validate();
commit;
