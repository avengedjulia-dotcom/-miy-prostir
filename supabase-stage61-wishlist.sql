-- Review and isolated local verification only.
begin;
create table if not exists public.mp_wish_links(
 id uuid primary key default gen_random_uuid(),
 token_hash bytea not null unique,
 household uuid not null references public.households(id) on delete cascade,
 owner_id uuid not null,
 collection text not null,
 selection jsonb not null,
 fields text[] not null,
 organizers uuid[] not null,
 restricted boolean not null,
 bookable boolean not null,
 expires_at timestamptz not null,
 revoked_at timestamptz
);
create table if not exists public.mp_wish_reservations(
 id uuid primary key default gen_random_uuid(),
 household uuid not null references public.households(id) on delete cascade,
 wish_id text not null,
 actor uuid not null,
 operation uuid not null,
 link_id uuid not null references public.mp_wish_links(id),
 created_at timestamptz not null default now(),
 cancelled_at timestamptz,
 unique(actor,operation)
);
create unique index if not exists mp_wish_single_active
 on public.mp_wish_reservations(household,wish_id) where cancelled_at is null;
alter table public.mp_wish_links enable row level security;
alter table public.mp_wish_reservations enable row level security;
revoke all on public.mp_wish_links,public.mp_wish_reservations from public,anon,authenticated;

create or replace function public.mp_wish_create(
 p_house uuid,p_collection text,p_selection jsonb,p_fields text[],p_days integer,
 p_restricted boolean,p_bookable boolean,p_organizers uuid[]
) returns text language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); v_token text; root public.items%rowtype;
begin
 perform from public.households where id=p_house for update;
 perform from public.members where household_id=p_house and user_id=actor for share;
 select * into root from public.items where household_id=p_house and kind='wishLists'
  and id='wishLists:'||p_collection and not deleted and owner_id=actor;
 if root.id is null or not public.is_member(p_house) or p_days is null or p_days not between 1 and 30
  or p_restricted is null or p_bookable is null
  or jsonb_typeof(p_selection) is distinct from 'object'
  or p_selection='{}' or (select count(*) from jsonb_each(p_selection))>50
  or p_fields is null or array_position(p_fields,null) is not null
  or not p_fields <@ array['cat','price','url']
  or p_organizers is null or cardinality(p_organizers)>20 or array_position(p_organizers,actor) is not null
  or (p_restricted or p_bookable) and cardinality(p_organizers)=0
  or exists(select from unnest(p_organizers) o where not exists(
   select from public.members m where m.household_id=p_house and m.user_id=o))
 then return null; end if;
 if exists(select from jsonb_each_text(p_selection) chosen where not exists(
  select from public.items w where w.household_id=p_house and w.kind='wish' and w.id='wish:'||chosen.key
   and w.owner_id=actor and w.data->>'listId'=p_collection and not w.deleted
   and w.revision::text=chosen.value and (w.data->>'secret' is distinct from 'true' or p_restricted and w.private
    and exists(select from public.members recipient where recipient.household_id=p_house
     and recipient.user_id::text=w.data->>'recipientUid' and not recipient.user_id=any(p_organizers)))
   and w.data->>'archived' is distinct from 'true'
 )) then return null; end if;
 v_token:=replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
 insert into public.mp_wish_links(token_hash,household,owner_id,collection,selection,fields,organizers,restricted,bookable,expires_at)
 values(sha256(convert_to(v_token,'UTF8')),p_house,actor,p_collection,p_selection,p_fields,p_organizers,
  p_restricted,p_bookable,now()+make_interval(days=>p_days));
 return v_token;
end $$;

create or replace function public.mp_wish_link(p_token text)
returns public.mp_wish_links language sql stable security definer set search_path='' as $$
 select l from public.mp_wish_links l
 where p_token ~ '^[0-9a-f]{64}$' and l.token_hash=sha256(convert_to(p_token,'UTF8'))
  and l.revoked_at is null and l.expires_at>now()
  and exists(select from public.members m where m.household_id=l.household and m.user_id=l.owner_id)
  and exists(select from public.items c where c.household_id=l.household and c.id='wishLists:'||l.collection
   and c.owner_id=l.owner_id and not c.deleted)
  and (not l.restricted or auth.uid()=any(l.organizers) and public.is_member(l.household))
