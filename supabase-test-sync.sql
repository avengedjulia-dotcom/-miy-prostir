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
