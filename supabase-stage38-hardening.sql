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
