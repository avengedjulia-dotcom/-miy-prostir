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
