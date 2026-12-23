-- Review and isolated tests only. Apply after supabase-stage61-wishlist.sql.
begin;

create or replace function public.mp_people_gifts_validate()
returns trigger language plpgsql security definer set search_path='' as $$
declare
 actor uuid:=auth.uid();
 card public.items%rowtype;
 wish public.items%rowtype;
 person jsonb;
 delivery jsonb;
 birthday jsonb;
 previous jsonb;
 year_value integer;
 max_day integer;
begin
 if actor is null then return null; end if;
 if tg_op='UPDATE' then previous:=old.data; end if;
 if new.kind='homeItems' and (new.data ?| array['personCard','giftHistory'] or previous ?| array['personCard','giftHistory']) then
  if new.owner_id<>actor or new.deleted and previous ? 'personCard' then
   raise exception 'Gift record unavailable' using errcode='42501';
  end if;
  if new.deleted then return null; end if;
  if (new.data ? 'personCard')=(new.data ? 'giftHistory') or
     (previous ? 'personCard' and not new.data ? 'personCard') or
     (previous ? 'giftHistory' and not new.data ? 'giftHistory') then
   raise exception 'Invalid gift record' using errcode='22023';
  end if;
  if new.data ? 'personCard' then
   person:=new.data->'personCard';
   birthday:=person->'birthday';
   if jsonb_typeof(person) is distinct from 'object' or
      coalesce(person->>'category','') not in ('family','friends','colleagues','other') or
      coalesce(length(trim(new.data->>'title')),0) not between 1 and 100 then
    raise exception 'Invalid contact' using errcode='22023';
   end if;
   if birthday is not null and birthday<>'null' then
    if jsonb_typeof(birthday)<>'object' or coalesce(birthday->>'day','') !~ '^[0-9]{1,2}$' or
       coalesce(birthday->>'month','') !~ '^[0-9]{1,2}$' or
       coalesce(birthday->>'year','2000') !~ '^[0-9]{1,4}$' then
     raise exception 'Invalid birthday' using errcode='22023';
    end if;
    year_value:=coalesce((birthday->>'year')::integer,2000);
    max_day:=extract(day from make_date(year_value,(birthday->>'month')::integer,1)+interval '1 month - 1 day');
    if (birthday->>'day')::integer not between 1 and max_day then
     raise exception 'Invalid birthday' using errcode='22023';
    end if;
   end if;
   if nullif(person->>'memberUid','') is not null and person->>'memberUid' is distinct from previous->'personCard'->>'memberUid'
     and not exists(select 1 from public.members where household_id=new.household_id and user_id::text=person->>'memberUid') then
    raise exception 'Gift record unavailable' using errcode='42501';
   end if;
   if exists(select 1 from public.items i where i.household_id=new.household_id and i.kind='wish' and not i.deleted
     and i.data->>'giftPersonId'=new.data->>'id' and
     (new.private and not i.private or
      coalesce(person->>'memberUid','') is distinct from coalesce(previous->'personCard'->>'memberUid','')
      and i.data->>'secret'='true' and coalesce(i.data->>'recipientUid','')<>coalesce(person->>'memberUid',''))) then
    raise exception 'Gift record unavailable' using errcode='42501';
   end if;
  else
   delivery:=new.data->'giftHistory';
   if not new.private or jsonb_typeof(delivery) is distinct from 'object' or
      (new.id like 'homeItems:delivered-%' and nullif(delivery->>'wishId','') is null) or
      coalesce(length(trim(new.data->>'title')),0) not between 1 and 140 then
    raise exception 'Gift record unavailable' using errcode='42501';
   end if;
   if nullif(delivery->>'date','') is not null then
    if delivery->>'date' !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'Invalid gift date' using errcode='22023'; end if;
    perform (delivery->>'date')::date;
   end if;
   if previous ? 'giftHistory' then
    if previous->'giftHistory'->>'wishId' is distinct from delivery->>'wishId' or
       previous->'giftHistory'->>'personId' is distinct from delivery->>'personId' then
     raise exception 'Gift record unavailable' using errcode='42501';
    end if;
    return null;
   end if;
   select * into card from public.items where household_id=new.household_id and kind='homeItems'
    and id='homeItems:'||(delivery->>'personId') and not deleted and data ? 'personCard'
    and coalesce(data->>'archived','false')<>'true' and public.mp_exchange_visible(new.household_id,id);
   if not found then raise exception 'Gift record unavailable' using errcode='42501'; end if;
   if nullif(delivery->>'wishId','') is not null then
    select * into wish from public.items where household_id=new.household_id and kind='wish'
     and id='wish:'||(delivery->>'wishId') and not deleted and owner_id=actor and data->>'status'='got'
     and data->>'giftPersonId'=delivery->>'personId';
    if not found or new.id<>'homeItems:delivered-'||(delivery->>'wishId') then
     raise exception 'Gift record unavailable' using errcode='42501';
    end if;
   end if;
  end if;
 elsif new.kind='wish' and not new.deleted then
  if new.data->>'giftPersonId' is distinct from previous->>'giftPersonId' and new.owner_id<>actor then
   raise exception 'Gift record unavailable' using errcode='42501';
  end if;
  if nullif(new.data->>'giftPersonId','') is null then return null; end if;
  select * into card from public.items where household_id=new.household_id and kind='homeItems'
   and id='homeItems:'||(new.data->>'giftPersonId') and not deleted and data ? 'personCard';
  if not found or card.private and not new.private or
     (new.data->>'giftPersonId' is distinct from previous->>'giftPersonId'
      and (new.owner_id<>actor or card.data->>'archived'='true'
       or not public.mp_exchange_visible(new.household_id,card.id))) or
     (new.data->>'secret'='true' and (not new.private or card.owner_id<>new.owner_id or
      coalesce(new.data->>'recipientUid','')<>coalesce(card.data->'personCard'->>'memberUid','') or
      new.data->>'recipientUid'=new.owner_id::text)) then
   raise exception 'Gift record unavailable' using errcode='42501';
  end if;
 end if;
 return null;
end $$;
revoke all on function public.mp_people_gifts_validate() from public,anon,authenticated;
drop trigger if exists mp_people_gifts_validate on public.items;
create constraint trigger mp_people_gifts_validate
 after insert or update on public.items deferrable initially deferred
 for each row execute function public.mp_people_gifts_validate();

commit;
