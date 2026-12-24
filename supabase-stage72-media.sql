-- Apply locally after 7.1 for review. No existing item is rewritten.
begin;
create or replace function public.mp_media_validate()
returns trigger language plpgsql security definer set search_path='' as $$
declare
 actor uuid:=auth.uid();
 section text;
 old_section text;
 details jsonb;
 item public.items%rowtype;
 list public.items%rowtype;
 item_id text;
 list_id text;
 field text;
 fields text[];
 value jsonb;
begin
 if new.kind<>'homeItems' then return null; end if;
 select key into section from unnest(array['media','mediaPersonal','mediaList','mediaEntry']) key
  where new.data ? key limit 1;
 if tg_op='UPDATE' and not old.deleted then
  select key into old_section from unnest(array['media','mediaPersonal','mediaList','mediaEntry']) key
   where old.data ? key limit 1;
 end if;
 if section is null and old_section is null then return null; end if;
 if actor is not null and new.owner_id is distinct from actor then
  raise exception 'Media record unavailable' using errcode='42501';
 end if;
 if new.deleted then return null; end if;
 if (old_section is not null and (old_section is distinct from section or
   (section not in ('media','mediaList') and old.private is distinct from new.private)))
  or 1<>(select count(*) from unnest(array['media','mediaPersonal','mediaList','mediaEntry']) key where new.data ? key)
 then raise exception 'Invalid media record' using errcode='22023'; end if;
 details:=new.data->section;
 if section in ('media','mediaList') then
  if coalesce(length(btrim(new.data->>'title')),0) not between 1 and 140 then
   raise exception 'Invalid media title' using errcode='22023';
  end if;
  if section='media' and (
    jsonb_typeof(details) is distinct from 'object'
    or coalesce(details->>'type','') not in ('book','film','series','video','board')
    or (old_section='media' and old.data->'media'->>'type' is distinct from details->>'type')
    or coalesce(length(details->>'category'),0)>80 or coalesce(length(details->>'genre'),0)>80
    or coalesce(length(details->>'cover'),0)>1398130
    or (coalesce(details->>'cover','')<>'' and details->>'cover' !~ '^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$'))
  then raise exception 'Invalid media card' using errcode='22023'; end if;
  if old_section is not null and old.private is distinct from new.private and exists(
   select from public.items entry
   where entry.household_id=new.household_id and entry.kind='homeItems' and not entry.deleted
    and entry.data ? 'mediaEntry' and (
     (section='mediaList' and entry.data->'mediaEntry'->>'list'=substring(new.id from 11)
      and entry.private is distinct from new.private)
     or (section='media' and new.private and entry.data->'mediaEntry'->>'item'=substring(new.id from 11)
      and (not entry.private or entry.owner_id is distinct from new.owner_id))
    )
  ) then raise exception 'Media visibility conflicts with existing links' using errcode='23514'; end if;
  return null;
 end if;

 item_id:=details->>'item';
 select * into item from public.items where household_id=new.household_id and id='homeItems:'||item_id
  and not deleted and data ? 'media' for share;
 if not found or (actor is not null and not public.mp_exchange_visible(new.household_id,item.id)) then
  raise exception 'Media relation unavailable' using errcode='42501';
 end if;
 if section='mediaEntry' then
  list_id:=details->>'list';
  select * into list from public.items where household_id=new.household_id and id='homeItems:'||list_id
   and not deleted and data->'mediaList'='true'::jsonb for share;
  if not found or new.private is distinct from list.private or (item.private and not list.private)
   or (actor is not null and not public.mp_exchange_visible(new.household_id,list.id))
   or new.id<>'homeItems:media-entry:'||list_id||':'||item_id
  then raise exception 'Media list unavailable' using errcode='42501'; end if;
  return null;
 end if;

 if not new.private or new.id<>'homeItems:media-personal:'||new.owner_id::text||':'||item_id then
  raise exception 'Media progress is personal' using errcode='42501';
 end if;
 if coalesce(details->>'status','') not in ('wanted','active','done','later')
  or coalesce(length(details->>'review'),0)>2000
  or ((details->>'status'='done') is distinct from (details->>'completed' is not null))
  or (details->>'completed' is not null and
      (details->>'completed' !~ '^\d{4}-\d{2}-\d{2}$' or (details->>'completed')::date is null))
 then raise exception 'Invalid media progress' using errcode='22023'; end if;
 fields:=case item.data->'media'->>'type'
  when 'book' then array['page','pages']
  when 'film' then array['minute','minutes']
  when 'series' then array['season','seasons','episode','episodes'] else array[]::text[] end;
 foreach field in array array['rating','page','pages','minute','minutes','season','seasons','episode','episodes'] loop
  value:=details->field;
  if value is null or value='null'::jsonb then continue; end if;
  if jsonb_typeof(value)<>'number' or value::text !~ '^\d{1,7}$'
   or (field<>'rating' and not field=any(fields))
   or value::numeric> (case when field='rating' then 5 else 1000000 end)
   or value::numeric< (case when field in ('page','minute') then 0 else 1 end)
  then raise exception 'Invalid media progress' using errcode='22023'; end if;
 end loop;
 for field in select unnest(array['page','minute','season','episode']) loop
  if (details->>field)::numeric>(details->>(field||'s'))::numeric then
   raise exception 'Invalid media progress' using errcode='22023';
  end if;
 end loop;
 if (details->>'episode' is not null or details->>'episodes' is not null) and details->>'season' is null then
  raise exception 'Invalid media progress' using errcode='22023';
 end if;
 if details ? 'quotes' then
  if jsonb_typeof(details->'quotes')<>'array' or jsonb_array_length(details->'quotes')>100
   or exists(select from jsonb_array_elements(details->'quotes') q
     where coalesce(length(q->>'id'),0) not between 1 and 100 or coalesce(length(btrim(q->>'text')),0) not between 1 and 1000)
   or (select count(distinct q->>'id') from jsonb_array_elements(details->'quotes') q)<>jsonb_array_length(details->'quotes')
  then raise exception 'Invalid media quotes' using errcode='22023'; end if;
 end if;
 return null;
end $$;
revoke all on function public.mp_media_validate() from public,anon,authenticated;
drop trigger if exists mp_media_validate on public.items;
create constraint trigger mp_media_validate after insert or update on public.items
 deferrable initially deferred for each row execute function public.mp_media_validate();
commit;
