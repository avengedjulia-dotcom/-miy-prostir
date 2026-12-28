-- Apply after 8.1 in the isolated review environment.
begin;
create or replace function public.mp_memory_validate()
returns trigger language plpgsql security definer set search_path='' as $$
declare
 actor uuid:=auth.uid();
 body jsonb;
 previous jsonb;
 field text;
 target_kind text;
 ref text;
 date_value text;
 source public.items%rowtype;
 photo text;
 media text;
 bytes bytea;
begin
 if new.kind in ('events','homeItems') and new.private and not new.deleted and exists(
  select 1 from public.items memory where memory.household_id=new.household_id and memory.kind='homeItems'
    and not memory.deleted and memory.data ? 'memory'
    and memory.data->'memory'->>(case new.kind when 'events' then 'event' else 'trip' end)=substring(new.id from length(new.kind)+2)
    and (not memory.private or memory.owner_id is distinct from new.owner_id)
 ) then raise exception 'Memory source unavailable' using errcode='42501'; end if;
 if new.kind<>'homeItems' then return null; end if;
 if tg_op='UPDATE' and not old.deleted then previous:=old.data->'memory'; end if;
 if not new.data ? 'memory' and previous is null then return null; end if;
 if actor is not null and actor is distinct from new.owner_id then
  raise exception 'Memory unavailable' using errcode='42501';
 end if;
 if new.deleted then return null; end if;
 body:=new.data->'memory';
 date_value:=body->>'date';
 if jsonb_typeof(body) is distinct from 'object'
    or new.data - array['id','title','private','archived','memory'] <> '{}'::jsonb
    or new.data->>'id' is distinct from substring(new.id from 11)
    or new.data->'private' is distinct from to_jsonb(new.private)
    or jsonb_typeof(new.data->'title') is distinct from 'string'
    or coalesce(length(btrim(new.data->>'title')),0) not between 1 and 140
    or (new.data ? 'archived' and jsonb_typeof(new.data->'archived') is distinct from 'boolean')
    or body - array['category','date','text','photo','event','trip'] <> '{}'::jsonb
    or coalesce(body->>'category','') not in ('date','event','achievement','tradition','anniversary','travel')
    or coalesce(date_value,'') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or to_char(date_value::date,'YYYY-MM-DD')<>date_value
    or (body ? 'text' and jsonb_typeof(body->'text') is distinct from 'string')
    or coalesce(length(body->>'text'),0)>1200
 then raise exception 'Invalid memory' using errcode='22023'; end if;

 photo:=nullif(body->>'photo','');
 if photo is not null then
  if length(photo)>1398130 or photo !~ '^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$' then
   raise exception 'Invalid memory photo' using errcode='22023';
  end if;
  media:=split_part(split_part(photo,';',1),'/',2);
  bytes:=decode(split_part(photo,',',2),'base64');
  if octet_length(bytes)>1048576
     or (media='png' and substring(bytes from 1 for 8)<>decode('89504e470d0a1a0a','hex'))
     or (media='jpeg' and substring(bytes from 1 for 3)<>decode('ffd8ff','hex'))
     or (media='webp' and (substring(bytes from 1 for 4)<>decode('52494646','hex')
       or substring(bytes from 9 for 4)<>decode('57454250','hex')))
  then raise exception 'Invalid memory photo' using errcode='22023'; end if;
 end if;

 foreach field in array array['event','trip'] loop
  ref:=nullif(body->>field,'');
  if ref is null then continue; end if;
  target_kind:=case field when 'event' then 'events' else 'homeItems' end;
  select * into source from public.items where household_id=new.household_id
   and kind=target_kind and id=target_kind||':'||ref and not deleted for share;
  if found and source.private and (not new.private or source.owner_id is distinct from new.owner_id) then
   raise exception 'Memory source unavailable' using errcode='42501';
  end if;
  if (ref is distinct from previous->>field or new.private is distinct from old.private)
   and (source.id is null or source.data->>'archived'='true'
    or (field='trip' and not source.data ? 'trip')
    or (field='event' and source.data ?| array['familyArchiveId','personId','foodStockId','leisureId'])
    or (actor is not null and not public.mp_exchange_visible(new.household_id,source.id)))
  then raise exception 'Memory source unavailable' using errcode='42501'; end if;
 end loop;
 return null;
end $$;
revoke all on function public.mp_memory_validate() from public,anon,authenticated;
drop trigger if exists mp_memory_validate on public.items;
create constraint trigger mp_memory_validate after insert or update on public.items
 deferrable initially deferred for each row execute function public.mp_memory_validate();
commit;
