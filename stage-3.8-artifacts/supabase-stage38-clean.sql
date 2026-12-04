
-- schema.sql
-- =====================================================================
--  «Мій простір» — схема бази для Supabase
--  Вставте весь файл у Supabase → SQL Editor → New query → Run.
--  Можна запускати повторно: скрипт нічого не видаляє.
-- =====================================================================
create extension if not exists pgcrypto;

-- ---------- таблиці ----------
create table if not exists public.households (
  id          uuid primary key default gen_random_uuid(),
  name        text not null default 'Наша родина',
  created_by  uuid not null references auth.users(id) on delete cascade,
  created_at  timestamptz not null default now()
);

create table if not exists public.members (
  household_id uuid not null references public.households(id) on delete cascade,
  user_id      uuid not null references auth.users(id) on delete cascade,
  name         text not null default '',
  role         text not null default 'member' check (role in ('owner','member')),
  joined_at    timestamptz not null default now(),
  primary key (household_id, user_id)
);

create table if not exists public.invites (
  code         text primary key,
  household_id uuid not null references public.households(id) on delete cascade,
  created_by   uuid not null references auth.users(id) on delete cascade,
  expires_at   timestamptz not null default now() + interval '7 days',
  used_by      uuid references auth.users(id),
  used_at      timestamptz,
  revoked      boolean not null default false
);

-- Усі записи застосунку (справи, покупки, події, рецепти, вішліст, нотатки, журнал…)
-- id = "<вид>:<id запису>". private = бачить лише автор (перевіряється на сервері).
create table if not exists public.items (
  household_id uuid not null references public.households(id) on delete cascade,
  id           text not null,
  kind         text not null,
  owner_id     uuid not null references auth.users(id),
  private      boolean not null default false,
  deleted      boolean not null default false,
  data         jsonb not null default '{}'::jsonb,
  client_id    text,
  updated_by   uuid,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  primary key (household_id, id)
);
create index if not exists items_hh_updated on public.items (household_id, updated_at);

-- ---------- допоміжні функції ----------
create or replace function public.is_member(h uuid) returns boolean
language sql security definer stable set search_path = public as $$
  select exists (select 1 from members where household_id = h and user_id = auth.uid())
$$;

create or replace function public.is_owner(h uuid) returns boolean
language sql security definer stable set search_path = public as $$
  select exists (select 1 from members where household_id = h and user_id = auth.uid() and role = 'owner')
$$;

-- Автор запису незмінний; лише автор може зробити запис особистим чи спільним.
create or replace function public.items_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  if tg_op = 'UPDATE' then
    new.owner_id   := old.owner_id;
    new.created_at := old.created_at;
    if old.owner_id is distinct from auth.uid() then
      new.private := old.private;
    end if;
  else
    new.owner_id := auth.uid();
  end if;
  return new;
end $$;

drop trigger if exists items_guard on public.items;
create trigger items_guard before insert or update on public.items
  for each row execute function public.items_guard();

-- ---------- доступ (Row Level Security) ----------
alter table public.households enable row level security;
alter table public.members    enable row level security;
alter table public.invites    enable row level security;
alter table public.items      enable row level security;

drop policy if exists hh_select   on public.households;
drop policy if exists hh_update   on public.households;
drop policy if exists mem_select  on public.members;
drop policy if exists mem_update  on public.members;
drop policy if exists mem_delete  on public.members;
drop policy if exists inv_select  on public.invites;
drop policy if exists inv_update  on public.invites;
drop policy if exists items_select on public.items;
drop policy if exists items_insert on public.items;
drop policy if exists items_update on public.items;

create policy hh_select  on public.households for select using (public.is_member(id));
create policy hh_update  on public.households for update using (public.is_owner(id)) with check (public.is_owner(id));

create policy mem_select on public.members for select using (public.is_member(household_id));
create policy mem_update on public.members for update using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy mem_delete on public.members for delete using (user_id = auth.uid() or public.is_owner(household_id));

create policy inv_select on public.invites for select using (public.is_member(household_id));
create policy inv_update on public.invites for update using (public.is_member(household_id)) with check (public.is_member(household_id));

-- Спільні записи бачать і змінюють усі учасники родини; особисті — лише автор.
create policy items_select on public.items for select
  using (public.is_member(household_id) and (not private or owner_id = auth.uid()));
create policy items_insert on public.items for insert
  with check (public.is_member(household_id) and owner_id = auth.uid());
create policy items_update on public.items for update
  using (public.is_member(household_id) and (not private or owner_id = auth.uid()))
  with check (public.is_member(household_id));
-- Фізичне видалення заборонене: записи позначаються deleted = true (для синхронізації).

