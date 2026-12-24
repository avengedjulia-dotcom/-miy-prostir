-- Review after stage 7.3 in an isolated database.
begin;
create or replace function public.mp_selfcare_validate()
returns trigger language plpgsql security definer set search_path='' as $$
declare
 actor uuid:=auth.uid();
 body jsonb;
 prior jsonb;
 mode text;
 ref text;
 ref_kind text;
 previous_ref text;
 target public.items%rowtype;
 day integer;
 key text;
 value jsonb;
 opened text;
 expires text;
begin
 if new.kind in ('homeItems','shop') and not new.deleted then
  if exists(
   select from public.items link
   where link.household_id=new.household_id and link.kind='homeItems' and not link.deleted
    and ((new.kind='homeItems' and new.id='homeItems:'||(link.data->'care'->>'product') and
        new.private and (not link.private or link.owner_id is distinct from new.owner_id))
      or (new.kind='shop' and new.id='shop:'||(link.data->'care'->>'purchase') and
        (new.private is distinct from link.private or (new.private and new.owner_id is distinct from link.owner_id))))
  ) then raise exception 'Self-care visibility conflicts with a link' using errcode='23514'; end if;
 end if;
 if new.kind<>'homeItems' then return null; end if;
 body:=new.data->'care';
 if tg_op='UPDATE' and not old.deleted then prior:=old.data->'care';end if;
 if body is null and prior is null then return null;end if;
 if actor is not null and actor is distinct from new.owner_id then
  raise exception 'Self-care record unavailable' using errcode='42501';
 end if;
 if new.deleted then return null; end if;
 mode:=body->>'kind';
 if jsonb_typeof(body) is distinct from 'object' or coalesce(mode,'') not in ('product','routine','need')
   or (prior is not null and prior->>'kind' is distinct from mode)
   or coalesce(length(btrim(new.data->>'title')),0) not between 1 and 140
 then raise exception 'Invalid self-care record' using errcode='22023'; end if;
 if mode='product' then
  opened:=nullif(body->>'opened','');
  expires:=nullif(body->>'expires','');
  if coalesce(length(body->>'brand'),0)>100 or coalesce(length(body->>'category'),0)>100
    or coalesce(length(body->>'notes'),0)>1200 or coalesce(length(body->>'impressions'),0)>1200
    or (opened is not null and (opened !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or opened::date is null))
    or (expires is not null and (expires !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or expires::date is null))
    or opened::date>expires::date
  then raise exception 'Invalid self-care fields or dates' using errcode='22023'; end if;
  return null;
 elsif mode='routine' then
  if coalesce(body->>'period','') not in ('morning','evening')
   or coalesce(length(body->>'description'),0)>1200
   or (coalesce(body->>'time','')<>'' and body->>'time' !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
   or jsonb_typeof(body->'days') is distinct from 'array'
   or jsonb_typeof(body->'order') is distinct from 'number'
   or (body ? 'dayOrder' and jsonb_typeof(body->'dayOrder') is distinct from 'object')
  then raise exception 'Invalid self-care routine' using errcode='22023'; end if;
  if jsonb_array_length(body->'days')>7 or
     (select count(distinct d) from jsonb_array_elements(body->'days') d)<>jsonb_array_length(body->'days')
  then raise exception 'Invalid self-care schedule' using errcode='22023'; end if;
  for value in select * from jsonb_array_elements(body->'days') loop
   if jsonb_typeof(value)<>'number' or value::text !~ '^[0-6]$' then
    raise exception 'Invalid self-care day' using errcode='22023';
   end if;
  end loop;
  for key,value in select * from jsonb_each(coalesce(body->'dayOrder','{}'::jsonb)) loop
   if key !~ '^[0-6]$' or jsonb_typeof(value)<>'number' then
    raise exception 'Invalid self-care order' using errcode='22023';
   end if;
  end loop;
  ref:=nullif(body->>'product','');previous_ref:=nullif(prior->>'product','');ref_kind:='homeItems';
 else
  if coalesce(body->>'qty','') !~ '^[1-9][0-9]{0,3}$' or jsonb_typeof(body->'qty') is distinct from 'number'
  then raise exception 'Invalid needed purchase quantity' using errcode='22023'; end if;
  ref:=nullif(body->>'purchase','');previous_ref:=nullif(prior->>'purchase','');ref_kind:='shop';
 end if;
 if ref is null then return null; end if;
 select * into target from public.items where household_id=new.household_id and kind=ref_kind
  and id=ref_kind||':'||ref and not deleted for share;
 if not found then
  if prior is not null and ref=previous_ref and old.private=new.private then return null; end if;
  raise exception 'Self-care link unavailable' using errcode='42501';
 end if;
 if (target.private and (not new.private or target.owner_id is distinct from new.owner_id))
   or (ref_kind='shop' and target.private is distinct from new.private)
   or (ref_kind='homeItems' and target.data->'care'->>'kind' is distinct from 'product')
   or ((ref is distinct from previous_ref or old.private is distinct from new.private) and
       (target.data->>'archived'='true' or (actor is not null and not public.mp_exchange_visible(new.household_id,target.id))))
 then raise exception 'Self-care link unavailable' using errcode='42501'; end if;
 return null;
end $$;
revoke all on function public.mp_selfcare_validate() from public,anon,authenticated;
drop trigger if exists mp_selfcare_validate on public.items;
create constraint trigger mp_selfcare_validate after insert or update on public.items
 deferrable initially deferred for each row execute function public.mp_selfcare_validate();
commit;