$$;

create or replace function public.mp_wish_read(p_token text)
returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('items',coalesce((
  select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
   'key',w.data->>'id','title',left(w.data->>'title',160),
   'cat',case when 'cat'=any(l.fields) then left(w.data->>'cat',80) end,
   'price',case when 'price'=any(l.fields) then coalesce(w.data->>'expectedMinor',left(w.data->>'price',80)) end,
   'currency',case when 'price'=any(l.fields) then left(w.data->>'currency',3) end,
   'minor',case when 'price'=any(l.fields) then w.data->>'expectedMinor' is not null end,
   'canBook',coalesce(l.bookable and auth.uid()=any(l.organizers) and public.is_member(l.household)
    and w.data->>'status' is distinct from 'got',false),
   'url',case when 'url'=any(l.fields) and w.data->>'url'~'^https://' then left(w.data->>'url',1200) end
  )) order by w.id)
  from public.items w where w.household_id=l.household and w.kind='wish'
   and not w.deleted and w.owner_id=l.owner_id and w.data->>'listId'=l.collection
   and l.selection->>(w.data->>'id')=w.revision::text
   and (w.data->>'secret' is distinct from 'true' or l.restricted and w.private
    and w.data->>'recipientUid' is not null and auth.uid()::text<>w.data->>'recipientUid')
   and w.data->>'archived' is distinct from 'true'
 ),'[]'::jsonb),'bookable',coalesce(l.bookable and auth.uid()=any(l.organizers) and public.is_member(l.household),false))
 from public.mp_wish_link(p_token) l where l.id is not null
$$;