-- ---------- дії: створити родину, запросити, приєднатися ----------
create or replace function public.create_household(p_name text, p_member_name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare h uuid;
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  insert into households (name, created_by)
    values (coalesce(nullif(trim(p_name), ''), 'Наша родина'), auth.uid()) returning id into h;
  insert into members (household_id, user_id, name, role)
    values (h, auth.uid(), coalesce(trim(p_member_name), ''), 'owner');
  return h;
end $$;

create or replace function public.create_invite(p_household uuid) returns text
language plpgsql security definer set search_path = public as $$
declare c text;
begin
  if not public.is_member(p_household) then raise exception 'not a member'; end if;
  c := upper(encode(gen_random_bytes(6), 'hex'));
  insert into invites (code, household_id, created_by) values (c, p_household, auth.uid());
  return c;
end $$;

create or replace function public.join_household(p_code text, p_member_name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare inv public.invites;
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  select * into inv from invites where code = upper(trim(p_code)) for update;
  if not found or inv.revoked or inv.expires_at < now() or inv.used_by is not null then
    raise exception 'invalid or expired invite';
  end if;
  insert into members (household_id, user_id, name, role)
    values (inv.household_id, auth.uid(), coalesce(trim(p_member_name), ''), 'member')
    on conflict (household_id, user_id) do nothing;
  update invites set used_by = auth.uid(), used_at = now() where code = inv.code;
  return inv.household_id;
end $$;

revoke all on function public.create_household(text, text) from anon;
revoke all on function public.create_invite(uuid)          from anon;
revoke all on function public.join_household(text, text)   from anon;
grant execute on function public.create_household(text, text) to authenticated;
grant execute on function public.create_invite(uuid)          to authenticated;
grant execute on function public.join_household(text, text)   to authenticated;

-- ---------- живе оновлення між пристроями ----------
do $$ begin
  alter publication supabase_realtime add table public.items;
exception when duplicate_object then null; end $$;

-- V1.1: prevent self-promotion and membership reassignment.
revoke update on public.members from authenticated;
grant update(name) on public.members to authenticated;
create or replace function public.claim_family_task(p_household uuid,p_item text,p_person text) returns void
language plpgsql security definer set search_path=public as $$
begin
 if not public.is_member(p_household) then raise exception 'not a member'; end if;
 if not exists(select 1 from items where household_id=p_household and kind='people' and not deleted and data->>'id'=p_person and data->>'uid'=auth.uid()::text) then raise exception 'invalid assignee'; end if;
 update items set data=jsonb_set(data,'{who}',to_jsonb(p_person)),client_id=null
 where household_id=p_household and id=p_item and kind='tasks' and not private and not deleted and data->>'cat'='home' and coalesce(data->>'done','false')='false' and coalesce(data->>'who','')='';
 if not found then raise exception 'task unavailable'; end if;
end $$;
revoke all on function public.claim_family_task(uuid,text,text) from public;
grant execute on function public.claim_family_task(uuid,text,text) to authenticated;

-- supabase-test-sync.sql
-- Review and run only in the miy-prostir-test SQL Editor after schema.sql.
-- This migration leaves item payloads intact and disables writes from old clients.
begin;

alter table public.items add column if not exists revision integer not null default 1;

create or replace function public.items_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := clock_timestamp();
  new.updated_by := auth.uid();
  if tg_op = 'UPDATE' then
    new.household_id := old.household_id;
    new.id := old.id;
    new.kind := old.kind;
    new.owner_id := old.owner_id;
    new.created_at := old.created_at;
    new.revision := old.revision + 1;
  else
    new.owner_id := auth.uid();
    new.revision := 1;
  end if;
  return new;
end;
$$;

-- Read private relationship metadata internally. Missing references are private.
create or replace function public.mp_private_ref(p_household uuid, p_kind text, p_id text)
returns boolean language sql stable set search_path = '' as $$
  select coalesce(
    case when nullif(p_id, '') is null then false else (
      select i.private
      from public.items i
      where i.household_id = p_household and i.id = p_kind || ':' || p_id
    ) end,
    true
  );
$$;

create or replace function public.mp_must_be_private(p_household uuid, p_kind text, d jsonb)
returns boolean language sql stable set search_path = '' as $$
  select coalesce(d->>'private' = 'true', false) or case p_kind
    when 'archiveItems' then true
    when 'trashItems' then true
    when 'log' then public.mp_private_ref(p_household, 'tasks', d->>'tid')
    when 'finAccounts' then d->>'shared' is distinct from 'true'
    when 'finTx' then coalesce(d->>'scope' = 'personal', false)
      or public.mp_private_ref(p_household, 'finAccounts', d->>'accId')
      or public.mp_private_ref(p_household, 'finAccounts', d->>'accTo')
      or public.mp_private_ref(p_household, 'finGoals', d->>'goalId')
      or public.mp_private_ref(p_household, 'finPay', d->>'payId')
      or public.mp_private_ref(p_household, 'wish', d->>'wishId')
    when 'finPay' then public.mp_private_ref(p_household, 'finAccounts', d->>'accId')
    when 'finGoals' then coalesce(d->>'family' = 'false', false)
      or public.mp_private_ref(p_household, 'finAccounts', d->>'accId')
      or public.mp_private_ref(p_household, 'wish', d->>'wishId')
    when 'finBudgets' then coalesce(d->>'scope' = 'personal', false)
    when 'tasks' then public.mp_private_ref(p_household, 'finPay', d->>'payId')
    when 'events' then public.mp_private_ref(p_household, 'wishLists', d->>'listId')
    when 'wish' then public.mp_private_ref(p_household, 'wishLists', d->>'listId')
    else false
  end;
$$;

revoke all on function public.mp_private_ref(uuid,text,text) from public, anon, authenticated;
revoke all on function public.mp_must_be_private(uuid,text,jsonb) from public, anon, authenticated;

-- Preserve old test data and restrict existing records that derive privacy.
-- Repeat to propagate changes through account -> payment -> task, etc.
do $$
begin
  loop
    update public.items i set private = true
    where not i.deleted and not i.private
      and public.mp_must_be_private(i.household_id,i.kind,i.data);
    exit when not found;
  end loop;
end;
$$;

revoke truncate, references, trigger on public.households, public.members, public.invites, public.items
  from public, anon, authenticated;
revoke insert, update, delete on public.items from public, anon, authenticated;
revoke update on public.members from public, anon, authenticated;
grant select on public.households, public.members, public.items to authenticated;
grant update(name), delete on public.members to authenticated;
revoke select, insert, update, delete on public.invites from public, anon, authenticated;

-- UUID generation is available regardless of where pgcrypto was installed.
create or replace function public.create_invite(p_household uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare c text;
begin
  if not public.is_member(p_household) then raise exception 'not a member'; end if;
  c := upper(left(replace(gen_random_uuid()::text, '-', ''), 12));
  insert into public.invites (code, household_id, created_by)
  values (c, p_household, auth.uid());
  return c;
end;
$$;

revoke all on function public.create_household(text,text) from public, anon;
revoke all on function public.create_invite(uuid) from public, anon;
revoke all on function public.join_household(text,text) from public, anon;
grant execute on function public.create_household(text,text) to authenticated;
grant execute on function public.create_invite(uuid) to authenticated;
grant execute on function public.join_household(text,text) to authenticated;

create or replace function public.mp_sync_items(p_household uuid, p_changes jsonb)
returns table(id text, revision integer, deleted boolean, private boolean)
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  change record;
  changed public.items%rowtype;
begin
  if actor is null or not public.is_member(p_household) then
    raise exception 'Household access denied' using errcode = '42501';
  end if;

  -- Serialize complete changesets in this household, including derived privacy.
  perform 1 from public.households h where h.id = p_household for update;
  perform 1 from public.members m where m.household_id = p_household and m.user_id = actor for share;
  if not found then raise exception 'Household access denied' using errcode = '42501'; end if;

  for change in
    select c.* from jsonb_to_recordset(p_changes)
      as c(id text, kind text, data jsonb, private boolean, deleted boolean, expected integer)
    order by c.id
  loop
    if change.kind is null or change.kind not in (
      'people','finSet','finCats','finAccounts','finGoals','finPay','finBudgets','wishLists',
      'tasks','events','shop','stock','recipes','menu','templates','wish','notes','hist',
      'log','finTx','homeItems','trashItems','archiveItems'
    ) or change.private is null or change.deleted is null
      or change.id is null or length(change.id) > 300
      or split_part(change.id, ':', 1) <> change.kind
      or position(':' in change.id) = 0
      or (not change.deleted and (
        jsonb_typeof(change.data) is distinct from 'object'
        or change.data->>'id' is distinct from substring(change.id from length(change.kind)+2)
      ))
    then raise exception 'Invalid item' using errcode = '22023'; end if;

    if change.kind = 'people' and exists (
      select 1 from public.items i where i.household_id=p_household and i.id=change.id
      and nullif(i.data->>'uid','') is not null and i.data->>'uid'<>actor::text
      and (change.deleted or i.data->>'uid' is distinct from change.data->>'uid')
    ) then raise exception 'Member identity cannot be changed' using errcode = '42501'; end if;

    if change.kind = 'people' and not change.deleted and nullif(change.data->>'uid','') is not null
      and change.data->>'uid' <> actor::text
      and not exists (
        select 1 from public.items i where i.household_id=p_household and i.id=change.id
        and i.data->>'uid'=change.data->>'uid'
      )
    then raise exception 'Invalid member identity' using errcode = '42501'; end if;

    if change.expected is not null and not change.deleted and exists (
      select 1 from public.items i where i.household_id=p_household and i.id=change.id
      and not i.private and i.owner_id<>actor and change.private
    ) then
      raise exception 'Only the item owner can change visibility' using errcode = '42501';
    end if;

    if change.expected is null then
      if change.deleted then raise exception 'Invalid deletion' using errcode = '22023'; end if;
      insert into public.items as i (household_id,id,kind,owner_id,data,private)
      values (p_household, change.id, change.kind, actor, change.data, change.private)
      on conflict on constraint items_pkey do nothing returning i.* into changed;
    else
      update public.items i
      set data = case when change.deleted then '{}'::jsonb else change.data end,
          deleted = change.deleted,
          private = case when change.deleted then i.private else change.private end
      where i.household_id = p_household and i.id = change.id and i.kind = change.kind
        and i.revision = change.expected
        and (not i.private or i.owner_id = actor)
        and (change.deleted or i.private = change.private or i.owner_id = actor)
      returning i.* into changed;
    end if;

    if not found then raise exception 'Item changed or is no longer writable' using errcode = '40001'; end if;
    id := changed.id;
    revision := changed.revision;
    deleted := changed.deleted;
    private := changed.private;
    return next;
  end loop;

  if exists (
    select 1 from public.items i
    where i.household_id = p_household and not i.deleted and not i.private
      and public.mp_must_be_private(p_household,i.kind,i.data)
  ) then
    raise exception 'A linked item must be private. Review its visibility and owner.' using errcode = '23514';
  end if;
end;
$$;

revoke all on function public.mp_sync_items(uuid,jsonb) from public, anon;
grant execute on function public.mp_sync_items(uuid,jsonb) to authenticated;
commit;

-- supabase-stage3-ledger.sql
-- Review on an isolated database after supabase-test-sync.sql.
-- The ledger uses the existing operation ID and leg as its stable key.
-- No operation data, IDs, owners or revisions are rewritten by this migration.
begin;

create or replace function public.mp_finance_legs(d jsonb)
returns table(leg integer, account_id text, delta numeric)
language sql immutable set search_path = '' as $$
  select movement.leg, movement.account_id, movement.delta
  from (values
    (1, nullif(d->>'accId',''), case d->>'type'
      when 'income' then (d->>'amount')::numeric
      when 'refund' then (d->>'amount')::numeric
      when 'adjust' then (d->>'amount')::numeric
      when 'expense' then -(d->>'amount')::numeric
      when 'transfer' then -(d->>'amount')::numeric - coalesce((d->>'fee')::numeric,0)
      when 'save' then case when nullif(d->>'accTo','') is not null then -(d->>'amount')::numeric end
      when 'unsave' then case when nullif(d->>'accTo','') is not null then -(d->>'amount')::numeric end
    end),
    (2, nullif(d->>'accTo',''), case
      when d->>'type'='transfer' or (d->>'type' in ('save','unsave') and nullif(d->>'accId','') is not null)
      then coalesce(nullif((d->>'amountTo')::numeric,0),(d->>'amount')::numeric)
    end)
  ) as movement(leg,account_id,delta)
  where movement.account_id is not null and movement.delta is not null
    and coalesce(d->>'status','') not in ('planned','cancelled');
$$;

create or replace function public.mp_finance_valid(d jsonb)
returns boolean language sql immutable set search_path = '' as $$
 select coalesce(
   d->>'type' in ('income','refund','adjust','expense','transfer','save','unsave')
   and d->>'date' ~ '^\d{4}-\d{2}-\d{2}$'
   and jsonb_typeof(d->'amount')='number'
   and d->>'amount' ~ '^-?\d{1,15}$'
   and (d->>'type'='adjust' or (d->>'amount')::numeric>0)
   and (d->'fee' is null or jsonb_typeof(d->'fee')='number' and d->>'fee' ~ '^\d{1,14}$')
   and (d->'amountTo' is null or jsonb_typeof(d->'amountTo')='number' and d->>'amountTo' ~ '^\d{1,15}$')
   and (d->>'type'<>'transfer' or (
       nullif(d->>'accId','') is not null and nullif(d->>'accTo','') is not null
       and d->>'accId'<>d->>'accTo'))
   and (not d ? 'status' or d->>'status' in ('posted','planned','cancelled'))
 ,false);
$$;

revoke all on function public.mp_finance_legs(jsonb), public.mp_finance_valid(jsonb) from public, anon, authenticated;

-- Stop on ambiguous legacy data. The owner can identify rows locally with the audit query in the guide.
do $$
begin
 if exists (
   select from public.items tx
   where tx.kind='finTx' and not tx.deleted
     and (not public.mp_finance_valid(tx.data) or exists (
       select from public.mp_finance_legs(tx.data) leg
       where not exists(select from public.items a where a.household_id=tx.household_id
         and a.id='finAccounts:'||leg.account_id and a.kind='finAccounts' and not a.deleted)
     ))
 ) then raise exception 'Review legacy financial operations before enabling the ledger'; end if;
end;
$$;

do $$
begin
 if to_regprocedure('public.mp_sync_items_v2_internal(uuid,jsonb)') is null then
  alter function public.mp_sync_items(uuid,jsonb) rename to mp_sync_items_v2_internal;
 end if;
end;
$$;
revoke all on function public.mp_sync_items_v2_internal(uuid,jsonb) from public, anon, authenticated;

create or replace function public.mp_sync_items(p_household uuid,p_changes jsonb)
returns table(id text,revision integer,deleted boolean,private boolean)
language plpgsql security definer set search_path = '' as $$
declare c record;
declare account_ref text;
declare actor uuid := auth.uid();
begin
 if actor is null or not public.is_member(p_household) then
   raise exception 'Household access denied' using errcode='42501';
 end if;
 perform 1 from public.households h where h.id=p_household for update;
 perform 1 from public.members m where m.household_id=p_household and m.user_id=actor for share;
 if not found then raise exception 'Household access denied' using errcode='42501'; end if;

 -- Exact retries return the existing revisions. Stale requests with different contents still fail.
 if jsonb_typeof(p_changes)='array' and jsonb_array_length(p_changes)>0 and not exists(
   select from jsonb_to_recordset(p_changes) as ch(id text,kind text,data jsonb,private boolean,deleted boolean,expected integer)
   left join public.items item on item.household_id=p_household and item.id=ch.id
   where item.id is null or item.kind is distinct from ch.kind or item.updated_by is distinct from actor
    or item.revision is distinct from coalesce(ch.expected,0)+1 or item.deleted is distinct from ch.deleted
    or (not item.deleted and (item.private is distinct from ch.private or item.data is distinct from ch.data))
 ) then
  return query select item.id,item.revision,item.deleted,item.private from public.items item
    join jsonb_array_elements(p_changes) elem on item.id=elem->>'id'
    where item.household_id=p_household;
  return;
 end if;

 for c in
  select ch.*,previous.data as old_data,previous.owner_id as old_owner,
    previous.private as old_private,previous.deleted as old_deleted
  from jsonb_to_recordset(p_changes) as ch(id text,kind text,data jsonb,private boolean,deleted boolean,expected integer)
  left join public.items previous on previous.household_id=p_household and previous.id=ch.id
 loop
  if c.old_private and c.old_owner<>actor then
   raise exception 'Item access denied' using errcode='42501';
  end if;
  if c.kind='finAccounts' then
   if c.old_owner is not null and c.old_owner<>actor then
    raise exception 'Only the account owner may edit account settings' using errcode='42501';
   end if;
   if not c.deleted and (c.data->>'cur' is null or
      not coalesce(c.data->>'init','0') ~ '^-?\d{1,15}$') then
    raise exception 'Invalid account currency or opening balance' using errcode='22023';
   end if;
   if c.old_data is not null and (c.deleted or c.data->>'cur' is distinct from c.old_data->>'cur')
     and exists (select from public.items tx where tx.household_id=p_household and tx.kind='finTx' and not tx.deleted
       and (tx.data->>'accId'=c.old_data->>'id' or tx.data->>'accTo'=c.old_data->>'id')) then
     raise exception 'An account with operations must be archived and retain its currency' using errcode='22023';
   end if;
  elsif c.kind='finTx' then
   if not c.deleted and not public.mp_finance_valid(c.data) then
    raise exception 'Invalid financial operation' using errcode='22023';
   end if;
   for account_ref in
    select distinct ref from unnest(array[c.old_data->>'accId',c.old_data->>'accTo',
      c.data->>'accId',c.data->>'accTo']) as refs(ref) where nullif(ref,'') is not null
   loop
    if not exists(
     select from public.items a where a.household_id=p_household and a.id='finAccounts:'||account_ref
      and a.kind='finAccounts' and not a.deleted and (not a.private or a.owner_id=actor)
    ) and not exists(
     select from jsonb_array_elements(p_changes) item
     where item->>'id'='finAccounts:'||account_ref and item->>'kind'='finAccounts'
       and item->'expected'='null'::jsonb and item->'deleted'='false'::jsonb
       and not exists(select from public.items a where a.household_id=p_household and a.id='finAccounts:'||account_ref)
    ) then
     raise exception 'Account unavailable' using errcode='42501';
    end if;
   end loop;
  end if;
 end loop;
 return query select result.* from public.mp_sync_items_v2_internal(p_household,p_changes) result;
end;
$$;
revoke all on function public.mp_sync_items(uuid,jsonb) from public, anon;
grant execute on function public.mp_sync_items(uuid,jsonb) to authenticated;

-- One statement supplies items and the missing share of their balance in the same database snapshot.
-- The JSON projection exposes only a shared account ID, booking date and net minor units.
create or replace function public.mp_finance_snapshot(p_household uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
 select jsonb_build_object(
  'rows', (select coalesce(jsonb_agg(to_jsonb(item) order by item.id),'[]'::jsonb)
   from public.items item where item.household_id=p_household and (not item.private or item.owner_id=auth.uid())),
  'movements', (select coalesce(jsonb_agg(to_jsonb(net) order by net.account_id,net.date),'[]'::jsonb) from (
    select leg.account_id,tx.data->>'date' as date,sum(leg.delta)::text as delta
    from public.items tx
    cross join lateral public.mp_finance_legs(tx.data) leg
    join public.items shared on shared.household_id=tx.household_id and shared.id='finAccounts:'||leg.account_id
      and shared.kind='finAccounts' and not shared.deleted and not shared.private and shared.data->>'shared'='true'
    where tx.household_id=p_household and tx.kind='finTx' and not tx.deleted and tx.private and tx.owner_id<>auth.uid()
    group by leg.account_id,tx.data->>'date' having sum(leg.delta)<>0
   ) net))
 where auth.uid() is not null and public.is_member(p_household);
$$;
revoke all on function public.mp_finance_snapshot(uuid) from public, anon;
grant execute on function public.mp_finance_snapshot(uuid) to authenticated;
commit;

-- supabase-stage32-operations.sql
-- Apply to an isolated project after supabase-stage3-ledger.sql. Existing records are not rewritten.
begin;

create or replace function public.mp_finance_legs(d jsonb)
returns table(leg integer, account_id text, delta numeric)
language sql immutable set search_path = '' as $$
  select movement.leg, movement.account_id, movement.delta
  from (values
    (1, nullif(d->>'accId',''), case d->>'type'
      when 'income' then (d->>'amount')::numeric
      when 'refund' then (d->>'amount')::numeric
      when 'adjust' then (d->>'amount')::numeric
      when 'fee' then -(d->>'amount')::numeric
      when 'expense' then -(d->>'amount')::numeric
      when 'transfer' then -(d->>'amount')::numeric - coalesce((d->>'fee')::numeric,0)
      when 'save' then case when nullif(d->>'accTo','') is not null then -(d->>'amount')::numeric end
      when 'unsave' then case when nullif(d->>'accTo','') is not null then -(d->>'amount')::numeric end
    end),
    (2, nullif(d->>'accTo',''), case
      when d->>'type'='transfer' or (d->>'type' in ('save','unsave') and nullif(d->>'accId','') is not null)
      then coalesce(nullif((d->>'amountTo')::numeric,0),(d->>'amount')::numeric)
    end)
  ) as movement(leg,account_id,delta)
  where movement.account_id is not null and movement.delta is not null
    and coalesce(d->>'status','') not in ('planned','cancelled');
$$;

create or replace function public.mp_finance_valid(d jsonb)
returns boolean language sql immutable set search_path = '' as $$
 select coalesce(
   d->>'type' in ('income','refund','adjust','expense','fee','transfer','save','unsave')
   and d->>'date' ~ '^\d{4}-\d{2}-\d{2}$'
   and jsonb_typeof(d->'amount')='number'
   and d->>'amount' ~ '^-?\d{1,15}$'
   and (d->>'type'='adjust' or (d->>'amount')::numeric>0)
   and (d->'fee' is null or jsonb_typeof(d->'fee')='number' and d->>'fee' ~ '^\d{1,14}$')
   and (d->'amountTo' is null or jsonb_typeof(d->'amountTo')='number' and d->>'amountTo' ~ '^\d{1,15}$')
   and (d->>'type'<>'transfer' or (
       nullif(d->>'accId','') is not null and nullif(d->>'accTo','') is not null
       and d->>'accId'<>d->>'accTo'))
   and (not d ? 'status' or d->>'status' in ('posted','planned','cancelled'))
 ,false);
$$;

revoke all on function public.mp_finance_legs(jsonb), public.mp_finance_valid(jsonb) from public, anon, authenticated;

create or replace function public.mp_must_be_private(p_household uuid, p_kind text, d jsonb)
returns boolean language sql stable set search_path = '' as $$
  select coalesce(d->>'private' = 'true', false) or case p_kind
    when 'archiveItems' then true
    when 'trashItems' then true
    when 'log' then public.mp_private_ref(p_household, 'tasks', d->>'tid')
    when 'finAccounts' then d->>'shared' is distinct from 'true'
    when 'finTx' then public.mp_private_ref(p_household, 'finTx', d->>'refundOf')
      or coalesce(d->>'scope' = 'personal', false)
      or public.mp_private_ref(p_household, 'finAccounts', d->>'accId')
      or public.mp_private_ref(p_household, 'finAccounts', d->>'accTo')
      or public.mp_private_ref(p_household, 'finGoals', d->>'goalId')
      or public.mp_private_ref(p_household, 'finPay', d->>'payId')
      or public.mp_private_ref(p_household, 'wish', d->>'wishId')
    when 'finPay' then public.mp_private_ref(p_household, 'finAccounts', d->>'accId')
    when 'finGoals' then coalesce(d->>'family' = 'false', false)
      or public.mp_private_ref(p_household, 'finAccounts', d->>'accId')
      or public.mp_private_ref(p_household, 'wish', d->>'wishId')
    when 'finBudgets' then coalesce(d->>'scope' = 'personal', false)
    when 'tasks' then public.mp_private_ref(p_household, 'finPay', d->>'payId')
    when 'events' then public.mp_private_ref(p_household, 'wishLists', d->>'listId')
    when 'wish' then public.mp_private_ref(p_household, 'wishLists', d->>'listId')
    else false
  end;
$$;

create or replace function public.mp_finance32_guard() returns trigger
language plpgsql set search_path = '' as $$
declare
  source public.items%rowtype;
  account_record public.items%rowtype;
  account_ref text;
  total numeric;
  part jsonb;
  first_refund_date text;
begin
  if tg_op='UPDATE' and new.kind='finTx' and old.data->>'type'='expense' and not old.deleted then
    select coalesce(sum((item.data->>'amount')::numeric),0), min(item.data->>'date')
      into total, first_refund_date
      from public.items item where item.household_id=new.household_id and item.kind='finTx'
        and not item.deleted and item.data->>'refundOf'=old.data->>'id'
        and coalesce(item.data->>'status','posted')='posted';
    if total>0 and (new.deleted or new.data->>'type' is distinct from 'expense'
      or coalesce(new.data->>'status','posted')<>'posted'
      or new.data->>'cur' is distinct from old.data->>'cur'
      or new.data->>'date'>first_refund_date or coalesce((new.data->>'amount')::numeric,0)<total) then
      raise exception 'Review the linked refunds first' using errcode='22023';
    end if;
  end if;
  if new.deleted then return new; end if;
  if new.kind='finAccounts' then
    if tg_op='UPDATE' and not old.deleted and
       (coalesce(old.data->>'init','0') is distinct from coalesce(new.data->>'init','0')
        or coalesce(old.data->>'openedOn','') is distinct from coalesce(new.data->>'openedOn','')) then
      raise exception 'Use a separate reconciliation operation' using errcode='22023';
    end if;
    if nullif(new.data->>'openedOn','') is not null then perform (new.data->>'openedOn')::date; end if;
    return new;
  end if;
  if new.kind<>'finTx' then return new; end if;

  perform (new.data->>'date')::date;
  for account_ref in select distinct ref
    from unnest(array[new.data->>'accId',new.data->>'accTo']) ref
    where nullif(ref,'') is not null
  loop
    select * into account_record from public.items a where a.household_id=new.household_id
      and a.id='finAccounts:'||account_ref and a.kind='finAccounts' and not a.deleted;
    if not found then continue; end if; -- The enclosing RPC checks account existence and ownership.
    if nullif(account_record.data->>'openedOn','') is not null
       and (new.data->>'date')::date < (account_record.data->>'openedOn')::date then
      raise exception 'Operation precedes account opening' using errcode='22023';
    end if;
    if (account_ref=new.data->>'accId' and nullif(new.data->>'cur','') is not null and
        new.data->>'cur' is distinct from account_record.data->>'cur') or
       (account_ref=new.data->>'accTo' and nullif(new.data->>'toCur','') is not null and
        new.data->>'toCur' is distinct from account_record.data->>'cur') then
      raise exception 'The operation currency must match the account currency' using errcode='22023';
    end if;
  end loop;
  if new.data ? 'splits' then
    total := 0;
    for part in select value from jsonb_array_elements(new.data->'splits') loop
      if new.data->>'type'<>'expense' or coalesce(part->>'amount','') !~ '^[1-9][0-9]{0,14}$'
        or nullif(part->>'catId','') is null then
        raise exception 'Invalid split' using errcode='22023';
      end if;
      total := total+(part->>'amount')::numeric;
    end loop;
    if total>0 and total<>(new.data->>'amount')::numeric then
      raise exception 'Split amounts must sum to operation amount' using errcode='22023';
    end if;
  end if;
  if nullif(new.data->>'refundOf','') is not null then
    select * into source from public.items item where item.household_id=new.household_id
      and item.id='finTx:'||(new.data->>'refundOf') and item.kind='finTx' and not item.deleted
      and (not item.private or item.owner_id=auth.uid());
    if not found or new.id=source.id or source.data->>'type' is distinct from 'expense'
       or new.data->>'type' is distinct from 'refund'
       or coalesce(source.data->>'status','posted')<>'posted'
       or source.data->>'cur' is distinct from new.data->>'cur'
       or source.data->>'date'>new.data->>'date' then
      raise exception 'Refund source unavailable' using errcode='22023';
    end if;
    if coalesce(new.data->>'status','posted')='posted' then
      select coalesce(sum((item.data->>'amount')::numeric),0) into total
      from public.items item where item.household_id=new.household_id and item.kind='finTx'
       and item.id<>new.id and not item.deleted and item.data->>'refundOf'=source.data->>'id'
       and coalesce(item.data->>'status','posted')='posted';
      if total+(new.data->>'amount')::numeric>(source.data->>'amount')::numeric then
        raise exception 'Refund exceeds remaining amount' using errcode='22023';
      end if;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.mp_finance32_guard() from public, anon, authenticated;
drop trigger if exists finance32_guard on public.items;
create trigger finance32_guard before insert or update on public.items
for each row execute function public.mp_finance32_guard();
commit;

-- supabase-stage33-reserves.sql
-- Apply after supabase-stage32-operations.sql in an isolated test project.
-- Reserve journals are separate from the financial ledger. No existing data is rewritten.
begin;

create or replace function public.mp_must_be_private(p_household uuid, p_kind text, d jsonb)
returns boolean language sql stable set search_path = '' as $$
  select coalesce(d->>'private' = 'true', false) or case p_kind
    when 'archiveItems' then true
    when 'trashItems' then true
    when 'log' then public.mp_private_ref(p_household, 'tasks', d->>'tid')
    when 'finAccounts' then d->>'shared' is distinct from 'true'
    when 'finTx' then public.mp_private_ref(p_household, 'finTx', d->>'refundOf')
      or coalesce(d->>'scope' = 'personal', false)
      or public.mp_private_ref(p_household, 'finAccounts', d->>'accId')
      or public.mp_private_ref(p_household, 'finAccounts', d->>'accTo')
      or public.mp_private_ref(p_household, 'finGoals', d->>'goalId')
      or public.mp_private_ref(p_household, 'finPay', d->>'payId')
      or public.mp_private_ref(p_household, 'wish', d->>'wishId')
    when 'finPay' then public.mp_private_ref(p_household, 'finAccounts', d->>'accId')
    when 'finGoals' then coalesce(d->>'family' = 'false', false)
      or public.mp_private_ref(p_household, 'finAccounts', d->>'accId')
      or public.mp_private_ref(p_household, 'wish', d->>'wishId')
    when 'finReserves' then d->>'scope' is distinct from 'family'
      or public.mp_private_ref(p_household, 'finAccounts', d->>'accId')
      or exists (select 1 from jsonb_each(coalesce(d->'buckets','{}')) bucket
        where public.mp_private_ref(p_household,'finGoals',bucket.value->>'goalId')
           or public.mp_private_ref(p_household,'wish',bucket.value->>'wishId'))
    when 'finBudgets' then coalesce(d->>'scope' in ('personal','all'), false)
      or public.mp_private_ref(p_household, 'finGoals', d->>'goalId')
      or exists (select 1 from jsonb_array_elements_text(coalesce(d->'accounts','[]')) account_id
        where public.mp_private_ref(p_household,'finAccounts',account_id))
    when 'tasks' then public.mp_private_ref(p_household, 'finPay', d->>'payId')
    when 'events' then public.mp_private_ref(p_household, 'wishLists', d->>'listId')
    when 'wish' then public.mp_private_ref(p_household, 'wishLists', d->>'listId')
    else false
  end;
$$;

create or replace function public.mp_sync_items_v2_internal(p_household uuid, p_changes jsonb)
returns table(id text, revision integer, deleted boolean, private boolean)
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  change record;
  changed public.items%rowtype;
begin
  if actor is null or not public.is_member(p_household) then
    raise exception 'Household access denied' using errcode = '42501';
  end if;

  -- Serialize complete changesets in this household, including derived privacy.
  perform 1 from public.households h where h.id = p_household for update;
  perform 1 from public.members m where m.household_id = p_household and m.user_id = actor for share;
  if not found then raise exception 'Household access denied' using errcode = '42501'; end if;

  for change in
    select c.* from jsonb_to_recordset(p_changes)
      as c(id text, kind text, data jsonb, private boolean, deleted boolean, expected integer)
    order by c.id
  loop
    if change.kind is null or change.kind not in (
      'people','finSet','finCats','finAccounts','finGoals','finPay','finBudgets','finReserves','wishLists',
      'tasks','events','shop','stock','recipes','menu','templates','wish','notes','hist',
      'log','finTx','homeItems','trashItems','archiveItems'
    ) or change.private is null or change.deleted is null
      or change.id is null or length(change.id) > 300
      or split_part(change.id, ':', 1) <> change.kind
      or position(':' in change.id) = 0
      or (not change.deleted and (
        jsonb_typeof(change.data) is distinct from 'object'
        or change.data->>'id' is distinct from substring(change.id from length(change.kind)+2)
      ))
    then raise exception 'Invalid item' using errcode = '22023'; end if;

    if change.kind = 'people' and exists (
      select 1 from public.items i where i.household_id=p_household and i.id=change.id
      and nullif(i.data->>'uid','') is not null and i.data->>'uid'<>actor::text
      and (change.deleted or i.data->>'uid' is distinct from change.data->>'uid')
    ) then raise exception 'Member identity cannot be changed' using errcode = '42501'; end if;

    if change.kind = 'people' and not change.deleted and nullif(change.data->>'uid','') is not null
      and change.data->>'uid' <> actor::text
      and not exists (
        select 1 from public.items i where i.household_id=p_household and i.id=change.id
        and i.data->>'uid'=change.data->>'uid'
      )
    then raise exception 'Invalid member identity' using errcode = '42501'; end if;

    if change.expected is not null and not change.deleted and exists (
      select 1 from public.items i where i.household_id=p_household and i.id=change.id
      and not i.private and i.owner_id<>actor and change.private
    ) then
      raise exception 'Only the item owner can change visibility' using errcode = '42501';
    end if;

    if change.expected is null then
      if change.deleted then raise exception 'Invalid deletion' using errcode = '22023'; end if;
      insert into public.items as i (household_id,id,kind,owner_id,data,private)
      values (p_household, change.id, change.kind, actor, change.data, change.private)
      on conflict on constraint items_pkey do nothing returning i.* into changed;
    else
      update public.items i
      set data = case when change.deleted then '{}'::jsonb else change.data end,
          deleted = change.deleted,
          private = case when change.deleted then i.private else change.private end
      where i.household_id = p_household and i.id = change.id and i.kind = change.kind
        and i.revision = change.expected
        and (not i.private or i.owner_id = actor)
        and (change.deleted or i.private = change.private or i.owner_id = actor)
      returning i.* into changed;
    end if;

    if not found then raise exception 'Item changed or is no longer writable' using errcode = '40001'; end if;
    id := changed.id;
    revision := changed.revision;
    deleted := changed.deleted;
    private := changed.private;
    return next;
  end loop;

  if exists (
    select 1 from public.items i
    where i.household_id = p_household and not i.deleted and not i.private
      and public.mp_must_be_private(p_household,i.kind,i.data)
  ) then
    raise exception 'A linked item must be private. Review its visibility and owner.' using errcode = '23514';
  end if;
end;
$$;


-- Resolve and validate the complete result under the same household lock as the financial ledger.
create or replace function public.mp_reserve_positions(p_household uuid, book jsonb, asof date, p_private boolean, p_owner uuid, excluded text default null)
returns table(bucket text, amount numeric)
language sql stable set search_path = '' as $$
 with expenses as (
   select e.id,e.data from public.items e
   where e.household_id=p_household and e.kind='finTx' and not e.deleted and e.id is distinct from excluded
     and e.private=p_private and (not p_private or e.owner_id=p_owner)
     and e.data->>'type'='expense' and e.data->>'accId'=book->>'accId' and (e.data->>'date')::date<=asof
     and coalesce(e.data->>'status','posted')='posted' and jsonb_array_length(coalesce(e.data->'reserveParts','[]'))>0
 ),
 refunded as (
   select e.id,coalesce(sum((r.data->>'amount')::numeric),0) as total
   from expenses e left join public.items r on r.household_id=p_household and r.kind='finTx'
    and not r.deleted and r.private=p_private and (not p_private or r.owner_id=p_owner)
    and r.data->>'type'='refund' and r.data->>'accId'=book->>'accId' and 'finTx:'||(r.data->>'refundOf')=e.id
    and (r.data->>'date')::date<=asof and coalesce(r.data->>'status','posted')='posted'
   group by e.id
 ),
 legs as (
   select leg->>'id' as id,(leg->>'delta')::numeric as delta
   from jsonb_array_elements(book->'events') event
   cross join lateral jsonb_array_elements(event->'legs') leg
   where (event->>'date')::date<=asof
   union all
   select part->>'id',-(part->>'amount')::numeric+
    case when coalesce(book->'buckets'->(part->>'id')->>'restore','true')='false' then 0 else
     trunc((part->>'amount')::numeric*least(refunded.total,(e.data->>'amount')::numeric)/(e.data->>'amount')::numeric) end
   from expenses e join refunded on refunded.id=e.id
   cross join lateral jsonb_array_elements(e.data->'reserveParts') part
 )
 select id,sum(delta) from legs group by id;
$$;

create or replace function public.mp_reserve_validate_book(p_household uuid, b public.items, before_book jsonb, asof date)
returns void language plpgsql set search_path = '' as $$
declare
 a public.items%rowtype;
 entry jsonb;
 leg jsonb;
 bucket jsonb;
 bucket_id text;
 prior_count integer := jsonb_array_length(coalesce(before_book->'events','[]'));
 event_count integer;
 event_index integer := 0;
 running_book jsonb;
 current_reserved numeric;
 old_reserved numeric;
 funding numeric;
 legacy numeric;
 book_accounts integer;
 bank_count integer;
 leg_count integer;
begin
 if b.deleted or jsonb_typeof(b.data->'events') is distinct from 'array' or jsonb_typeof(b.data->'buckets') is distinct from 'object'
  or b.id is distinct from ('finReserves:'||(b.data->>'accId')) then
  raise exception 'Invalid reserve book' using errcode='22023';
 end if;
 select * into a from public.items account where account.household_id=p_household and account.kind='finAccounts'
  and account.id='finAccounts:'||(b.data->>'accId') and not account.deleted;
 if not found or a.private<>b.private or (a.private and a.owner_id<>b.owner_id)
    or b.data->>'scope' is distinct from (case when a.private then 'personal' else 'family' end)
    or a.data->>'cur' is distinct from b.data->>'cur' then
  raise exception 'Reserve source unavailable' using errcode='42501';
 end if;
 if before_book is not null and exists(select from jsonb_object_keys(before_book->'buckets') k where not b.data->'buckets' ? k) then
  raise exception 'Reserve records must be archived' using errcode='22023';
 end if;

 select count(*) filter(where asset->>'status'<>'archive'),
        count(*) filter(where asset->>'mode'='bank' and asset->>'status'<>'archive')
 into book_accounts,bank_count from jsonb_each(b.data->'buckets') bucket(key,asset);
 if bank_count>0 and (book_accounts<>1 or a.data->>'type' not in ('savings','deposit')) then
  raise exception 'The savings account is already committed' using errcode='22023';
 end if;
 for bucket_id,bucket in select key,value from jsonb_each(b.data->'buckets') loop
  if bucket->>'id' is distinct from bucket_id or coalesce(bucket->>'kind','') not in ('envelope','fund')
    or coalesce(bucket->>'status','') not in ('active','done','archive')
    or coalesce(bucket->>'target','') !~ '^\d{1,15}$'
    or (before_book->'buckets' ? bucket_id and before_book->'buckets'->bucket_id->>'kind' is distinct from bucket->>'kind') then
   raise exception 'Invalid reserve bucket' using errcode='22023';
  end if;
  if not b.private and (public.mp_private_ref(p_household,'finGoals',bucket->>'goalId')
     or public.mp_private_ref(p_household,'wish',bucket->>'wishId')) then
   raise exception 'Reserve links must have the same visibility' using errcode='42501';
  end if;
  if before_book->'buckets' ? bucket_id and before_book->'buckets'->bucket_id->>'restore' is distinct from bucket->>'restore'
   and exists(select 1 from public.items tx
      cross join lateral jsonb_array_elements(coalesce(tx.data->'reserveParts','[]')) part
      where tx.household_id=p_household and tx.kind='finTx' and not tx.deleted and tx.data->>'accId'=b.data->>'accId'
       and part->>'id'=bucket_id) then
   raise exception 'Return policy is fixed after reserve usage' using errcode='22023';
  end if;
 end loop;

 event_count:=jsonb_array_length(b.data->'events');
 if event_count<prior_count or (
  select count(distinct e->>'id') from jsonb_array_elements(b.data->'events') e
 )<>event_count then raise exception 'Reserve journal must be append-only' using errcode='22023'; end if;
 select coalesce(sum(movement.delta),0)+coalesce((a.data->>'init')::numeric,0) into funding
 from public.items tx cross join lateral public.mp_finance_legs(tx.data) movement
 where tx.household_id=p_household and tx.kind='finTx' and not tx.deleted
  and movement.account_id=b.data->>'accId' and tx.data->>'date'<=asof::text
  and tx.data->>'date'>=coalesce(nullif(a.data->>'openedOn',''),'0001-01-01');
 if coalesce(nullif(a.data->>'openedOn',''),'0001-01-01')>asof::text or
    a.data->>'archived'='true' or a.data->>'inAvail'='false' or a.data->>'type'='credit' then funding:=0; end if;
 with previous_savings as (
  select sum(case when tx.data->>'type'='save' then (tx.data->>'amount')::numeric else -(tx.data->>'amount')::numeric end) as outstanding,
    array_agg(distinct coalesce(tx.data->>'accId','')) filter(where tx.data->>'type'='save') as sources
  from public.items tx
  where tx.household_id=p_household and tx.kind='finTx' and not tx.deleted
    and tx.private=b.private and (not b.private or tx.owner_id=b.owner_id)
    and (tx.data->>'type'='save' and nullif(tx.data->>'accTo','') is null
     or tx.data->>'type'='unsave' and nullif(tx.data->>'accId','') is null)
    and coalesce(tx.data->>'status','posted')='posted' and tx.data->>'date'<=asof::text
  group by tx.data->>'goalId',coalesce(tx.data->>'cur',b.data->>'cur')
 )
 select case when coalesce(bool_or(outstanding>0 and (cardinality(sources)<>1 or ''=any(sources))),false)
   then null
   else coalesce(sum(outstanding) filter(where outstanding>0 and (b.data->>'accId')=any(sources)),0) end
 into legacy from previous_savings;

 running_book:=jsonb_set(b.data,'{events}',coalesce(before_book->'events','[]'));
 for entry in select value from jsonb_array_elements(b.data->'events') loop
  if event_index<prior_count then
   if entry is distinct from (before_book->'events'->event_index) then
    raise exception 'Reserve journal must be append-only' using errcode='22023';
   end if;
  else
   if jsonb_typeof(entry->'legs') is distinct from 'array'
    or coalesce(entry->>'id','') !~ '^[A-Za-z0-9_-]{1,100}$'
    or coalesce(entry->>'date','') !~ '^\d{4}-\d{2}-\d{2}$'
    or (entry->>'date')::date>asof+1 or bank_count>0 then
    raise exception 'Invalid reserve movement' using errcode='22023';
   end if;
   leg_count:=jsonb_array_length(entry->'legs');
   if leg_count not between 1 and 2 or
    (select count(distinct x->>'id') from jsonb_array_elements(entry->'legs') x)<>leg_count then
    raise exception 'Invalid reserve movement' using errcode='22023';
   end if;
   for leg in select value from jsonb_array_elements(entry->'legs') loop
    if coalesce(leg->>'delta','') !~ '^-?[1-9][0-9]{0,14}$' or
       not b.data->'buckets' ? (leg->>'id') then
     raise exception 'Invalid reserve leg' using errcode='22023';
    end if;
   end loop;
   if leg_count=2 and (select sum((x->>'delta')::numeric) from jsonb_array_elements(entry->'legs') x)<>0 then
    raise exception 'A reserve transfer must balance' using errcode='22023';
   end if;
   select coalesce(sum(greatest(0,amount)),0) into old_reserved
    from public.mp_reserve_positions(p_household,running_book,greatest(asof,(entry->>'date')::date),b.private,b.owner_id);
   running_book:=jsonb_set(running_book,'{events}',running_book->'events'||jsonb_build_array(entry));
   if exists(select 1 from public.mp_reserve_positions(p_household,running_book,greatest(asof,(entry->>'date')::date),b.private,b.owner_id) pos
       join jsonb_array_elements(entry->'legs') x on x->>'id'=pos.bucket where (x->>'delta')::numeric<0 and pos.amount<0) then
    raise exception 'Insufficient reserve position' using errcode='22023';
   end if;
   select coalesce(sum(greatest(0,amount)),0) into current_reserved
    from public.mp_reserve_positions(p_household,running_book,greatest(asof,(entry->>'date')::date),b.private,b.owner_id);
   if current_reserved>old_reserved and (legacy is null or current_reserved+legacy>funding) then
    raise exception 'Insufficient available account balance' using errcode='22023';
   end if;
  end if;
  event_index:=event_index+1;
 end loop;
 if exists(select 1 from public.mp_reserve_positions(p_household,b.data,asof,b.private,b.owner_id) position
   where b.data->'buckets'->position.bucket->>'status'='archive'
    and coalesce(before_book->'buckets'->position.bucket->>'status','active')<>'archive'
    and position.amount<>0) then
  raise exception 'Release the reserve before archiving' using errcode='22023';
 end if;
 if bank_count>0 and (legacy is null or legacy>0 or exists(select 1 from public.mp_reserve_positions(p_household,b.data,asof,b.private,b.owner_id) where amount<>0)) then
  raise exception 'Bank savings and virtual reserves overlap' using errcode='22023';
 end if;
end;
$$;

create or replace function public.mp_reserve_validate_expense(p_household uuid, tx public.items, asof date)
returns void language plpgsql set search_path = '' as $$
declare
 b public.items%rowtype;
 part jsonb;
 total numeric := 0;
 available numeric;
begin
 if tx.deleted or not tx.data ? 'reserveParts' then return; end if;
 if jsonb_typeof(tx.data->'reserveParts') is distinct from 'array' then
  raise exception 'Invalid reserve allocation' using errcode='22023';
 end if;
 if jsonb_array_length(tx.data->'reserveParts')=0 then return; end if;
 select * into b from public.items book where book.household_id=p_household and book.kind='finReserves' and not book.deleted
  and book.id='finReserves:'||(tx.data->>'accId');
 if not found or b.private<>tx.private or (b.private and b.owner_id<>tx.owner_id)
    or b.data->>'cur' is distinct from tx.data->>'cur' then
  raise exception 'Reserve unavailable' using errcode='42501';
 end if;
 if tx.data->>'type'<>'expense' or coalesce(tx.data->>'status','posted')<>'posted'
   or (tx.data->>'date')::date>asof+1
   or (select count(distinct p->>'id') from jsonb_array_elements(tx.data->'reserveParts') p)<>jsonb_array_length(tx.data->'reserveParts') then
  raise exception 'Invalid reserve allocation' using errcode='22023';
 end if;
 for part in select value from jsonb_array_elements(tx.data->'reserveParts') loop
  if coalesce(part->>'amount','') !~ '^[1-9][0-9]{0,14}$'
   or b.data->'buckets'->(part->>'id')->>'kind' is distinct from 'envelope' then
   raise exception 'Invalid reserve allocation' using errcode='22023';
  end if;
  select amount into available
   from public.mp_reserve_positions(p_household,b.data,greatest(asof,(tx.data->>'date')::date),b.private,b.owner_id,tx.id)
   where bucket=part->>'id';
  if coalesce(available,0)<(part->>'amount')::numeric then
   raise exception 'Insufficient reserve position' using errcode='40001';
  end if;
  total:=total+(part->>'amount')::numeric;
 end loop;
 if total>(tx.data->>'amount')::numeric then
  raise exception 'Reserve allocation exceeds expense' using errcode='22023';
 end if;
end;
$$;

-- Keep the existing atomic RPC available only to this wrapper. Preserve its revision and retry semantics.
do $$
begin
 if to_regprocedure('public.mp_sync_items_v32(uuid,jsonb)') is null then
  alter function public.mp_sync_items(uuid,jsonb) rename to mp_sync_items_v32;
 end if;
end;
$$;
revoke all on function public.mp_sync_items_v32(uuid,jsonb) from public, anon, authenticated;
revoke all on function public.mp_sync_items_v2_internal(uuid,jsonb) from public, anon, authenticated;

create or replace function public.mp_sync_items(p_household uuid, p_changes jsonb)
returns table(id text,revision integer,deleted boolean,private boolean)
language plpgsql security definer set search_path = '' as $$
declare
 candidate public.items%rowtype;
 previous jsonb;
 change jsonb;
 asof date := timezone('Europe/Kyiv',now())::date;
 actor uuid := auth.uid();
begin
 if actor is null or not public.is_member(p_household) then
  raise exception 'Household access denied' using errcode='42501';
 end if;
 perform 1 from public.households h where h.id=p_household for update;
 perform 1 from public.members m where m.household_id=p_household and m.user_id=actor for share;
 if not found then raise exception 'Household access denied' using errcode='42501'; end if;

 select jsonb_object_agg(item.id,jsonb_build_object('data',item.data,'revision',item.revision)) into previous
 from public.items item join jsonb_array_elements(p_changes) requested on requested->>'id'=item.id
 where item.household_id=p_household;
 return query select result.* from public.mp_sync_items_v32(p_household,p_changes) result;

 for change in select value from jsonb_array_elements(p_changes) loop
  select * into candidate from public.items item where item.household_id=p_household and item.id=change->>'id';
  if candidate.revision=(previous->candidate.id->>'revision')::integer then continue; end if;
  if candidate.kind='finReserves' then
   perform public.mp_reserve_validate_book(p_household,candidate,previous->candidate.id->'data',asof);
  elsif candidate.kind='finTx' then
   perform public.mp_reserve_validate_expense(p_household,candidate,asof);
  elsif candidate.kind='finAccounts' and exists(
   select from public.items book where book.household_id=p_household and book.kind='finReserves' and not book.deleted
    and book.data->>'accId'=coalesce(candidate.data->>'id',previous->candidate.id->'data'->>'id')
    and (candidate.deleted or candidate.private<>book.private or candidate.data->>'cur' is distinct from book.data->>'cur')
  ) then
   raise exception 'An account with reserve history must retain its currency and visibility' using errcode='22023';
  end if;
 end loop;
end;
$$;
revoke all on function public.mp_reserve_positions(uuid,jsonb,date,boolean,uuid,text),
 public.mp_reserve_validate_book(uuid,public.items,jsonb,date), public.mp_reserve_validate_expense(uuid,public.items,date)
 from public, anon, authenticated;
revoke all on function public.mp_sync_items(uuid,jsonb) from public, anon;
grant execute on function public.mp_sync_items(uuid,jsonb) to authenticated;
commit;

-- supabase-stage34-obligations.sql
-- Apply after supabase-stage33-reserves.sql on a test project. No existing records are converted.
begin;

create or replace function public.mp_must_be_private(p_household uuid, p_kind text, d jsonb)
returns boolean language sql stable set search_path = '' as $$
  select coalesce(d->>'private' = 'true', false) or case p_kind
    when 'archiveItems' then true
    when 'trashItems' then true
    when 'log' then public.mp_private_ref(p_household, 'tasks', d->>'tid')
    when 'finAccounts' then d->>'shared' is distinct from 'true'
    when 'finDebts' then d->>'scope' is distinct from 'family'
      or public.mp_private_ref(p_household,'finAccounts',d->>'accId')
      or public.mp_private_ref(p_household,'finAccounts',d->>'reserveAccountId')
      or public.mp_private_ref(p_household,'notes',d->>'noteId')
      or public.mp_private_ref(p_household,'shop',d->>'shopId')
      or public.mp_private_ref(p_household,'wish',d->>'wishId')
    when 'finShared' then d->>'scope' is distinct from 'family'
    when 'finTx' then coalesce(d->>'type' in ('settlementOut','settlementIn'),false)
      or public.mp_private_ref(p_household,'finDebts',d->>'debtId')
      or public.mp_private_ref(p_household, 'finTx', d->>'refundOf')
      or coalesce(d->>'scope' = 'personal', false)
      or public.mp_private_ref(p_household, 'finAccounts', d->>'accId')
      or public.mp_private_ref(p_household, 'finAccounts', d->>'accTo')
      or public.mp_private_ref(p_household, 'finGoals', d->>'goalId')
      or public.mp_private_ref(p_household, 'finPay', d->>'payId')
      or public.mp_private_ref(p_household, 'wish', d->>'wishId')
    when 'finPay' then public.mp_private_ref(p_household, 'finAccounts', d->>'accId')
    when 'finGoals' then coalesce(d->>'family' = 'false', false)
      or public.mp_private_ref(p_household, 'finAccounts', d->>'accId')
      or public.mp_private_ref(p_household, 'wish', d->>'wishId')
    when 'finReserves' then d->>'scope' is distinct from 'family'
      or public.mp_private_ref(p_household, 'finAccounts', d->>'accId')
      or exists (select 1 from jsonb_each(coalesce(d->'buckets','{}')) bucket
        where public.mp_private_ref(p_household,'finGoals',bucket.value->>'goalId')
           or public.mp_private_ref(p_household,'wish',bucket.value->>'wishId'))
    when 'finBudgets' then coalesce(d->>'scope' in ('personal','all'), false)
      or public.mp_private_ref(p_household, 'finGoals', d->>'goalId')
      or exists (select 1 from jsonb_array_elements_text(coalesce(d->'accounts','[]')) account_id
        where public.mp_private_ref(p_household,'finAccounts',account_id))
    when 'tasks' then public.mp_private_ref(p_household, 'finPay', d->>'payId')
    when 'events' then public.mp_private_ref(p_household, 'wishLists', d->>'listId')
    when 'wish' then public.mp_private_ref(p_household, 'wishLists', d->>'listId')
    else false
  end;
$$;

create or replace function public.mp_sync_items_v2_internal(p_household uuid, p_changes jsonb)
returns table(id text, revision integer, deleted boolean, private boolean)
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  change record;
  changed public.items%rowtype;
begin
  if actor is null or not public.is_member(p_household) then
    raise exception 'Household access denied' using errcode = '42501';
  end if;

  -- Serialize complete changesets in this household, including derived privacy.
  perform 1 from public.households h where h.id = p_household for update;
  perform 1 from public.members m where m.household_id = p_household and m.user_id = actor for share;
  if not found then raise exception 'Household access denied' using errcode = '42501'; end if;

  for change in
    select c.* from jsonb_to_recordset(p_changes)
      as c(id text, kind text, data jsonb, private boolean, deleted boolean, expected integer)
    order by c.id
  loop
    if change.kind is null or change.kind not in (
      'people','finSet','finCats','finAccounts','finGoals','finPay','finBudgets','finReserves','finDebts','finShared','wishLists',
      'tasks','events','shop','stock','recipes','menu','templates','wish','notes','hist',
      'log','finTx','homeItems','trashItems','archiveItems'
    ) or change.private is null or change.deleted is null
      or change.id is null or length(change.id) > 300
      or split_part(change.id, ':', 1) <> change.kind
      or position(':' in change.id) = 0
      or (not change.deleted and (
        jsonb_typeof(change.data) is distinct from 'object'
        or change.data->>'id' is distinct from substring(change.id from length(change.kind)+2)
      ))
    then raise exception 'Invalid item' using errcode = '22023'; end if;

    if change.kind = 'people' and exists (
      select 1 from public.items i where i.household_id=p_household and i.id=change.id
      and nullif(i.data->>'uid','') is not null and i.data->>'uid'<>actor::text
      and (change.deleted or i.data->>'uid' is distinct from change.data->>'uid')
    ) then raise exception 'Member identity cannot be changed' using errcode = '42501'; end if;

    if change.kind = 'people' and not change.deleted and nullif(change.data->>'uid','') is not null
      and change.data->>'uid' <> actor::text
      and not exists (
        select 1 from public.items i where i.household_id=p_household and i.id=change.id
        and i.data->>'uid'=change.data->>'uid'
      )
    then raise exception 'Invalid member identity' using errcode = '42501'; end if;

    if change.expected is not null and not change.deleted and exists (
      select 1 from public.items i where i.household_id=p_household and i.id=change.id
      and not i.private and i.owner_id<>actor and change.private
    ) then
      raise exception 'Only the item owner can change visibility' using errcode = '42501';
    end if;

    if change.expected is null then
      if change.deleted then raise exception 'Invalid deletion' using errcode = '22023'; end if;
      insert into public.items as i (household_id,id,kind,owner_id,data,private)
      values (p_household, change.id, change.kind, actor, change.data, change.private)
      on conflict on constraint items_pkey do nothing returning i.* into changed;
    else
      update public.items i
      set data = case when change.deleted then '{}'::jsonb else change.data end,
          deleted = change.deleted,
          private = case when change.deleted then i.private else change.private end
      where i.household_id = p_household and i.id = change.id and i.kind = change.kind
        and i.revision = change.expected
        and (not i.private or i.owner_id = actor)
        and (change.deleted or i.private = change.private or i.owner_id = actor)
      returning i.* into changed;
    end if;

    if not found then raise exception 'Item changed or is no longer writable' using errcode = '40001'; end if;
    id := changed.id;
    revision := changed.revision;
    deleted := changed.deleted;
    private := changed.private;
    return next;
  end loop;

  if exists (
    select 1 from public.items i
    where i.household_id = p_household and not i.deleted and not i.private
      and public.mp_must_be_private(p_household,i.kind,i.data)
  ) then
    raise exception 'A linked item must be private. Review its visibility and owner.' using errcode = '23514';
  end if;
end;
$$;

create or replace function public.mp_finance_legs(d jsonb)
returns table(leg integer, account_id text, delta numeric)
language sql immutable set search_path = '' as $$
  select movement.leg, movement.account_id, movement.delta
  from (values
    (1, nullif(d->>'accId',''), case d->>'type'
      when 'debtIn' then (d->>'amount')::numeric
      when 'debtOut' then -(d->>'amount')::numeric
      when 'settlementIn' then (d->>'amount')::numeric
      when 'settlementOut' then -(d->>'amount')::numeric
      when 'income' then (d->>'amount')::numeric
      when 'refund' then (d->>'amount')::numeric
      when 'adjust' then (d->>'amount')::numeric
      when 'fee' then -(d->>'amount')::numeric
      when 'expense' then -(d->>'amount')::numeric
      when 'transfer' then -(d->>'amount')::numeric - coalesce((d->>'fee')::numeric,0)
      when 'save' then case when nullif(d->>'accTo','') is not null then -(d->>'amount')::numeric end
      when 'unsave' then case when nullif(d->>'accTo','') is not null then -(d->>'amount')::numeric end
    end),
    (2, nullif(d->>'accTo',''), case
      when d->>'type'='debtIn' then -(d->>'principal')::numeric
      when d->>'type'='debtOut' then (d->>'principal')::numeric
      when d->>'type'='transfer' or (d->>'type' in ('save','unsave') and nullif(d->>'accId','') is not null)
      then coalesce(nullif((d->>'amountTo')::numeric,0),(d->>'amount')::numeric)
    end)
  ) as movement(leg,account_id,delta)
  where movement.account_id is not null and movement.delta is not null
    and coalesce(d->>'status','') not in ('planned','cancelled');
$$;

create or replace function public.mp_finance_valid(d jsonb)
returns boolean language sql immutable set search_path = '' as $$
 select coalesce(
   d->>'type' in ('income','refund','adjust','expense','fee','transfer','save','unsave','debtIn','debtOut','settlementIn','settlementOut')
   and d->>'date' ~ '^\d{4}-\d{2}-\d{2}$'
   and jsonb_typeof(d->'amount')='number'
   and d->>'amount' ~ '^-?\d{1,15}$'
   and (d->>'type'='adjust' or (d->>'amount')::numeric>0)
   and (d->'fee' is null or jsonb_typeof(d->'fee')='number' and d->>'fee' ~ '^\d{1,14}$')
   and (d->'amountTo' is null or jsonb_typeof(d->'amountTo')='number' and d->>'amountTo' ~ '^\d{1,15}$')
   and (d->>'type'<>'transfer' or (
       nullif(d->>'accId','') is not null and nullif(d->>'accTo','') is not null
       and d->>'accId'<>d->>'accTo'))
   and (not d ? 'status' or d->>'status' in ('posted','planned','cancelled'))
 ,false);
$$;

create or replace function public.mp_reserve_positions(p_household uuid, book jsonb, asof date, p_private boolean, p_owner uuid, excluded text default null)
returns table(bucket text, amount numeric)
language sql stable set search_path = '' as $$
 with expenses as (
   select e.id,e.data from public.items e
   where e.household_id=p_household and e.kind='finTx' and not e.deleted and e.id is distinct from excluded
     and e.private=p_private and (not p_private or e.owner_id=p_owner)
     and (e.data->>'type'='expense' or e.data->>'type'='debtOut' and e.data->>'debtRole'='repay') and e.data->>'accId'=book->>'accId' and (e.data->>'date')::date<=asof
     and coalesce(e.data->>'status','posted')='posted' and jsonb_array_length(coalesce(e.data->'reserveParts','[]'))>0
 ),
 refunded as (
   select e.id,coalesce(sum((r.data->>'amount')::numeric),0) as total
   from expenses e left join public.items r on r.household_id=p_household and r.kind='finTx'
    and not r.deleted and r.private=p_private and (not p_private or r.owner_id=p_owner)
    and r.data->>'type'='refund' and r.data->>'accId'=book->>'accId' and 'finTx:'||(r.data->>'refundOf')=e.id
    and (r.data->>'date')::date<=asof and coalesce(r.data->>'status','posted')='posted'
   group by e.id
 ),
 legs as (
   select leg->>'id' as id,(leg->>'delta')::numeric as delta
   from jsonb_array_elements(book->'events') event
   cross join lateral jsonb_array_elements(event->'legs') leg
   where (event->>'date')::date<=asof
   union all
   select part->>'id',-(part->>'amount')::numeric+
    case when coalesce(book->'buckets'->(part->>'id')->>'restore','true')='false' then 0 else
     trunc((part->>'amount')::numeric*least(refunded.total,(e.data->>'amount')::numeric)/(e.data->>'amount')::numeric) end
   from expenses e join refunded on refunded.id=e.id
   cross join lateral jsonb_array_elements(e.data->'reserveParts') part
 )
 select id,sum(delta) from legs group by id;
$$;

create or replace function public.mp_reserve_validate_expense(p_household uuid, tx public.items, asof date)
returns void language plpgsql set search_path = '' as $$
declare
 b public.items%rowtype;
 part jsonb;
 total numeric := 0;
 available numeric;
begin
 if tx.deleted or not tx.data ? 'reserveParts' then return; end if;
 if jsonb_typeof(tx.data->'reserveParts') is distinct from 'array' then
  raise exception 'Invalid reserve allocation' using errcode='22023';
 end if;
 if jsonb_array_length(tx.data->'reserveParts')=0 then return; end if;
 select * into b from public.items book where book.household_id=p_household and book.kind='finReserves' and not book.deleted
  and book.id='finReserves:'||(tx.data->>'accId');
 if not found or b.private<>tx.private or (b.private and b.owner_id<>tx.owner_id)
    or b.data->>'cur' is distinct from tx.data->>'cur' then
  raise exception 'Reserve unavailable' using errcode='42501';
 end if;
 if tx.data->>'type'='debtOut' and tx.data->>'status'='cancelled' then return; end if;
 if not (tx.data->>'type'='expense' or tx.data->>'type'='debtOut' and tx.data->>'debtRole'='repay')
   or coalesce(tx.data->>'status','posted')<>'posted'
   or (tx.data->>'date')::date>asof+1
   or (select count(distinct p->>'id') from jsonb_array_elements(tx.data->'reserveParts') p)<>jsonb_array_length(tx.data->'reserveParts') then
  raise exception 'Invalid reserve allocation' using errcode='22023';
 end if;
 for part in select value from jsonb_array_elements(tx.data->'reserveParts') loop
  if coalesce(part->>'amount','') !~ '^[1-9][0-9]{0,14}$'
   or b.data->'buckets'->(part->>'id')->>'kind' is distinct from 'envelope' then
   raise exception 'Invalid reserve allocation' using errcode='22023';
  end if;
  select amount into available
   from public.mp_reserve_positions(p_household,b.data,greatest(asof,(tx.data->>'date')::date),b.private,b.owner_id,tx.id)
   where bucket=part->>'id';
  if coalesce(available,0)<(part->>'amount')::numeric then
   raise exception 'Insufficient reserve position' using errcode='40001';
  end if;
  total:=total+(part->>'amount')::numeric;
 end loop;
 if total>(tx.data->>'amount')::numeric then
  raise exception 'Reserve allocation exceeds expense' using errcode='22023';
 end if;
end;
$$;

create or replace function public.mp_obligation_member(p_household uuid, p_person text)
returns uuid language sql stable set search_path = '' as $$
 select member.user_id from public.items person join public.members member on member.household_id=person.household_id
   and member.user_id::text=person.data->>'uid'
 where person.household_id=p_household and person.id='people:'||p_person and not person.deleted and not person.private
 limit 1;
$$;

create or replace function public.mp_shared_visible(p_household uuid,p_id text)
returns boolean language sql stable security definer set search_path = '' as $$
 select public.is_member(p_household) and exists(
  select 1 from public.items item where item.household_id=p_household and item.id=p_id and item.kind='finShared'
   and (item.owner_id=auth.uid() or not item.private and exists(
    select 1 from jsonb_array_elements(coalesce(item.data->'shares','[]')) share
     where public.mp_obligation_member(p_household,share->>'id')=auth.uid())));
$$;
revoke all on function public.mp_shared_visible(uuid,text) from public, anon;
grant execute on function public.mp_shared_visible(uuid,text) to authenticated;

drop policy if exists items_select on public.items;
create policy items_select on public.items for select to authenticated using (
 public.is_member(household_id) and (not private or owner_id=auth.uid())
 and (kind<>'finShared' or public.mp_shared_visible(household_id,id))
);

create or replace function public.mp_finance_snapshot(p_household uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
 select jsonb_build_object(
  'rows', (select coalesce(jsonb_agg(to_jsonb(item) order by item.id),'[]'::jsonb)
   from public.items item where item.household_id=p_household and (not item.private or item.owner_id=auth.uid())
    and (item.kind<>'finShared' or public.mp_shared_visible(p_household,item.id))),
  'movements', (select coalesce(jsonb_agg(to_jsonb(net) order by net.account_id,net.date),'[]'::jsonb) from (
    select leg.account_id,tx.data->>'date' as date,sum(leg.delta)::text as delta
    from public.items tx
    cross join lateral public.mp_finance_legs(tx.data) leg
    join public.items shared on shared.household_id=tx.household_id and shared.id='finAccounts:'||leg.account_id
      and shared.kind='finAccounts' and not shared.deleted and not shared.private and shared.data->>'shared'='true'
    where tx.household_id=p_household and tx.kind='finTx' and not tx.deleted and tx.private and tx.owner_id<>auth.uid()
    group by leg.account_id,tx.data->>'date' having sum(leg.delta)<>0
   ) net))
 where auth.uid() is not null and public.is_member(p_household);
$$;
revoke all on function public.mp_finance_snapshot(uuid) from public, anon;
grant execute on function public.mp_finance_snapshot(uuid) to authenticated;

create or replace function public.mp_debt_check(p_household uuid,debt public.items,before_debt jsonb)
returns void language plpgsql set search_path = '' as $$
declare
 tx public.items%rowtype;
 opening numeric;
 borrowed numeric:=0;
 repaid numeric:=0;
 originated integer:=0;
 deposits integer:=0;
 forgiven numeric:=0;
 terms jsonb;
 part jsonb;
 linked public.items%rowtype;
 expected_end text;
begin
 if debt.deleted or coalesce(debt.data->>'opening','') !~ '^\d{1,15}$'
    or coalesce(debt.data->>'kind','') not in ('debt','loan','card','installment')
    or coalesce(debt.data->>'direction','') not in ('owed','receivable')
    or coalesce(debt.data->>'cur','') not in ('UAH','USD','EUR','GBP','PLN','JPY','KWD')
    or coalesce(debt.data->>'status','') not in ('active','archive')
    or coalesce(debt.data->>'start','') !~ '^\d{4}-\d{2}-\d{2}$' then
  raise exception 'Invalid obligation' using errcode='22023';
 end if;
 perform (debt.data->>'start')::date;
 if nullif(debt.data->>'due','') is not null and (debt.data->>'due')::date<(debt.data->>'start')::date then
  raise exception 'Invalid maturity date' using errcode='22023';
 end if;
 if before_debt is not null and exists(select 1 from unnest(array['opening','kind','cur','direction','scope','start']) key
   where before_debt->key is distinct from debt.data->key) then
  raise exception 'Obligation basis is immutable' using errcode='22023';
 end if;
 if nullif(debt.data->>'accId','') is not null then
  select * into linked from public.items a where a.household_id=p_household and a.id='finAccounts:'||(debt.data->>'accId') and not a.deleted;
  if not found or linked.data->>'cur' is distinct from debt.data->>'cur' or linked.private and linked.owner_id<>debt.owner_id then
   raise exception 'Obligation account unavailable' using errcode='42501';
  end if;
  if linked.data->>'type'='credit' and exists(select 1 from public.items other
    where other.household_id=p_household and other.kind='finDebts' and not other.deleted and other.id<>debt.id
      and other.data->>'accId'=linked.data->>'id' and other.data->>'status'<>'archive') then
   raise exception 'The credit account already represents another obligation' using errcode='22023';
  end if;
 end if;
 if nullif(debt.data->>'reserveId','') is not null and not exists(
  select 1 from public.items book where book.household_id=p_household and book.kind='finReserves' and not book.deleted
   and book.id='finReserves:'||(debt.data->>'reserveAccountId') and book.data->>'cur'=debt.data->>'cur'
   and (not book.private or debt.private and book.owner_id=debt.owner_id)
   and book.data->'buckets'->(debt.data->>'reserveId')->>'kind'='envelope') then
  raise exception 'Obligation reserve unavailable' using errcode='42501';
 end if;
 opening:=(debt.data->>'opening')::numeric;
 if debt.data->>'kind'='installment' and (
    coalesce(debt.data->>'cost','') !~ '^[1-9][0-9]{0,14}$' or coalesce(debt.data->>'deposit','') !~ '^\d{1,15}$'
    or (debt.data->>'cost')::numeric<>(debt.data->>'deposit')::numeric+opening or opening<=0) then
  raise exception 'Invalid installment funding' using errcode='22023';
 end if;
 terms:=coalesce(debt.data->'terms','[]');
 if jsonb_typeof(terms) is distinct from 'array' or jsonb_array_length(terms)>360 or
   (select count(distinct term->>'id') from jsonb_array_elements(terms) term)<>jsonb_array_length(terms) then
  raise exception 'Invalid schedule' using errcode='22023';
 end if;
 if exists(select 1 from jsonb_array_elements(terms) term where coalesce(term->>'date','') !~ '^\d{4}-\d{2}-\d{2}$'
   or (term->>'date')::date<(debt.data->>'start')::date or exists(select 1 from unnest(array['principal','interest','fee']) component
    where coalesce(term->>component,'') !~ '^\d{1,15}$')) then
  raise exception 'Invalid schedule components' using errcode='22023';
 end if;
 if (select count(distinct charge->>'id') from jsonb_array_elements(coalesce(debt.data->'charges','[]')) charge)
   <>jsonb_array_length(coalesce(debt.data->'charges','[]')) then
  raise exception 'Repeated obligation adjustment' using errcode='22023';
 end if;
 for part in select value from jsonb_array_elements(coalesce(debt.data->'charges','[]')) loop
  if coalesce(part->>'amount','') !~ '^[1-9][0-9]{0,14}$'
   or coalesce(part->>'kind','') not in ('forgive','interest','fee') then
   raise exception 'Invalid obligation adjustment' using errcode='22023';
  end if;
  if part->>'kind'='forgive' then forgiven:=forgiven+(part->>'amount')::numeric; end if;
 end loop;
 if before_debt ? 'charges' and exists(select 1 from jsonb_array_elements(before_debt->'charges') charge
   where not coalesce(debt.data->'charges','[]') @> jsonb_build_array(charge)) then
  raise exception 'Obligation adjustments must be retained' using errcode='22023';
 end if;
 for tx in select * from public.items item where item.household_id=p_household and item.kind='finTx' and not item.deleted
   and item.data->>'debtId'=debt.data->>'id'
 loop
  if tx.private<>debt.private or tx.private and tx.owner_id<>debt.owner_id
    or tx.data->>'cur' is distinct from debt.data->>'cur'
    or (tx.data->>'date')::date<(debt.data->>'start')::date
    or coalesce(tx.data->>'debtRole','') not in ('originate','repay','deposit')
    or coalesce(tx.data->>'principal','') !~ '^\d{1,15}$'
    or coalesce(tx.data->>'interest','') !~ '^\d{1,15}$'
    or coalesce(tx.data->>'fee','') !~ '^\d{1,15}$' then
   raise exception 'Invalid obligation movement' using errcode='22023';
  end if;
  expected_end:=case when (debt.data->>'direction'='owed')=(tx.data->>'debtRole'='originate') and tx.data->>'debtRole'<>'deposit'
    then 'debtIn' else 'debtOut' end;
  if tx.data->>'type' is distinct from expected_end or
    (tx.data->>'principal')::numeric+(tx.data->>'interest')::numeric+(tx.data->>'fee')::numeric<>(tx.data->>'amount')::numeric or
    nullif(tx.data->>'accTo','') is distinct from (case when linked.data->>'type'='credit' and debt.data->>'direction'='owed'
     and tx.data->>'debtRole'<>'deposit' then linked.data->>'id' end) then
   raise exception 'Invalid obligation posting' using errcode='22023';
  end if;
  if coalesce(tx.data->>'status','posted')<>'posted' then continue; end if;
  if nullif(tx.data->>'termId','') is not null and not (tx.data->>'termId'='due' and debt.data->>'kind'='debt'
    or exists(select 1 from jsonb_array_elements(terms) term where term->>'id'=tx.data->>'termId' and coalesce(term->>'cancelled','false')<>'true')) then
   raise exception 'The scheduled payment is unavailable' using errcode='22023';
  end if;
  if tx.data->>'debtRole'='originate' then
   originated:=originated+1;
   borrowed:=borrowed+(tx.data->>'principal')::numeric;
   if opening<>0 or tx.data->>'amount'<>tx.data->>'principal' then raise exception 'Duplicate originating balance' using errcode='22023'; end if;
  elsif tx.data->>'debtRole'='deposit' then
   deposits:=deposits+1;
   if debt.data->>'kind'<>'installment' or tx.data->>'principal' is distinct from debt.data->>'deposit' or tx.data->>'amount'<>tx.data->>'principal' then
    raise exception 'Invalid installment deposit' using errcode='22023';
   end if;
  else repaid:=repaid+(tx.data->>'principal')::numeric;
  end if;
 end loop;
 if originated>1 or deposits>1 or opening+borrowed<repaid+forgiven or
    debt.data->>'status'='archive' and opening+borrowed<>repaid+forgiven then
  raise exception 'Obligation principal is already committed' using errcode='40001';
 end if;
end;
$$;

create or replace function public.mp_shared_check(p_household uuid, shared public.items, before_share jsonb, actor uuid)
returns void language plpgsql set search_path = '' as $$
declare
 payer text:=shared.data->>'payer';
 person text;
 share jsonb;
 payment jsonb;
 old_payment jsonb;
 settlement_total numeric;
begin
 if shared.deleted or coalesce(shared.data->>'amount','') !~ '^[1-9][0-9]{0,14}$'
   or jsonb_typeof(shared.data->'shares') is distinct from 'array'
   or jsonb_typeof(shared.data->'settlements') is distinct from 'array'
   or exists(select key from jsonb_object_keys(shared.data) key
     where key not in ('id','title','scope','cur','amount','date','payer','method','catId','shares','settlements','status'))
   or (not shared.private and not public.mp_shared_visible(p_household,shared.id)) then
  raise exception 'Invalid shared expense' using errcode='42501';
 end if;
 if (before_share is null and actor<>shared.owner_id)
  or (not shared.private and public.mp_obligation_member(p_household,payer) is distinct from shared.owner_id) then
  raise exception 'Payer unavailable' using errcode='42501';
 end if;
 if coalesce(before_share->'settlements','[]')<>'[]'::jsonb then
  if before_share-'settlements' is distinct from shared.data-'settlements' or
    exists(select 1 from jsonb_array_elements(before_share->'settlements') old
     where not exists(select 1 from jsonb_array_elements(shared.data->'settlements') new
       where new->>'id'=old->>'id')) then
   raise exception 'Settled shares must be retained' using errcode='22023';
  end if;
 elsif before_share is not null and actor<>shared.owner_id and before_share-'settlements' is distinct from shared.data-'settlements' then
  raise exception 'Only the payer can edit shares' using errcode='42501';
 end if;
 if jsonb_array_length(shared.data->'shares')<2 or
   (select count(distinct share_row->>'id') from jsonb_array_elements(shared.data->'shares') share_row)<>jsonb_array_length(shared.data->'shares') or
   not exists(select 1 from jsonb_array_elements(shared.data->'shares') share_row where share_row->>'id'=payer) then
  raise exception 'Invalid shares' using errcode='22023';
 end if;
 for share in select value from jsonb_array_elements(shared.data->'shares') loop
  if coalesce(share->>'amount','') !~ '^\d{1,15}$'
   or exists(select key from jsonb_object_keys(share) key where key not in ('id','amount'))
   or (not shared.private and public.mp_obligation_member(p_household,share->>'id') is null) then
   raise exception 'Invalid share' using errcode='22023';
  end if;
  select coalesce(sum((s->>'amount')::numeric),0) into settlement_total
   from jsonb_array_elements(shared.data->'settlements') s
   where s->>'person'=share->>'id' and coalesce(s->>'cancelled','false')<>'true';
  if settlement_total>(share->>'amount')::numeric then raise exception 'Share already settled' using errcode='40001'; end if;
 end loop;
 if (select sum((s->>'amount')::numeric) from jsonb_array_elements(shared.data->'shares') s)<>(shared.data->>'amount')::numeric
  or (select count(distinct s->>'id') from jsonb_array_elements(shared.data->'settlements') s)<>jsonb_array_length(shared.data->'settlements') then
  raise exception 'Shares or settlements do not balance' using errcode='22023';
 end if;
 for payment in select value from jsonb_array_elements(shared.data->'settlements') loop
  person:=payment->>'person';
  if person=payer or coalesce(payment->>'amount','') !~ '^[1-9][0-9]{0,14}$'
   or not exists(select 1 from jsonb_array_elements(shared.data->'shares') s where s->>'id'=person)
   or exists(select key from jsonb_object_keys(payment) key where key not in ('id','person','amount','date','cancelled')) then
   raise exception 'Invalid settlement' using errcode='22023';
  end if;
  select value into old_payment from jsonb_array_elements(coalesce(before_share->'settlements','[]')) where value->>'id'=payment->>'id';
  if old_payment is not distinct from payment then continue; end if;
  if not shared.private and public.mp_obligation_member(p_household,person) is distinct from actor then
   raise exception 'Only a participant can change their own settlement' using errcode='42501';
  end if;
  if old_payment is not null and (old_payment-'cancelled' is distinct from payment-'cancelled'
    or coalesce(old_payment->>'cancelled','false')='true' or payment->>'cancelled' is distinct from 'true') then
   raise exception 'Previous settlement is immutable' using errcode='22023';
  end if;
  if not exists(select 1 from public.items tx where tx.household_id=p_household and tx.kind='finTx' and not tx.deleted
    and tx.owner_id=actor and tx.private and tx.data->>'type'='settlementOut'
    and tx.data->>'sharedId'=shared.data->>'id' and tx.data->>'settlementId'=payment->>'id'
    and tx.data->>'amount'=payment->>'amount' and tx.data->>'cur'=shared.data->>'cur' and tx.data->>'date'=payment->>'date'
    and coalesce(tx.data->>'status','posted')=(case when payment->>'cancelled'='true' then 'cancelled' else 'posted' end))
    or payment->>'cancelled'='true' and exists(select 1 from public.items receipt where receipt.household_id=p_household
      and receipt.kind='finTx' and not receipt.deleted and receipt.data->>'type'='settlementIn' and receipt.data->>'sharedId'=shared.data->>'id'
      and receipt.data->>'settlementId'=payment->>'id' and coalesce(receipt.data->>'status','posted')='posted') then
   raise exception 'Settlement movement is unavailable or already received' using errcode='40001';
  end if;
 end loop;
end;
$$;

create or replace function public.mp_obligation_tx_check(p_household uuid, tx public.items, prior jsonb)
returns void language plpgsql set search_path = '' as $$
declare
 shared public.items%rowtype;
 debt public.items%rowtype;
 payment jsonb;
 direction text;
 expected uuid;
begin
 if tx.deleted then
  if nullif(prior->>'debtId','') is not null or nullif(prior->>'sharedId','') is not null then
   raise exception 'Use a documented cancellation' using errcode='22023';
  end if;
  return;
 end if;
 if nullif(prior->>'debtId','') is not null and prior->>'debtId' is distinct from tx.data->>'debtId'
  or nullif(prior->>'sharedId','') is not null and prior->>'sharedId' is distinct from tx.data->>'sharedId' then
  raise exception 'Financial link cannot be replaced' using errcode='22023';
 end if;
 direction:=tx.data->>'type';
 if direction in ('debtIn','debtOut') or nullif(tx.data->>'debtId','') is not null then
  select * into debt from public.items item where item.household_id=p_household and item.id='finDebts:'||(tx.data->>'debtId') and not item.deleted;
  if not found or debt.private and debt.owner_id<>tx.owner_id or not coalesce(tx.data->>'status','posted') in ('posted','cancelled') then
   raise exception 'Obligation unavailable' using errcode='42501';
  end if;
  if prior is not null and nullif(prior->>'debtId','') is null and (
   prior->>'type' is distinct from (case when direction='debtIn' then 'income' else 'expense' end)
   or prior->>'amount' is distinct from tx.data->>'amount' or prior->>'accId' is distinct from tx.data->>'accId'
   or prior->>'date' is distinct from tx.data->>'date' or coalesce(prior->>'status','posted')<>'posted'
   or (select count(*) from unnest(array['sharedId','refundOf','payId','wishId']) key where nullif(prior->>key,'') is not null)>0
   or coalesce(prior->'shopIds','[]')<>'[]' or coalesce(prior->'reserveParts','[]')<>'[]') then
   raise exception 'Existing operation has another financial use' using errcode='22023';
  end if;
  if prior ? 'debtId' and prior->>'debtRole' is distinct from tx.data->>'debtRole' then
   raise exception 'Operation role cannot be changed' using errcode='22023';
  end if;
  perform public.mp_debt_check(p_household,debt,null);
 elsif direction in ('settlementIn','settlementOut') or nullif(tx.data->>'sharedId','') is not null then
  select * into shared from public.items item where item.household_id=p_household and item.id='finShared:'||(tx.data->>'sharedId') and not item.deleted;
  if not found or not public.mp_shared_visible(p_household,shared.id) then
   raise exception 'Shared expense unavailable' using errcode='42501';
  end if;
  if tx.data->>'sharedRole'='original' then
   if direction<>'expense' or not tx.private or tx.owner_id<>shared.owner_id or tx.data->>'amount' is distinct from shared.data->>'amount'
    or tx.data->>'cur' is distinct from shared.data->>'cur' or tx.data->>'date' is distinct from shared.data->>'date'
    or coalesce(tx.data->>'status','posted')<>'posted'
    or exists(select 1 from public.items item where item.household_id=p_household and item.kind='finTx' and not item.deleted
      and item.id<>tx.id and item.data->>'sharedId'=shared.data->>'id' and item.data->>'sharedRole'='original') then
    raise exception 'Original expense unavailable' using errcode='22023';
   end if;
   return;
  end if;
  select value into payment from jsonb_array_elements(shared.data->'settlements') where value->>'id'=tx.data->>'settlementId';
  expected:=case when shared.private then shared.owner_id when direction='settlementIn' then shared.owner_id
   else public.mp_obligation_member(p_household,payment->>'person') end;
  if not found or not tx.private or direction not in ('settlementIn','settlementOut') or tx.owner_id is distinct from expected
   or payment->>'amount' is distinct from tx.data->>'amount' or shared.data->>'cur' is distinct from tx.data->>'cur'
   or nullif(tx.data->>'accTo','') is not null or nullif(tx.data->>'debtId','') is not null
   or not exists(select 1 from public.items a where a.household_id=p_household and a.kind='finAccounts'
      and a.id='finAccounts:'||(tx.data->>'accId') and not a.deleted and a.private and a.owner_id=tx.owner_id)
   or direction='settlementOut' and (payment->>'date' is distinct from tx.data->>'date'
     or coalesce(tx.data->>'status','posted')<>(case when payment->>'cancelled'='true' then 'cancelled' else 'posted' end))
   or direction='settlementIn' and payment->>'cancelled'='true' and coalesce(tx.data->>'status','posted')='posted'
   or exists(select 1 from public.items item where item.household_id=p_household and item.kind='finTx' and not item.deleted
    and item.id<>tx.id and item.data->>'sharedId'=shared.data->>'id' and item.data->>'type'=direction
    and item.data->>'settlementId'=payment->>'id' and coalesce(item.data->>'status','posted')='posted') then
   raise exception 'Invalid or duplicate settlement movement' using errcode='22023';
  end if;
 end if;
end;
$$;

-- Wrap the existing locked, idempotent financial write and validate its complete candidate state.
do $$
begin
 if to_regprocedure('public.mp_sync_items_v33(uuid,jsonb)') is null then
  alter function public.mp_sync_items(uuid,jsonb) rename to mp_sync_items_v33;
 end if;
end;
$$;
revoke all on function public.mp_sync_items_v33(uuid,jsonb) from public, anon, authenticated;
create or replace function public.mp_sync_items(p_household uuid,p_changes jsonb)
returns table(id text,revision integer,deleted boolean,private boolean)
language plpgsql security definer set search_path = '' as $$
declare
 actor uuid:=auth.uid();
 old_rows jsonb;
 prior jsonb;
 requested jsonb;
 candidate public.items%rowtype;
begin
 if actor is null or not public.is_member(p_household) then raise exception 'Household access denied' using errcode='42501'; end if;
 perform 1 from public.households h where h.id=p_household for update;
 perform 1 from public.members m where m.household_id=p_household and m.user_id=actor for share;
 if not found then raise exception 'Household access denied' using errcode='42501'; end if;
 select jsonb_object_agg(item.id,jsonb_build_object('data',item.data,'revision',item.revision)) into old_rows
 from public.items item join jsonb_array_elements(p_changes) entry on entry->>'id'=item.id
 where item.household_id=p_household;
 return query select result.* from public.mp_sync_items_v33(p_household,p_changes) result;
 for requested in select value from jsonb_array_elements(p_changes) loop
  select * into candidate from public.items item where item.household_id=p_household and item.id=requested->>'id';
  if candidate.revision=(old_rows->candidate.id->>'revision')::integer then continue; end if;
  prior:=old_rows->candidate.id->'data';
  if candidate.kind='finDebts' then
   perform public.mp_debt_check(p_household,candidate,prior);
  elsif candidate.kind='finShared' then
   perform public.mp_shared_check(p_household,candidate,prior,actor);
  elsif candidate.kind='finTx' then
   perform public.mp_obligation_tx_check(p_household,candidate,prior);
  elsif candidate.kind='finAccounts' and prior is not null and exists(
   select 1 from public.items debt where debt.household_id=p_household and debt.kind='finDebts' and not debt.deleted
     and debt.data->>'accId'=coalesce(candidate.data->>'id',prior->>'id')
     and (candidate.deleted or candidate.data->>'cur' is distinct from prior->>'cur'
       or candidate.data->>'shared' is distinct from prior->>'shared'
       or (candidate.data->>'type'='credit') is distinct from (prior->>'type'='credit'))
  ) then
   raise exception 'The obligation account must retain its currency, visibility and credit status' using errcode='22023';
  end if;
 end loop;
end;
$$;

revoke all on function public.mp_obligation_member(uuid,text),
 public.mp_debt_check(uuid,public.items,jsonb), public.mp_shared_check(uuid,public.items,jsonb,uuid),
 public.mp_obligation_tx_check(uuid,public.items,jsonb),
 public.mp_sync_items(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.mp_sync_items(uuid,jsonb) to authenticated;
commit;

-- supabase-stage35-recurring.sql
-- Apply after supabase-stage34-obligations.sql on an isolated test project.
-- Existing templates and transactions are unchanged.
begin;

create or replace function public.mp_must_be_private(p_household uuid, p_kind text, d jsonb)
returns boolean language sql stable set search_path = '' as $$
  select coalesce(d->>'private' = 'true', false) or case p_kind
    when 'archiveItems' then true
    when 'trashItems' then true
    when 'log' then public.mp_private_ref(p_household, 'tasks', d->>'tid')
    when 'finAccounts' then d->>'shared' is distinct from 'true'
    when 'finDebts' then d->>'scope' is distinct from 'family'
      or public.mp_private_ref(p_household,'finAccounts',d->>'accId')
      or public.mp_private_ref(p_household,'finAccounts',d->>'reserveAccountId')
      or public.mp_private_ref(p_household,'notes',d->>'noteId')
      or public.mp_private_ref(p_household,'shop',d->>'shopId')
      or public.mp_private_ref(p_household,'wish',d->>'wishId')
    when 'finShared' then d->>'scope' is distinct from 'family'
    when 'finTx' then coalesce(d->>'type' in ('settlementOut','settlementIn'),false)
      or public.mp_private_ref(p_household,'finDebts',d->>'debtId')
      or public.mp_private_ref(p_household, 'finTx', d->>'refundOf')
      or coalesce(d->>'scope' = 'personal', false)
      or public.mp_private_ref(p_household, 'finAccounts', d->>'accId')
      or public.mp_private_ref(p_household, 'finAccounts', d->>'accTo')
      or public.mp_private_ref(p_household, 'finGoals', d->>'goalId')
      or public.mp_private_ref(p_household, 'finPay', d->>'payId')
      or public.mp_private_ref(p_household, 'wish', d->>'wishId')
    when 'finPay' then coalesce(d->>'scope'='personal',false)
      or public.mp_private_ref(p_household,'finAccounts',d->>'accId')
      or public.mp_private_ref(p_household,'finAccounts',d->>'toId')
      or public.mp_private_ref(p_household,'finAccounts',d->>'reserveAccountId')
      or public.mp_private_ref(p_household,'finBudgets',d->>'budgetId')
    when 'finGoals' then coalesce(d->>'family' = 'false', false)
      or public.mp_private_ref(p_household, 'finAccounts', d->>'accId')
      or public.mp_private_ref(p_household, 'wish', d->>'wishId')
    when 'finReserves' then d->>'scope' is distinct from 'family'
      or public.mp_private_ref(p_household, 'finAccounts', d->>'accId')
      or exists (select 1 from jsonb_each(coalesce(d->'buckets','{}')) bucket
        where public.mp_private_ref(p_household,'finGoals',bucket.value->>'goalId')
           or public.mp_private_ref(p_household,'wish',bucket.value->>'wishId'))
    when 'finBudgets' then coalesce(d->>'scope' in ('personal','all'), false)
      or public.mp_private_ref(p_household, 'finGoals', d->>'goalId')
      or exists (select 1 from jsonb_array_elements_text(coalesce(d->'accounts','[]')) account_id
        where public.mp_private_ref(p_household,'finAccounts',account_id))
    when 'tasks' then public.mp_private_ref(p_household, 'finPay', d->>'payId')
    when 'events' then public.mp_private_ref(p_household, 'wishLists', d->>'listId')
    when 'wish' then public.mp_private_ref(p_household, 'wishLists', d->>'listId')
    else false
  end;
$$;

create or replace function public.mp_recurring_occurrence(series jsonb, occurrence date, respect_freeze boolean default true)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare
 rule jsonb;
 fixed jsonb;
 exception_row jsonb;
 anchor date;
 months integer;
 last_day date;
 selected_day integer;
 cadence integer;
 holds boolean;
begin
 fixed:=case when respect_freeze then series->'fixed'->occurrence::text end;
 exception_row:=series->'exceptions'->occurrence::text;
 if fixed is null then
  if occurrence<(series->>'start')::date or occurrence>nullif(series->>'end','')::date then return null; end if;
  select value into rule from jsonb_array_elements(series->'rules') where (value->>'since')::date<=occurrence
   order by value->>'since' desc limit 1;
  if not found then return null; end if;
  anchor:=(rule->>'start')::date;
  cadence:=(rule->>'every')::integer;
  if occurrence<anchor then return null; end if;
  case rule->>'unit'
   when 'once' then if occurrence<>anchor then return null; end if;
   when 'day' then if (occurrence-anchor)%cadence<>0 then return null; end if;
   when 'week' then if (occurrence-anchor)%(cadence*7)<>0 then return null; end if;
   when 'weekdays' then
    if not (rule->'weekdays') @> jsonb_build_array(extract(dow from occurrence)::integer)
      or ((occurrence-anchor+(extract(isodow from anchor)::integer-1))/7)%cadence<>0 then return null; end if;
   when 'month' then
    months:=(extract(year from occurrence)::integer-extract(year from anchor)::integer)*12
      +extract(month from occurrence)::integer-extract(month from anchor)::integer;
    last_day:=(date_trunc('month',occurrence::timestamp)+interval '1 month - 1 day')::date;
    selected_day:=least((rule->>'day')::integer,extract(day from last_day)::integer);
    if months%cadence<>0 or extract(day from occurrence)::integer<>selected_day then return null; end if;
   else return null;
  end case;
 end if;
 select exists(select 1 from jsonb_array_elements(coalesce(series->'holds','[]')) hold
  where occurrence>=(hold->>'from')::date and (hold->>'to' is null or occurrence<(hold->>'to')::date)) into holds;
 return jsonb_build_object('amount',coalesce(fixed->'amount',exception_row->'amount',rule->'amount'),
  'date',coalesce(fixed->>'date',exception_row->>'date',occurrence::text),
  'blocked',holds or coalesce(exception_row->>'skipped','false')='true'
     or (series->>'status' in ('cancelled','archive','paused') and occurrence>=coalesce(nullif(series->>'stopped','')::date,(series->>'start')::date))
     or (series->>'kind'='sub' and fixed is null and coalesce(exception_row->>'date',occurrence::text)<coalesce(nullif(series->>'trialEnd',''),'0001-01-01')));
end;
$$;

create or replace function public.mp_recurring_receipts(house uuid, series public.items, occurrence text, exclude text default null)
returns table(receipt text, amount numeric, complete boolean)
language sql stable set search_path = '' as $$
 select tx.id,(tx.data->>'amount')::numeric,coalesce(tx.data->>'seriesComplete','false')='true'
 from public.items tx where tx.household_id=house and tx.kind='finTx' and not tx.deleted
  and tx.id is distinct from exclude and tx.data->>'seriesId'=series.data->>'id' and tx.data->>'seriesKey'=occurrence
  and coalesce(tx.data->>'status','posted')='posted'
 union all
 select event->>'id',(event->'legs'->0->>'delta')::numeric,coalesce(event->>'seriesComplete','false')='true'
 from public.items book cross join lateral jsonb_array_elements(book.data->'events') event
 where book.household_id=house and book.kind='finReserves' and not book.deleted and event->>'id' is distinct from exclude
   and event->>'seriesId'=series.data->>'id' and event->>'seriesKey'=occurrence and not event ? 'reverses'
   and not exists(select 1 from jsonb_array_elements(book.data->'events') reverse_event where reverse_event->>'reverses'=event->>'id')
$$;

create or replace function public.mp_recurring_check_series(house uuid, series public.items, prior jsonb)
returns void language plpgsql set search_path = '' as $$
declare
 d jsonb:=series.data;
 rule jsonb;
 pair record;
 projected jsonb;
 book public.items%rowtype;
 linked public.items%rowtype;
begin
 if series.deleted or coalesce(d->>'kind','') not in ('sub','utilities','internet','insurance','rent','transfer','income','saving','pay') or
   coalesce(d->>'scope','') not in ('personal','family') or coalesce(d->>'status','') not in ('active','paused','cancelled','archive')
   or coalesce(d->>'cur','') not in ('UAH','USD','EUR','GBP','PLN','JPY','KWD')
   or coalesce(d->>'start','') !~ '^\d{4}-\d{2}-\d{2}$'
   or nullif(d->>'end','')::date<(d->>'start')::date
   or jsonb_typeof(d->'rules') is distinct from 'array' or jsonb_array_length(d->'rules') not between 1 and 200
   or jsonb_typeof(coalesce(d->'exceptions','{}')) is distinct from 'object'
   or jsonb_typeof(coalesce(d->'fixed','{}')) is distinct from 'object' then
  raise exception 'Invalid recurring series' using errcode='22023';
 end if;
 if prior->>'v'='35' and exists(select 1 from unnest(array['v','cur','start','kind']) field where prior->field is distinct from d->field) then
  raise exception 'Recurring series basis is immutable' using errcode='22023';
 end if;
 if (select count(distinct value->>'since') from jsonb_array_elements(d->'rules'))<>jsonb_array_length(d->'rules') then
  raise exception 'Repeated recurring rule date' using errcode='22023';
 end if;
 for rule in select value from jsonb_array_elements(d->'rules') loop
  if coalesce(rule->>'amount','') !~ '^[1-9][0-9]{0,14}$' or coalesce(rule->>'unit','') not in ('once','day','week','weekdays','month')
   or coalesce(rule->>'every','') !~ '^[1-9][0-9]{0,2}$' or (rule->>'every')::integer>120
   or coalesce(rule->>'since','') !~ '^\d{4}-\d{2}-\d{2}$' or coalesce(rule->>'start','') !~ '^\d{4}-\d{2}-\d{2}$'
   or (rule->>'start')::date<(d->>'start')::date or (rule->>'start')::date>(rule->>'since')::date
   or rule->>'unit'='month' and (coalesce(rule->>'day','') !~ '^\d{1,2}$' or (rule->>'day')::integer not between 1 and 31)
   or rule->>'unit'='weekdays' and (jsonb_typeof(rule->'weekdays') is distinct from 'array' or jsonb_array_length(rule->'weekdays')=0
      or exists(select 1 from jsonb_array_elements_text(rule->'weekdays') day where day !~ '^[0-6]$')) then
    raise exception 'Invalid recurrence rule' using errcode='22023';
  end if;
 end loop;
 if prior ? 'fixed' and exists(select 1 from jsonb_each(prior->'fixed') old
   where old.value is distinct from d->'fixed'->old.key) then
   raise exception 'Confirmed occurrence snapshots must be retained' using errcode='22023';
 end if;
 for pair in select key,value from jsonb_each(coalesce(d->'fixed','{}')) loop
  if prior->'fixed' ? pair.key then continue; end if;
  projected:=public.mp_recurring_occurrence(d,pair.key::date,false);
  if projected is null or projected->>'blocked'='true'
   or pair.value->>'amount' is distinct from projected->>'amount' or pair.value->>'date' is distinct from projected->>'date'
   or not (exists(select 1 from public.mp_recurring_receipts(house,series,pair.key))
    or exists(select 1 from public.items tx where tx.household_id=house and tx.kind='finTx' and not tx.deleted
      and tx.data->>'seriesId'=d->>'id' and tx.data->>'seriesKey'=pair.key
      and tx.data->>'status'='cancelled')
    or exists(select 1 from public.items rb cross join lateral jsonb_array_elements(rb.data->'events') event
      where rb.household_id=house and rb.kind='finReserves' and not rb.deleted
      and event->>'seriesId'=d->>'id' and event->>'seriesKey'=pair.key)) then
   raise exception 'Invalid confirmed occurrence snapshot' using errcode='22023';
  end if;
 end loop;
 if nullif(d->>'accId','') is not null then
  select * into linked from public.items item where item.household_id=house and item.id='finAccounts:'||(d->>'accId') and not item.deleted;
  if not found or linked.data->>'cur' is distinct from d->>'cur' or linked.private and linked.owner_id<>series.owner_id then
   raise exception 'Recurring account unavailable' using errcode='42501';
  end if;
 end if;
 if d->>'kind'='transfer' and (nullif(d->>'toId','') is null or d->>'toId'=d->>'accId' or not exists(
  select 1 from public.items a where a.household_id=house and a.id='finAccounts:'||(d->>'toId') and not a.deleted
   and (not a.private or a.owner_id=series.owner_id))) then
  raise exception 'Recurring transfer destination unavailable' using errcode='42501';
 end if;
 if d->>'kind'='saving' or nullif(d->>'reserveId','') is not null then
  select * into book from public.items item where item.household_id=house and item.kind='finReserves' and not item.deleted
   and item.id='finReserves:'||(d->>'reserveAccountId');
  if not found or (book.private and book.owner_id<>series.owner_id) or d->>'cur' is distinct from book.data->>'cur'
   or nullif(d->>'reserveId','') is null or not (book.data->'buckets' ? (d->>'reserveId'))
   or (d->>'kind'='saving' and series.private<>book.private) then
   raise exception 'Recurring reserve unavailable' using errcode='42501';
  end if;
 end if;
end;
$$;

create or replace function public.mp_recurring_check_total(house uuid, series public.items, key text)
returns void language plpgsql set search_path = '' as $$
declare
 frozen jsonb:=series.data->'fixed'->key;
 total numeric;
 partial numeric;
 completed integer;
begin
 if frozen is null then raise exception 'Missing occurrence snapshot' using errcode='22023'; end if;
 select coalesce(sum(amount),0),coalesce(sum(amount) filter(where not complete),0),count(*) filter(where complete)
 into total,partial,completed from public.mp_recurring_receipts(house,series,key);
 if completed>1 or completed=0 and total>(frozen->>'amount')::numeric
   or completed=1 and partial>=(frozen->>'amount')::numeric then
  raise exception 'The recurring occurrence is already paid' using errcode='40001';
 end if;
end;
$$;

create or replace function public.mp_recurring_check_tx(house uuid, tx public.items, prior jsonb)
returns void language plpgsql set search_path = '' as $$
declare
 series public.items%rowtype;
 key text:=tx.data->>'seriesKey';
 kind text;
 projected jsonb;
 old_series text:=nullif(prior->>'seriesId','');
 adopted boolean:=coalesce(tx.data->>'seriesAdopted','false')='true';
 immutable_fields text[]:=array['seriesId','seriesKey','seriesTarget','seriesComplete','seriesAdopted','payId','payDate'];
begin
 if tx.deleted and old_series is not null then raise exception 'Use recurring payment cancellation' using errcode='22023'; end if;
 if old_series is not null and nullif(tx.data->>'seriesId','') is null then
  if coalesce(prior->>'seriesAdopted','false')<>'true' or (tx.data-immutable_fields) is distinct from (prior-immutable_fields)
     or tx.data ?| immutable_fields then
   raise exception 'Only the link to an adopted operation can be removed' using errcode='22023';
  end if;
  return;
 end if;
 select * into series from public.items item where item.household_id=house and item.kind='finPay' and not item.deleted
  and item.id='finPay:'||coalesce(nullif(tx.data->>'seriesId',''),tx.data->>'payId') and item.data->>'v'='35';
 if not found and nullif(tx.data->>'seriesId','') is null then return; end if;
 if not found or tx.private<>series.private or tx.private and tx.owner_id<>series.owner_id then
  raise exception 'Recurring series unavailable' using errcode='42501';
 end if;
 kind:=case series.data->>'kind' when 'income' then 'income' when 'transfer' then 'transfer' when 'saving' then null else 'expense' end;
 if kind is null or tx.data->>'type' is distinct from kind or
   key is distinct from tx.data->>'payDate' or tx.data->>'seriesId' is distinct from tx.data->>'payId'
   or coalesce(key,'') !~ '^\d{4}-\d{2}-\d{2}$' or tx.data->>'cur' is distinct from series.data->>'cur'
   or nullif(tx.data->>'debtId','') is not null or nullif(tx.data->>'sharedId','') is not null
   or (kind='transfer' and tx.data->>'accTo' is distinct from series.data->>'toId')
   or coalesce(tx.data->>'status','posted') not in ('posted','cancelled') then
  raise exception 'Invalid recurring posting' using errcode='22023';
 end if;
 if old_series is not null then
  if (prior-ARRAY['status','reserveParts']) is distinct from (tx.data-ARRAY['status','reserveParts'])
    or coalesce(prior->>'status','posted')<>'posted' or tx.data->>'status' is distinct from 'cancelled'
    or coalesce(tx.data->'reserveParts','[]')<>'[]' then
   raise exception 'Recurring posting must be cancelled before correction' using errcode='22023';
  end if;
  return;
 end if;
 if (tx.data->>'date')::date>timezone('Europe/Kyiv',now())::date+1 then
  raise exception 'A projected receipt cannot be posted' using errcode='22023';
 end if;
 if adopted then
  if prior is null or (prior-immutable_fields) is distinct from (tx.data-immutable_fields)
   or exists(select 1 from unnest(immutable_fields) key where nullif(prior->>key,'') is not null) or nullif(prior->>'refundOf','') is not null
   or nullif(prior->>'debtId','') is not null or nullif(prior->>'sharedId','') is not null then
   raise exception 'Existing operation cannot be relinked' using errcode='22023';
  end if;
 elsif prior is not null then raise exception 'Operation already exists' using errcode='22023';
 end if;
 projected:=public.mp_recurring_occurrence(series.data,key::date);
 if projected is null or projected->>'blocked'='true' or tx.data->>'seriesTarget' is distinct from projected->>'amount' then
  raise exception 'Recurring occurrence unavailable' using errcode='22023';
 end if;
 perform public.mp_recurring_check_total(house,series,key);
end;
$$;

create or replace function public.mp_recurring_check_book(house uuid, book public.items,prior jsonb)
returns void language plpgsql set search_path = '' as $$
declare
 event jsonb;
 original jsonb;
 series public.items%rowtype;
 projected jsonb;
 key text;
 delta bigint;
 reverses text;
 index integer:=0;
begin
 if book.deleted then return; end if;
 for event in select value from jsonb_array_elements(book.data->'events') loop
  index:=index+1;
  if index<=jsonb_array_length(coalesce(prior->'events','[]')) then continue; end if;
  reverses:=nullif(event->>'reverses','');
  if reverses is not null then
   select value into original from jsonb_array_elements(book.data->'events') with ordinality orig(value,ord)
    where value->>'id'=reverses and ord<index;
   if original ? 'seriesId' then
    if event ? 'seriesId' or event->>'id' is distinct from ('undo-'||reverses)
     or jsonb_array_length(event->'legs')<>1
     or event->'legs'->0->>'id' is distinct from original->'legs'->0->>'id'
     or (event->'legs'->0->>'delta')::numeric<>-(original->'legs'->0->>'delta')::numeric
     or (select count(*) from jsonb_array_elements(book.data->'events') undo where undo->>'reverses'=reverses)>1 then
     raise exception 'Invalid savings reversal' using errcode='22023';
    end if;
   elsif exists(select 1 from jsonb_array_elements(book.data->'events') e where e->>'id'=reverses and e ? 'seriesId') then
    raise exception 'A savings reversal cannot precede its receipt' using errcode='22023';
   end if;
   continue;
  end if;
  if not event ? 'seriesId' then continue; end if;
  select * into series from public.items item where item.household_id=house and item.kind='finPay' and not item.deleted
   and item.id='finPay:'||(event->>'seriesId') and item.data->>'v'='35' and item.data->>'kind'='saving';
  if not found or series.private<>book.private or series.private and series.owner_id<>book.owner_id
    or 'finReserves:'||(series.data->>'reserveAccountId') is distinct from book.id
    or book.data->>'cur' is distinct from series.data->>'cur' then
   raise exception 'Recurring savings source unavailable' using errcode='42501';
  end if;
  key:=event->>'seriesKey';
  delta:=(event->'legs'->0->>'delta')::bigint;
  projected:=public.mp_recurring_occurrence(series.data,key::date);
  if jsonb_array_length(event->'legs')<>1 or delta<=0
   or event->'legs'->0->>'id' is distinct from series.data->>'reserveId'
   or projected is null or projected->>'blocked'='true' or event->>'seriesTarget' is distinct from projected->>'amount' then
   raise exception 'Invalid recurring savings posting' using errcode='22023';
  end if;
  perform public.mp_recurring_check_total(house,series,key);
 end loop;
end;
$$;

do $$
begin
 if to_regprocedure('public.mp_sync_items_v34(uuid,jsonb)') is null then
  alter function public.mp_sync_items(uuid,jsonb) rename to mp_sync_items_v34;
 end if;
end;
$$;
revoke all on function public.mp_sync_items_v34(uuid,jsonb) from public, anon, authenticated;
create or replace function public.mp_sync_items(p_household uuid,p_changes jsonb)
returns table(id text,revision integer,deleted boolean,private boolean)
language plpgsql security definer set search_path = '' as $$
declare
 actor uuid:=auth.uid();
 old_rows jsonb;
 prior jsonb;
 requested jsonb;
 candidate public.items%rowtype;
begin
 if actor is null or not public.is_member(p_household) then raise exception 'Household access denied' using errcode='42501'; end if;
 perform 1 from public.households h where h.id=p_household for update;
 perform 1 from public.members m where m.household_id=p_household and m.user_id=actor for share;
 if not found then raise exception 'Household access denied' using errcode='42501'; end if;
 select jsonb_object_agg(item.id,jsonb_build_object('data',item.data,'revision',item.revision)) into old_rows
 from public.items item join jsonb_array_elements(p_changes) entry on entry->>'id'=item.id
 where item.household_id=p_household;
 return query select result.* from public.mp_sync_items_v34(p_household,p_changes) result;
 for requested in select value from jsonb_array_elements(p_changes) loop
  select * into candidate from public.items item where item.household_id=p_household and item.id=requested->>'id';
  if candidate.revision=(old_rows->candidate.id->>'revision')::integer then continue; end if;
  prior:=old_rows->candidate.id->'data';
  if candidate.kind='finPay' and (candidate.data->>'v'='35' or prior->>'v'='35') then
   perform public.mp_recurring_check_series(p_household,candidate,prior);
  elsif candidate.kind='finTx' then
   perform public.mp_recurring_check_tx(p_household,candidate,prior);
  elsif candidate.kind='finReserves' then
   perform public.mp_recurring_check_book(p_household,candidate,prior);
  end if;
 end loop;
end;
$$;
revoke all on function public.mp_recurring_occurrence(jsonb,date,boolean),
 public.mp_recurring_receipts(uuid,public.items,text,text), public.mp_recurring_check_series(uuid,public.items,jsonb),
 public.mp_recurring_check_total(uuid,public.items,text), public.mp_recurring_check_tx(uuid,public.items,jsonb),
 public.mp_recurring_check_book(uuid,public.items,jsonb), public.mp_sync_items(uuid,jsonb)
 from public, anon, authenticated;
grant execute on function public.mp_sync_items(uuid,jsonb) to authenticated;
commit;

-- supabase-stage37-exchange.sql
-- Apply after supabase-stage35-recurring.sql on an isolated test project.
-- Local links and import journals stay on the device. Existing item data is preserved.
begin;

create or replace function public.mp_must_be_private(p_household uuid, p_kind text, d jsonb)
returns boolean language sql stable set search_path = '' as $$
  select coalesce(d->>'private' = 'true', false) or case p_kind
    when 'archiveItems' then true
    when 'trashItems' then true
    when 'log' then public.mp_private_ref(p_household, 'tasks', d->>'tid')
    when 'finAccounts' then d->>'shared' is distinct from 'true'
    when 'finDebts' then d->>'scope' is distinct from 'family'
      or public.mp_private_ref(p_household,'finAccounts',d->>'accId')
      or public.mp_private_ref(p_household,'finAccounts',d->>'reserveAccountId')
      or public.mp_private_ref(p_household,'notes',d->>'noteId')
      or public.mp_private_ref(p_household,'shop',d->>'shopId')
      or public.mp_private_ref(p_household,'wish',d->>'wishId')
    when 'finShared' then d->>'scope' is distinct from 'family'
    when 'finTx' then coalesce(d->>'type' in ('settlementOut','settlementIn'),false)
      or public.mp_private_ref(p_household,'finDebts',d->>'debtId')
      or public.mp_private_ref(p_household, 'finTx', d->>'refundOf')
      or coalesce(d->>'scope' = 'personal', false)
      or public.mp_private_ref(p_household, 'finAccounts', d->>'accId')
      or public.mp_private_ref(p_household, 'finAccounts', d->>'accTo')
      or public.mp_private_ref(p_household, 'finGoals', d->>'goalId')
      or public.mp_private_ref(p_household, 'finPay', d->>'payId')
      or public.mp_private_ref(p_household, 'wish', d->>'wishId')
      or exists (select 1 from public.items w where w.household_id=p_household
       and w.id='wish:'||(d->>'wishId') and w.data->>'secret'='true')
      or exists (select 1 from jsonb_array_elements_text(coalesce(d->'shopIds','[]')) source
       where public.mp_private_ref(p_household,'shop',source))
    when 'finPay' then coalesce(d->>'scope'='personal',false)
      or public.mp_private_ref(p_household,'finAccounts',d->>'accId')
      or public.mp_private_ref(p_household,'finAccounts',d->>'toId')
      or public.mp_private_ref(p_household,'finAccounts',d->>'reserveAccountId')
      or public.mp_private_ref(p_household,'finBudgets',d->>'budgetId')
    when 'finGoals' then coalesce(d->>'family' = 'false', false)
      or public.mp_private_ref(p_household, 'finAccounts', d->>'accId')
      or public.mp_private_ref(p_household, 'wish', d->>'wishId')
    when 'finReserves' then d->>'scope' is distinct from 'family'
      or public.mp_private_ref(p_household, 'finAccounts', d->>'accId')
      or exists (select 1 from jsonb_each(coalesce(d->'buckets','{}')) bucket
        where public.mp_private_ref(p_household,'finGoals',bucket.value->>'goalId')
           or public.mp_private_ref(p_household,'wish',bucket.value->>'wishId'))
    when 'finBudgets' then coalesce(d->>'scope' in ('personal','all'), false)
      or public.mp_private_ref(p_household, 'finGoals', d->>'goalId')
      or exists (select 1 from jsonb_array_elements_text(coalesce(d->'accounts','[]')) account_id
        where public.mp_private_ref(p_household,'finAccounts',account_id))
    when 'tasks' then public.mp_private_ref(p_household, 'finPay', d->>'payId')
    when 'events' then public.mp_private_ref(p_household, 'wishLists', d->>'listId')
    when 'wish' then coalesce(d->>'secret'='true',false) or public.mp_private_ref(p_household, 'wishLists', d->>'listId')
    else false
  end;
$$;

-- The same predicate protects REST reads and the financial snapshot, including older secret wishes.
create or replace function public.mp_exchange_visible(p_household uuid,p_id text)
returns boolean language sql stable security definer set search_path = '' as $$
 select public.is_member(p_household) and exists(
  select 1 from public.items item where item.household_id=p_household and item.id=p_id
   and (item.owner_id=auth.uid() or not item.private and
    case when item.kind in ('wish','finTx','finGoals','finDebts','finReserves')
      then not public.mp_must_be_private(p_household,item.kind,item.data) else true end)
   and (item.kind<>'finShared' or public.mp_shared_visible(p_household,item.id)));
$$;
revoke all on function public.mp_exchange_visible(uuid,text) from public, anon;
grant execute on function public.mp_exchange_visible(uuid,text) to authenticated;
drop policy if exists items_select on public.items;
create policy items_select on public.items for select to authenticated
 using (public.mp_exchange_visible(household_id,id));

create or replace function public.mp_finance_snapshot(p_household uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
 select jsonb_build_object(
  'rows', (select coalesce(jsonb_agg(to_jsonb(item) order by item.id),'[]'::jsonb)
   from public.items item where item.household_id=p_household and public.mp_exchange_visible(p_household,item.id)),
  'movements', (select coalesce(jsonb_agg(to_jsonb(net) order by net.account_id,net.date),'[]'::jsonb) from (
    select leg.account_id,tx.data->>'date' as date,sum(leg.delta)::text as delta
    from public.items tx cross join lateral public.mp_finance_legs(tx.data) leg
    join public.items shared on shared.household_id=tx.household_id and shared.id='finAccounts:'||leg.account_id
      and shared.kind='finAccounts' and not shared.deleted and not shared.private and shared.data->>'shared'='true'
    where tx.household_id=p_household and tx.kind='finTx' and not tx.deleted and not public.mp_exchange_visible(p_household,tx.id)
    group by leg.account_id,tx.data->>'date' having sum(leg.delta)<>0
   ) net))
 where auth.uid() is not null and public.is_member(p_household);
$$;
revoke all on function public.mp_finance_snapshot(uuid) from public, anon;
grant execute on function public.mp_finance_snapshot(uuid) to authenticated;

create index if not exists items_fin_exchange_links on public.items using gin(data jsonb_path_ops) where kind='finTx' and not deleted;

create or replace function public.mp_exchange_check_tx(house uuid,tx public.items,prior jsonb,actor uuid)
returns void language plpgsql set search_path = '' as $$
declare
 entry jsonb;
 source text;
 bucket text:=tx.data->>'importBatchId';
begin
 if prior ? 'importBatchId' and (tx.deleted or prior->>'importBatchId' is distinct from bucket
   or prior->'importEntries' is distinct from tx.data->'importEntries'
   or coalesce(prior->>'status','posted')<>coalesce(tx.data->>'status','posted') and actor<>tx.owner_id) then
  raise exception 'Imported history belongs to its owner' using errcode='42501';
 end if;
 if tx.deleted then return; end if;
 if bucket is not null and not coalesce(prior ? 'importBatchId',false) then
  if prior is not null or bucket !~ '^[A-Za-z0-9_-]{1,100}$'
    or tx.data->>'id' !~ '^bank-[a-f0-9]{40}(-fee)?$'
    or jsonb_typeof(tx.data->'importEntries') is distinct from 'array'
    or jsonb_array_length(tx.data->'importEntries')>2
    or tx.data->>'type'='transfer' and jsonb_array_length(tx.data->'importEntries')<>2
    or tx.data->>'type'<>'transfer' and jsonb_array_length(tx.data->'importEntries')<>1 and tx.data->>'id' !~ '-fee$'
    or tx.data->>'id' ~ '-fee$' and (tx.data->>'type' is distinct from 'fee' or jsonb_array_length(tx.data->'importEntries')<>0) then
   raise exception 'Invalid import identity' using errcode='22023';
  end if;
  for entry in select value from jsonb_array_elements(tx.data->'importEntries') loop
   if coalesce(entry->>'key','') !~ '^[a-f0-9]{64}$' or coalesce(entry->>'signature','') !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid import identity' using errcode='22023';
   end if;
   if exists(select 1 from public.items other where other.household_id=house and other.kind='finTx' and not other.deleted and other.id<>tx.id
      and other.data @> jsonb_build_object('importEntries',jsonb_build_array(jsonb_build_object('key',entry->>'key')))) then
    raise exception 'Bank operation is already registered' using errcode='40001';
   end if;
  end loop;
 end if;
 if coalesce(tx.data->>'status','posted')='posted' and (
    coalesce(prior->>'status','')<>'posted' or coalesce(prior->'shopIds','[]') is distinct from coalesce(tx.data->'shopIds','[]')) then
  for source in select value from jsonb_array_elements_text(coalesce(tx.data->'shopIds','[]')) loop
   if not exists(select 1 from public.items item where item.household_id=house and item.kind='shop' and not item.deleted
     and item.id='shop:'||source and (not item.private or item.owner_id=actor)) then
    raise exception 'Shopping item unavailable' using errcode='42501';
   end if;
   if exists(select 1 from public.items other where other.household_id=house and other.kind='finTx' and not other.deleted and other.id<>tx.id
    and other.data @> jsonb_build_object('shopIds',jsonb_build_array(source)) and coalesce(other.data->>'status','posted')='posted') then
    raise exception 'Shopping receipt is already registered' using errcode='40001';
   end if;
  end loop;
 end if;
 source:=nullif(tx.data->>'wishId','');
 if source is not null and tx.data->>'type'='expense' and coalesce(tx.data->>'status','posted')<>'cancelled'
   and (source is distinct from prior->>'wishId' or tx.data->>'status' is distinct from prior->>'status') then
  if not public.mp_exchange_visible(house,'wish:'||source) then raise exception 'Wish unavailable' using errcode='42501'; end if;
  if exists(select 1 from public.items other where other.household_id=house and other.kind='finTx' and not other.deleted and other.id<>tx.id
   and other.data @> jsonb_build_object('wishId',source,'type','expense') and coalesce(other.data->>'status','posted')<>'cancelled') then
   raise exception 'Wish purchase is already registered' using errcode='40001';
  end if;
 end if;
end;
$$;
do $$
begin
 if to_regprocedure('public.mp_sync_items_v35(uuid,jsonb)') is null then
  alter function public.mp_sync_items(uuid,jsonb) rename to mp_sync_items_v35;
 end if;
end;
$$;
revoke all on function public.mp_sync_items_v35(uuid,jsonb) from public, anon, authenticated;
create or replace function public.mp_sync_items(p_household uuid,p_changes jsonb)
returns table(id text,revision integer,deleted boolean,private boolean)
language plpgsql security definer set search_path = '' as $$
declare
 actor uuid:=auth.uid();
 old_rows jsonb;
 candidate public.items%rowtype;
 request jsonb;
begin
 if actor is null or not public.is_member(p_household) then raise exception 'Household access denied' using errcode='42501'; end if;
 perform 1 from public.households h where h.id=p_household for update;
 perform 1 from public.members m where m.household_id=p_household and m.user_id=actor for share;
 if not found then raise exception 'Household access denied' using errcode='42501'; end if;
 select jsonb_object_agg(item.id,jsonb_build_object('data',item.data,'revision',item.revision)) into old_rows
 from public.items item join jsonb_array_elements(p_changes) requested on requested->>'id'=item.id
 where item.household_id=p_household;
 return query select result.* from public.mp_sync_items_v35(p_household,p_changes) result;
 for request in select value from jsonb_array_elements(p_changes) loop
  select * into candidate from public.items item where item.household_id=p_household and item.id=request->>'id';
  if candidate.revision=(old_rows->candidate.id->>'revision')::integer then continue; end if;
  if candidate.kind='finTx' then perform public.mp_exchange_check_tx(p_household,candidate,old_rows->candidate.id->'data',actor); end if;
 end loop;
end;
$$;
revoke all on function public.mp_exchange_check_tx(uuid,public.items,jsonb,uuid),
 public.mp_sync_items(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.mp_sync_items(uuid,jsonb) to authenticated;
commit;

-- supabase-stage38-hardening.sql
begin;

create or replace function public.is_member(h uuid) returns boolean
language sql security definer stable set search_path = '' as $$
  select exists (select 1 from public.members where household_id = h and user_id = auth.uid())
$$;

create or replace function public.is_owner(h uuid) returns boolean
language sql security definer stable set search_path = '' as $$
  select exists (select 1 from public.members where household_id = h and user_id = auth.uid() and role = 'owner')
$$;

create or replace function public.claim_family_task(p_household uuid,p_item text,p_person text) returns void
language plpgsql security definer set search_path = '' as $$
begin
 if not public.is_member(p_household) then raise exception 'not a member'; end if;
 if not exists(select 1 from public.items where household_id=p_household and kind='people' and not deleted and data->>'id'=p_person and data->>'uid'=auth.uid()::text) then raise exception 'invalid assignee'; end if;
 update public.items set data=jsonb_set(data,'{who}',to_jsonb(p_person)),client_id=null
 where household_id=p_household and id=p_item and kind='tasks' and not private and not deleted and data->>'cat'='home' and coalesce(data->>'done','false')='false' and coalesce(data->>'who','')='';
 if not found then raise exception 'task unavailable'; end if;
end $$;
revoke all on function public.is_member(uuid), public.is_owner(uuid), public.claim_family_task(uuid,text,text) from public, anon;
grant execute on function public.is_member(uuid), public.is_owner(uuid), public.claim_family_task(uuid,text,text) to authenticated;

commit;
