-- Apply after stage 7.4 in an isolated PostgreSQL database.
begin;
create or replace function public.mp_family_archive_validate()
returns trigger language plpgsql security definer set search_path='' as $$
declare
 actor uuid:=auth.uid();
 previous jsonb;
 info jsonb;
 link jsonb;
 source public.items%rowtype;
 related public.items%rowtype;
 card_id text;
 event_id text;
 expected_date text;
 key text;
 date_value text;
begin
 if tg_op='UPDATE' then previous:=old.data; end if;
 if new.kind in ('tasks','shop','homeItems') and new.private and not new.deleted and exists(
  select 1 from public.items card where card.household_id=new.household_id and card.kind='homeItems'
   and not card.deleted and card.data->'familyArchive'->'link'->>'kind'=new.kind
   and card.data->'familyArchive'->'link'->>'id'=substring(new.id from length(new.kind)+2)
   and (not card.private or card.owner_id is distinct from new.owner_id)
 ) then raise exception 'Family archive source unavailable' using errcode='42501'; end if;

 if new.kind='homeItems' and (new.data ? 'familyArchive' or previous ? 'familyArchive') then
  if actor is not null and actor is distinct from new.owner_id then
   raise exception 'Family archive card unavailable' using errcode='42501';
  end if;
  info:=new.data->'familyArchive';
  if not new.deleted then
   if jsonb_typeof(info) is distinct from 'object'
     or new.data - array['id','title','private','archived','familyArchive'] <> '{}'::jsonb
     or new.data->>'id' is distinct from substring(new.id from 11)
     or new.data->'private' is distinct from to_jsonb(new.private)
     or jsonb_typeof(new.data->'title') is distinct from 'string'
     or (new.data ? 'archived' and jsonb_typeof(new.data->'archived') is distinct from 'boolean')
     or coalesce(length(btrim(new.data->>'title')),0) not between 1 and 140
     or coalesce(info->>'category','') not in ('warranty','receipt','manual','contact','document')
     or info - array['category','date','expires','reminder','note','link'] <> '{}'::jsonb
     or (info ? 'note' and jsonb_typeof(info->'note') is distinct from 'string')
     or coalesce(length(info->>'note'),0)>1200
   then raise exception 'Invalid family archive card' using errcode='22023'; end if;
   foreach key in array array['date','expires','reminder'] loop
    date_value:=nullif(info->>key,'');
    if date_value is not null and (date_value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       or to_char(date_value::date,'YYYY-MM-DD')<>date_value)
    then raise exception 'Invalid family archive date' using errcode='22023'; end if;
   end loop;
   link:=info->'link';
   if link is not null then
    if jsonb_typeof(link) is distinct from 'object'
      or coalesce(link->>'kind','') not in ('tasks','shop','homeItems')
      or coalesce(link->>'id','')=''
      or link - array['kind','id'] <> '{}'::jsonb
    then raise exception 'Family archive source unavailable' using errcode='42501'; end if;
    select * into source from public.items where household_id=new.household_id
     and kind=link->>'kind' and id=(link->>'kind')||':'||(link->>'id') and not deleted for share;
    if found and source.private and (not new.private or source.owner_id is distinct from new.owner_id) then
     raise exception 'Family archive source unavailable' using errcode='42501';
    end if;
    if (link is distinct from previous->'familyArchive'->'link' or new.private is distinct from old.private)
      and (source.id is null or source.data->>'archived'='true' or source.data->>'secret'='true'
        or (source.kind='homeItems' and not source.data ? 'appliance')
        or (actor is not null and not public.mp_exchange_visible(new.household_id,source.id)))
    then raise exception 'Family archive source unavailable' using errcode='42501'; end if;
   end if;
   if new.data->>'archived' is distinct from 'true' then expected_date:=nullif(info->>'reminder',''); end if;
  end if;
  event_id:='events:family-archive:'||substring(new.id from 11);
  select * into related from public.items where household_id=new.household_id and id=event_id and not deleted;
  if (related.id is null) is distinct from (expected_date is null)
    or (related.id is not null and (related.private is distinct from new.private
      or related.owner_id is distinct from new.owner_id
      or related.data->>'date' is distinct from expected_date
      or related.data->>'familyArchiveId' is distinct from substring(new.id from 11)))
  then raise exception 'Family archive reminder mismatch' using errcode='23514'; end if;

 elsif new.kind='events' and (new.id like 'events:family-archive:%' or new.data ? 'familyArchiveId' or previous ? 'familyArchiveId') then
  card_id:=substring(new.id from length('events:family-archive:')+1);
  select * into related from public.items where household_id=new.household_id and id='homeItems:'||card_id
   and not deleted and data ? 'familyArchive';
  if related.id is not null and related.data->>'archived' is distinct from 'true' then
   expected_date:=nullif(related.data->'familyArchive'->>'reminder','');
  end if;
  if new.deleted then
   if expected_date is not null then raise exception 'Family archive reminder mismatch' using errcode='23514'; end if;
  elsif expected_date is null or new.id<>'events:family-archive:'||coalesce(new.data->>'familyArchiveId','')
    or new.data->>'id' is distinct from 'family-archive:'||card_id
    or new.owner_id is distinct from related.owner_id or new.private is distinct from related.private
    or (actor is not null and actor is distinct from related.owner_id)
    or new.data->>'title' is distinct from 'Нагадування сімейного архіву'
    or new.data->>'date' is distinct from expected_date or new.data->>'type' is distinct from 'meet'
    or new.data->'allDay' is distinct from 'true'::jsonb
    or new.data->'private' is distinct from to_jsonb(new.private)
    or new.data - array['id','title','date','type','allDay','private','familyArchiveId','done'] <> '{}'::jsonb
  then raise exception 'Family archive reminder unavailable' using errcode='42501'; end if;
 end if;
 return null;
end $$;
revoke all on function public.mp_family_archive_validate() from public,anon,authenticated;
drop trigger if exists mp_family_archive_validate on public.items;
create constraint trigger mp_family_archive_validate after insert or update on public.items
 deferrable initially deferred for each row execute function public.mp_family_archive_validate();
commit;