create or replace function public.mp_wish_manage(p_house uuid,p_revoke uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
 if not public.is_member(p_house) then return '[]'::jsonb;end if;
 if p_revoke is not null then
  update public.mp_wish_links set revoked_at=coalesce(revoked_at,now())
   where id=p_revoke and household=p_house and owner_id=auth.uid();
 end if;
 return coalesce((select jsonb_agg(jsonb_build_object('id',id,'collection',collection,'expires',expires_at,'revoked',revoked_at))
  from public.mp_wish_links where household=p_house and owner_id=auth.uid()),'[]'::jsonb);
end $$;

create or replace function public.mp_wish_book(p_token text,p_wish text,p_operation uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare l public.mp_wish_links%rowtype; v_id uuid; actor uuid:=auth.uid();
begin
 if actor is null or p_operation is null or p_token is null or p_token!~'^[0-9a-f]{64}$' then return null;end if;
 select * into l from public.mp_wish_links where token_hash=sha256(convert_to(p_token,'UTF8')) for update;
 if l.id is null then return null;end if;
 -- Serialize membership and wishlist writes with the existing household lock.
 perform from public.households where id=l.household for update;
 perform from public.members where household_id=l.household and user_id in (l.owner_id,actor) order by user_id for share;
 if l.revoked_at is not null or l.expires_at<=clock_timestamp() or not l.bookable
  or actor=l.owner_id or not actor=any(l.organizers) or not public.is_member(l.household)
  or not exists(select from public.members m where m.household_id=l.household and m.user_id=l.owner_id)
  or not exists(select from public.items c where c.household_id=l.household and c.id='wishLists:'||l.collection
    and c.owner_id=l.owner_id and not c.deleted)
  or not exists(select from public.items w where w.household_id=l.household and w.id='wish:'||p_wish
    and w.kind='wish' and w.owner_id=l.owner_id and w.data->>'listId'=l.collection and not w.deleted
    and l.selection->>p_wish=w.revision::text and (w.data->>'secret' is distinct from 'true' or l.restricted
     and w.private and w.data->>'recipientUid' is not null and actor::text<>w.data->>'recipientUid')
    and w.data->>'archived' is distinct from 'true' and w.data->>'status' is distinct from 'got')
 then return null;end if;
 select id into v_id from public.mp_wish_reservations where mp_wish_reservations.actor=auth.uid()
  and operation=p_operation and link_id=l.id and wish_id=p_wish and cancelled_at is null;
 if v_id is not null then return v_id;end if;
 insert into public.mp_wish_reservations(household,wish_id,actor,operation,link_id)
 values(l.household,p_wish,actor,p_operation,l.id) on conflict do nothing returning id into v_id;
 return v_id;
end $$;

create or replace function public.mp_wish_my_bookings(p_house uuid,p_cancel uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
 perform from public.households where id=p_house for update;
 perform from public.members where household_id=p_house and user_id=auth.uid() for share;
 if not found then return '[]'::jsonb;end if;
 if p_cancel is not null then update public.mp_wish_reservations set cancelled_at=coalesce(cancelled_at,now())
  where household=p_house and actor=auth.uid() and id=p_cancel; end if;
 return coalesce((select jsonb_agg(jsonb_build_object('id',id,'created',created_at))
  from public.mp_wish_reservations where household=p_house and actor=auth.uid() and cancelled_at is null),'[]'::jsonb);
end $$;

revoke all on function public.mp_wish_link(text) from public,anon,authenticated;
revoke all on function public.mp_wish_read(text) from public,anon,authenticated;
revoke all on function public.mp_wish_create(uuid,text,jsonb,text[],integer,boolean,boolean,uuid[]),
 public.mp_wish_manage(uuid,uuid),public.mp_wish_book(text,text,uuid),public.mp_wish_my_bookings(uuid,uuid) from public,anon,authenticated;
grant execute on function public.mp_wish_read(text) to anon,authenticated;
grant execute on function public.mp_wish_create(uuid,text,jsonb,text[],integer,boolean,boolean,uuid[]),
 public.mp_wish_manage(uuid,uuid),public.mp_wish_book(text,text,uuid),public.mp_wish_my_bookings(uuid,uuid) to authenticated;
-- Check newly attached wishlist references against record visibility. Defer until
-- the end of the transaction so a sync batch can create its target and source together.
create or replace function public.mp_wish_validate_reference()
returns trigger language plpgsql security definer set search_path='' as $$
declare current_data jsonb; previous_data jsonb; target text;
begin
 if auth.uid() is null or new.deleted or new.kind not in
  ('wish','events','finGoals','finDebts','finReserves') then return null; end if;
 select data into current_data from public.items
 where household_id=new.household_id and id=new.id and not deleted;
 if not found then return null; end if;
 if tg_op='UPDATE' and not old.deleted then previous_data:=old.data; end if;
 for target in
  select case when new.kind in ('wish','events')
   then 'wishLists:'||nullif(current_data->>'listId','')
   else 'wish:'||nullif(current_data->>'wishId','') end
  where new.kind<>'finReserves' and (case when new.kind in ('wish','events')
   then current_data->>'listId' is distinct from previous_data->>'listId'
   else current_data->>'wishId' is distinct from previous_data->>'wishId' end)
  union all
  select 'wish:'||nullif(bucket.value->>'wishId','')
  from jsonb_each(case when new.kind='finReserves' and jsonb_typeof(current_data->'buckets')='object'
   then current_data->'buckets' else '{}'::jsonb end) bucket
  where bucket.value->>'wishId' is distinct from previous_data->'buckets'->bucket.key->>'wishId'
 loop
  if target is not null and not exists(
   select 1 from public.items item
   where item.household_id=new.household_id and item.id=target and not item.deleted
    and public.mp_exchange_visible(new.household_id,item.id)
  ) then raise exception 'Linked wishlist record unavailable' using errcode='42501'; end if;
 end loop;
 return null;
end $$;
revoke all on function public.mp_wish_validate_reference() from public,anon,authenticated;
drop trigger if exists mp_wish_validate_reference on public.items;
create constraint trigger mp_wish_validate_reference
 after insert or update on public.items deferrable initially deferred
 for each row execute function public.mp_wish_validate_reference();

commit;
