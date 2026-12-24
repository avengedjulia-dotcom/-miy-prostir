-- Apply after 7.2 in the isolated review environment.
begin;
create or replace function public.mp_travel_validate()
returns trigger language plpgsql security definer set search_path='' as $$
declare
 actor uuid:=auth.uid();
 body jsonb;
 entry jsonb;
 ref jsonb;
 target public.items%rowtype;
 date_from text;
 date_to text;
 first_day text;
 last_day text;
 entry_kind text;
 target_kind text;
 target_day text;
begin
 if new.kind<>'homeItems' or not(new.data ? 'trip' or (tg_op='UPDATE' and old.data ? 'trip')) then
  if new.kind not in ('tasks','events','finBudgets','finTx','finGoals','finReserves') then return null; end if;
  target_day:=case new.kind when 'tasks' then nullif(new.data->>'due','') when 'events' then nullif(new.data->>'date','') end;
  if exists(
   select from public.items trip cross join lateral jsonb_array_elements(trip.data->'trip'->'refs') as links(link)
   where trip.household_id=new.household_id and trip.kind='homeItems' and not trip.deleted
    and links.link->>'kind'=new.kind and new.id=new.kind||':'||(links.link->>'id')
    and (new.deleted or (links.link->>'generated'='true' and new.private is distinct from trip.private)
     or (new.private and (not trip.private or trip.owner_id is distinct from new.owner_id))
     or (target_day is not null and target_day not between trip.data->'trip'->>'from' and trip.data->'trip'->>'to')
     or (new.kind='finReserves' and new.data->'buckets'->(links.link->>'bucket')->>'kind' is distinct from 'fund'))
  ) then raise exception 'Travel link would become unavailable' using errcode='23514'; end if;
  return null;
 end if;
 if actor is not null and new.owner_id is distinct from actor then
  raise exception 'Travel record unavailable' using errcode='42501';
 end if;
 if new.deleted then return null; end if;
 body:=new.data->'trip';
 date_from:=body->>'from';
 date_to:=body->>'to';
 if jsonb_typeof(body) is distinct from 'object' or
    coalesce(length(btrim(new.data->>'title')),0) not between 1 and 140 or
    coalesce(length(btrim(body->>'destination')),0) not between 1 and 160 or
    coalesce(length(body->>'notes'),0)>1500 or
    coalesce(date_from,'') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or
    coalesce(date_to,'') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or date_from::date>date_to::date or
    jsonb_typeof(body->'items') is distinct from 'array' or jsonb_typeof(body->'refs') is distinct from 'array'
 then raise exception 'Invalid travel data' using errcode='22023'; end if;
 if jsonb_array_length(body->'items')>250 or jsonb_array_length(body->'refs')>100 or
    (select count(distinct v->>'id') from jsonb_array_elements(body->'items') v)<>jsonb_array_length(body->'items') or
    (select count(*) from jsonb_array_elements(body->'refs') v where v->>'kind'='finBudgets')>1 or
    (select count(distinct (v->>'kind',v->>'id',v->>'bucket')) from jsonb_array_elements(body->'refs') v)<>jsonb_array_length(body->'refs')
 then raise exception 'Duplicate or excess travel records' using errcode='22023'; end if;

 for entry in select * from jsonb_array_elements(body->'items') loop
  entry_kind:=entry->>'kind';
  first_day:=nullif(entry->>'date','');
  last_day:=nullif(entry->>'end','');
  if coalesce(entry_kind,'') not in ('route','days','places','booking','ticket','stay','packing','memory') or
     coalesce(length(entry->>'id'),0) not between 1 and 150 or
     coalesce(length(btrim(entry->>'title')),0) not between 1 and 140 or
     coalesce(length(entry->>'location'),0)>220 or coalesce(length(entry->>'endLocation'),0)>220 or coalesce(length(entry->>'notes'),0)>1500 or
     (entry_kind='days' and (first_day is null or
      (select count(*) from jsonb_array_elements(body->'items') day where day->>'kind'='days' and day->>'date'=first_day)>1)) or
     (first_day is not null and (first_day !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      or first_day::date not between date_from::date and date_to::date)) or
     (last_day is not null and (last_day !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      or first_day is null or last_day::date not between first_day::date and date_to::date)) or
     (first_day=last_day and nullif(entry->>'time','')>nullif(entry->>'endTime','')) or
     (coalesce(entry->>'time','') <>'' and entry->>'time' !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$') or
     (coalesce(entry->>'endTime','') <>'' and entry->>'endTime' !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$') or
     (nullif(entry->>'route','') is not null and not exists(select from jsonb_array_elements(body->'items') point
      where point->>'kind'='route' and point->>'id'=entry->>'route')) or
     (nullif(entry->>'day','') is not null and not exists(select from jsonb_array_elements(body->'items') day
      where day->>'kind'='days' and day->>'id'=entry->>'day')) or
     (nullif(entry->>'expense','') is not null and not exists(select from jsonb_array_elements(body->'refs') linked
      where linked->>'kind'='finTx' and linked->>'id'=entry->>'expense')) or
     (entry_kind='packing' and (coalesce(entry->>'qty','') !~ '^[1-9][0-9]{0,3}$'
      or jsonb_typeof(entry->'packed') is distinct from 'boolean')) or
     (entry_kind in ('booking','ticket','stay') and
      (coalesce(entry->>'status','') not in ('planned','confirmed','cancelled') or
       coalesce(entry->>'cur','') !~ '^[A-Z]{3}$' or
       (entry->>'cost' is not null and (entry->>'cost' !~ '^[0-9]+$' or (entry->>'cost')::numeric>9007199254740991)))) or
     (coalesce(entry->>'photo','')<>'' and (entry_kind<>'memory' or length(entry->>'photo')>1398130
      or entry->>'photo' !~ '^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$'))
  then raise exception 'Invalid travel entry or dates' using errcode='22023'; end if;
 end loop;

 for ref in select * from jsonb_array_elements(body->'refs') loop
  target_kind:=ref->>'kind';
  if coalesce(target_kind,'') not in ('tasks','events','finBudgets','finTx','finGoals','finReserves')
  then raise exception 'Invalid travel link' using errcode='22023'; end if;
  select * into target from public.items where household_id=new.household_id and kind=target_kind
   and id=target_kind||':'||(ref->>'id') and not deleted for share;
  if not found or (target.private and (not new.private or target.owner_id is distinct from new.owner_id))
   or (actor is not null and not public.mp_exchange_visible(new.household_id,target.id))
   or (ref->>'generated'='true' and (target_kind not in ('tasks','events') or target.private is distinct from new.private))
   or (target_kind='finTx' and (target.data->>'type' is distinct from 'expense'
      or coalesce(target.data->>'status','posted')<>'posted'))
   or (target_kind='finReserves' and target.data->'buckets'->(ref->>'bucket')->>'kind' is distinct from 'fund')
  then raise exception 'Travel link unavailable' using errcode='42501'; end if;
  target_day:=case target_kind when 'tasks' then nullif(target.data->>'due','') when 'events' then nullif(target.data->>'date','') end;
  if target_day is not null and target_day not between date_from and date_to
  then raise exception 'Travel link outside trip period' using errcode='23514'; end if;
 end loop;
 return null;
end $$;
revoke all on function public.mp_travel_validate() from public,anon,authenticated;
drop trigger if exists mp_travel_validate on public.items;
create constraint trigger mp_travel_validate after insert or update on public.items
 deferrable initially deferred for each row execute function public.mp_travel_validate();
commit;
