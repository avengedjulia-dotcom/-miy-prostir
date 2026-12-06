begin;

do $$
begin
 if to_regprocedure('public.mp_sync_items_v41(uuid,jsonb)') is null then
  alter function public.mp_sync_items(uuid,jsonb) rename to mp_sync_items_v41;
 end if;
end $$;
revoke all on function public.mp_sync_items_v41(uuid,jsonb) from public, anon, authenticated;

create or replace function public.mp_sync_items(p_household uuid,p_changes jsonb)
returns table(id text,revision integer,deleted boolean,private boolean)
language plpgsql security definer set search_path='' as $$
declare
 actor uuid := auth.uid();
 previous jsonb;
 invalid boolean;
begin
 if actor is null then raise exception 'Household access denied' using errcode='42501'; end if;
 perform 1 from public.households h where h.id=p_household for update;
 perform 1 from public.members m where m.household_id=p_household and m.user_id=actor for share;
 if not found then raise exception 'Household access denied' using errcode='42501'; end if;

 select coalesce(jsonb_object_agg(i.id,i.data->'choreMarks'),'{}') into previous
 from public.items i where i.household_id=p_household and i.kind='tasks' and i.data ? 'chore'
  and (not i.private or i.owner_id=actor)
  and exists(select 1 from jsonb_array_elements(p_changes) c where c->>'id'=i.id);

 return query select r.* from public.mp_sync_items_v41(p_household,p_changes) r;

 with changed as (
  select i.* from public.items i where i.household_id=p_household and i.kind='tasks' and not i.deleted
   and exists(select 1 from jsonb_array_elements(p_changes) c where c->>'id'=i.id)
 ), duties as (
  select c.* from public.items c where c.household_id=p_household and c.kind='tasks' and not c.deleted and c.data ? 'chore'
 ),
 rules as (
  select d.id,d.private,d.owner_id,s.rule from duties d
   cross join lateral jsonb_array_elements(d.data->'chore'->'segments') s(rule)
  union all
  select d.id,d.private,d.owner_id,m.mark->'override' from duties d
   cross join lateral jsonb_each(coalesce(d.data->'choreMarks','{}')) m(idx,mark)
   where m.mark ? 'override'
 ), refs as (
  select r.id,r.private,r.owner_id,x.kind,x.target from rules r cross join lateral (
   select 'homeItems',r.rule->>'spaceId'
   union all select 'homeItems',x from jsonb_array_elements_text(coalesce(r.rule->'roomIds','[]')) x
   union all select 'people',r.rule->>'person'
   union all select 'people',x from jsonb_array_elements_text(coalesce(r.rule->'people','[]')) x
   union all select 'people',x from jsonb_array_elements_text(coalesce(r.rule->'helpers','[]')) x
   union all select 'people',x from jsonb_array_elements_text(coalesce(r.rule->'weekPeople','[]')) x
  ) x(kind,target) where nullif(x.target,'') is not null
  union all
  select d.id,d.private,d.owner_id,'notes',x from duties d
   cross join lateral jsonb_array_elements_text(coalesce(d.data->'chore'->'notes','[]')) x
  union all
  select d.id,d.private,d.owner_id,'shop',x from duties d
   cross join lateral jsonb_array_elements_text(coalesce(d.data->'chore'->'shop','[]')) x
 ), marks as (
  select d.id,d.private,d.owner_id,m.idx,m.mark,previous->d.id->m.idx prior
  from duties d join changed c on c.id=d.id cross join lateral jsonb_each(coalesce(d.data->'choreMarks','{}')) m(idx,mark)
 )
 select exists (
  select 1 from duties d where d.data->>'cat' is distinct from 'home'
   or jsonb_typeof(d.data->'chore'->'segments') is distinct from 'array'
   or jsonb_array_length(d.data->'chore'->'segments')=0
   or coalesce((d.data->>'private')::boolean,false) is distinct from d.private
  union all
  select 1 from rules r where r.rule->>'mode' not in ('once','daily','selected','weekly','monthly','yearly','seasonal','custom','after')
   or not exists (select 1 where nullif(r.rule->>'spaceId','') is null
    union all select 1 from public.items h where h.household_id=p_household and h.id='homeItems:'||(r.rule->>'spaceId')
     and h.data->>'homeType'='space')
   or exists (
    select 1 from jsonb_array_elements_text(coalesce(r.rule->'roomIds','[]')) a(room)
    where not exists (select 1 from public.items h where h.household_id=p_household and h.id='homeItems:'||a.room
     and h.data->>'homeType'='room' and h.data->>'spaceId'=r.rule->>'spaceId')
   )
  union all
  select 1 from refs r left join public.items t on t.household_id=p_household and t.id=r.kind||':'||r.target
   where t.id is null or t.private and (not r.private or t.owner_id<>r.owner_id)
  union all
  select 1 from marks m where m.idx !~ '^(0|[1-9][0-9]{0,5})$'
   or coalesce(m.mark->>'status','') not in ('todo','moved','partial','done','skipped','cancelled')
   or m.mark->>'status'='done' and m.prior is distinct from m.mark
    and (m.mark->>'completedBy' is distinct from actor::text or nullif(m.mark->>'completedAt','') is null
     or nullif(m.mark->>'completedOn','') is null)
   or nullif(m.mark->>'who','') is not null and not exists (
    select 1 from public.items p where p.household_id=p_household and p.id='people:'||(m.mark->>'who')
     and (not p.private or m.private and m.owner_id=p.owner_id))
  union all
  select 1 from changed c cross join lateral jsonb_each(coalesce(nullif(previous->c.id,'null'::jsonb),'{}')) m(idx,mark)
   where m.mark->>'status' in ('done','skipped','cancelled')
    and c.data->'choreMarks'->m.idx is distinct from m.mark
 ) into invalid;
 if invalid then raise exception 'Review chore access, assignees and occurrence status' using errcode='23514'; end if;
end $$;

revoke all on function public.mp_sync_items(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.mp_sync_items(uuid,jsonb) to authenticated;
commit;
