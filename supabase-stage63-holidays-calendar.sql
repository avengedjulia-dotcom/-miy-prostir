-- Apply after stage 6.2 in the isolated review database.
begin;
create or replace function public.mp_holiday_calendar_validate()
returns trigger language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); prior jsonb; target text; card public.items%rowtype; settings jsonb;
begin
 if actor is null or new.deleted then return null; end if;
 if tg_op='UPDATE' then prior:=old.data;end if;
 if new.kind='events' then
  if tg_op='INSERT' and new.id like 'events:person-birthday:%' then
   raise exception 'Calendar relation unavailable' using errcode='42501';
  end if;
  target:=nullif(new.data->>'personId','');
  if target is distinct from nullif(prior->>'personId','') and new.owner_id<>actor then
   raise exception 'Calendar relation unavailable' using errcode='42501';
  end if;
  if target is not null then
   select * into card from public.items where household_id=new.household_id
    and id='homeItems:'||target and not deleted and data ? 'personCard';
   if not found or (card.private and not new.private) or
      (target is distinct from nullif(prior->>'personId','') and
       (card.data->>'archived'='true' or not public.mp_exchange_visible(new.household_id,card.id))) then
    raise exception 'Calendar relation unavailable' using errcode='42501';
   end if;
  end if;
  if new.data->>'holidayLead' is not null and new.data->>'holidayLead' not in ('0','1','7','14') then
   raise exception 'Invalid holiday reminder' using errcode='22023';
  end if;
 elsif new.kind='homeItems' and new.data ? 'personCard' then
  settings:=new.data->'personCard'->'birthdayCalendar';
  if settings is not null and (jsonb_typeof(settings) is distinct from 'object'
    or jsonb_typeof(settings->'enabled') is distinct from 'boolean'
    or (settings->>'lead' is not null and settings->>'lead' not in ('0','1','7','14'))) then
   raise exception 'Invalid birthday calendar settings' using errcode='22023';
  end if;
  if new.private and exists(
   select from public.items i where i.household_id=new.household_id and i.kind='events'
      and not i.deleted and not i.private and i.data->>'personId'=new.data->>'id'
  ) then raise exception 'Calendar relation unavailable' using errcode='42501'; end if;
 end if;
 return null;
end $$;
revoke all on function public.mp_holiday_calendar_validate() from public,anon,authenticated;
drop trigger if exists mp_holiday_calendar_validate on public.items;
create constraint trigger mp_holiday_calendar_validate
 after insert or update on public.items deferrable initially deferred
 for each row execute function public.mp_holiday_calendar_validate();
commit;
