-- Review locally after stage 6.4. Existing items and revisions remain unchanged.
begin;
create or replace function public.mp_leisure_validate()
returns trigger language plpgsql security definer set search_path='' as $$
declare
 actor uuid:=auth.uid();
 source_id text;
 previous_id text;
 source public.items%rowtype;
 idea jsonb;
begin
 if new.deleted then return null; end if;
 if new.kind='homeItems' and new.data ? 'leisure' then
  idea:=new.data->'leisure';
  if jsonb_typeof(idea) is distinct from 'object' or
     coalesce(length(btrim(new.data->>'title')),0) not between 1 and 140 or
     coalesce(length(new.data->>'note'),0)>600 or
     coalesce(idea->>'category','') not in ('date','home','games','dining','events','places') or
     coalesce(idea->>'mood','') not in ('calm','active','romantic','social') or
     coalesce(idea->>'season','') not in ('any','spring','summer','autumn','winter') or
     (idea->>'minutes' is not null and
       (jsonb_typeof(idea->'minutes')<>'number' or idea->>'minutes' !~ '^[0-9]+$'
        or (idea->>'minutes')::numeric not between 1 and 10080)) or
     (idea->>'budget' is not null and
       (jsonb_typeof(idea->'budget')<>'number' or idea->>'budget' !~ '^[0-9]+$'
        or (idea->>'budget')::numeric > 9007199254740991))
  then raise exception 'Invalid leisure idea' using errcode='22023'; end if;
  if new.private and exists(
   select from public.items event where event.household_id=new.household_id
    and event.kind='events' and not event.deleted and not event.private
    and event.data->>'leisureId'=substring(new.id from 11)
  ) then raise exception 'Leisure relation unavailable' using errcode='42501'; end if;
 elsif new.kind='events' then
  source_id:=nullif(new.data->>'leisureId','');
  if tg_op='UPDATE' and not old.deleted then previous_id:=nullif(old.data->>'leisureId',''); end if;
  if previous_id is not null and source_id is distinct from previous_id then
   raise exception 'Leisure relation unavailable' using errcode='42501';
  end if;
  if source_id is not null then
   select * into source from public.items where household_id=new.household_id
    and id='homeItems:'||source_id and not deleted and data ? 'leisure' for share;
   if not found or (source.private and not new.private)
     or (previous_id is distinct from source_id and
        (source.data->>'archived'='true'
         or (actor is not null and not public.mp_exchange_visible(new.household_id,source.id))
         or new.id<>'events:leisure:'||source_id||':'||coalesce(new.data->>'date','')))
   then raise exception 'Leisure relation unavailable' using errcode='42501'; end if;
  end if;
 end if;
 return null;
end $$;
revoke all on function public.mp_leisure_validate() from public,anon,authenticated;
drop trigger if exists mp_leisure_validate on public.items;
create constraint trigger mp_leisure_validate after insert or update on public.items
 deferrable initially deferred for each row execute function public.mp_leisure_validate();
commit;
