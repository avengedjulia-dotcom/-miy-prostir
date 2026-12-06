begin;
do $$
begin
 if to_regprocedure('public.mp_sync_items_v46(uuid,jsonb)') is null then
  alter function public.mp_sync_items(uuid,jsonb) rename to mp_sync_items_v46;
 end if;
end $$;
revoke all on function public.mp_sync_items_v46(uuid,jsonb) from public, anon, authenticated;

create or replace function public.mp_sync_items(p_household uuid,p_changes jsonb)
returns table(id text,revision integer,deleted boolean,private boolean)
language plpgsql security definer set search_path='' as $$
declare invalid boolean; previous jsonb; actor uuid := auth.uid();
begin
 if actor is null then raise exception 'Household access denied' using errcode='42501'; end if;
 perform 1 from public.households h where h.id=p_household for update;
 perform 1 from public.members m where m.household_id=p_household and m.user_id=actor for share;
 if not found then raise exception 'Household access denied' using errcode='42501'; end if;
 select coalesce(jsonb_object_agg(i.id,i.data->'chore'),'{}') into previous
 from public.items i where i.household_id=p_household and i.kind='tasks' and not i.deleted
  and i.data->'chore' ? 'med' and (not i.private or i.owner_id=actor)
  and exists (select 1 from jsonb_array_elements(p_changes) c where c->>'id'=i.id);
 return query select r.* from public.mp_sync_items_v46(p_household,p_changes) r;

 with pets as (
  select i.* from public.items i where i.household_id=p_household and i.kind='homeItems' and not i.deleted and i.data ? 'pet'
 ), care as (
  select i.* from public.items i where i.household_id=p_household and i.kind='tasks' and not i.deleted and i.data->'chore' ? 'petId'
 ), prescriptions as (
  select c.*,c.data->'chore'->'med' med,c.data->'chore'->'segments'->0 rule
  from care c where c.data->'chore' ? 'med'
 ), marks as (
  select r.id,r.data->'chore'->>'petId' pet,r.med->>'rx' rx,r.med,r.rule,m.idx,m.entry
  from prescriptions r cross join lateral jsonb_each(coalesce(r.data->'choreMarks','{}')) m(idx,entry)
 ), refs as (
  select p.owner_id,p.private,l.kind,l.target from pets p cross join lateral (
   select 'finTx',x from jsonb_array_elements_text(coalesce(p.data->'txIds','[]')) x
   union all select 'finReserves',p.data->'pet'->>'fundBook'
   union all select 'shop',x from jsonb_array_elements_text(coalesce(p.data->'shopIds','[]')) x
   union all select 'people',x from jsonb_array_elements_text(coalesce(p.data->'pet'->'people','[]')) x
   union all select 'finTx',x->>'txId' from jsonb_array_elements(coalesce(p.data->'pet'->'visits','[]')) x
   union all select 'finTx',x->>'txId' from jsonb_array_elements(coalesce(p.data->'pet'->'health','[]')) x
   union all select 'finTx',x->>'txId' from jsonb_array_elements(coalesce(p.data->'pet'->'prevention','[]')) x
  ) l(kind,target) where nullif(l.target,'') is not null
 )
 select exists(
  select 1 from pets p where jsonb_typeof(p.data->'pet') is distinct from 'object'
   or p.data ? 'homeType' or coalesce((p.data->>'private')::boolean,false) is distinct from p.private
  union all
  select 1 from care c left join pets p on p.id='homeItems:'||(c.data->'chore'->>'petId')
   where p.id is null or p.private is distinct from c.private or p.private and p.owner_id<>c.owner_id
  union all
  select 1 from public.items e left join pets p on p.id='homeItems:'||(e.data->>'petEventId')
   where e.household_id=p_household and e.kind='events' and not e.deleted and e.data ? 'petEventId'
    and (p.id is null or p.private is distinct from e.private or p.private and p.owner_id<>e.owner_id)
  union all
  select 1 from refs r left join public.items i on i.household_id=p_household and i.id=r.kind||':'||r.target
   where i.id is null or i.private and (not r.private or i.owner_id<>r.owner_id)
  union all
  select 1 from prescriptions r where r.rule->>'mode' not in ('daily','selected','custom','once')
   or nullif(r.med->>'rx','') is null or nullif(r.med->>'unit','') is null
   or jsonb_typeof(r.med->'slots') is distinct from 'array'
   or coalesce(jsonb_array_length(r.med->'slots'),0) not between 1 and 12
   or exists(select 1 from jsonb_array_elements(r.med->'slots') slot where slot->>'time' !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    or slot->>'dose' !~ '^[0-9]{1,9}([.,][0-9]{1,6}|/[1-9][0-9]{0,8})?$')
   or exists(select 1 from jsonb_array_elements(r.med->'slots') slot group by slot->>'time' having count(*)>1)
   or previous ? r.id and (
    (previous->r.id->'med') - array['superseded','closedAt','stateHistory'] is distinct from r.med-array['superseded','closedAt','stateHistory']
    or (previous->r.id->'segments'->0)-'until' is distinct from r.rule-'until'
    or previous->r.id->>'petId' is distinct from r.data->'chore'->>'petId'
   )
  union all
  select 1 from prescriptions a join prescriptions b on a.id<b.id and a.med->>'rx'=b.med->>'rx'
   and a.data->'chore'->>'petId'=b.data->'chore'->>'petId'
   where a.med->>'draft'='false' and b.med->>'draft'='false'
    and coalesce(nullif(a.rule->>'until',''),'9999-12-31')>=a.rule->>'start'
    and coalesce(nullif(b.rule->>'until',''),'9999-12-31')>=b.rule->>'start'
    and a.rule->>'start'<=coalesce(nullif(b.rule->>'until',''),'9999-12-31')
    and b.rule->>'start'<=coalesce(nullif(a.rule->>'until',''),'9999-12-31')
  union all
  select 1 from marks m where m.entry->>'rxVersion' is distinct from substring(m.id from 7)
   or m.entry->>'doseUnit' is distinct from m.med->>'unit'
   or coalesce(m.med->>'draft','false')='true'
   or m.entry->>'scheduled'<m.rule->>'start'
   or not exists(select 1 from jsonb_array_elements(m.med->'slots') slot where slot->>'time'=m.entry->>'time' and slot->>'dose'=m.entry->>'dose')
  union all
  select 1 from prescriptions r cross join lateral jsonb_each(coalesce(r.data->'chore'->'medCorrections','{}')) c(idx,entry)
   where r.data->'choreMarks'->c.idx->>'status' is distinct from 'done'
    or nullif(c.entry->>'reason','') is null
    or previous ? r.id and previous->r.id->'medCorrections'->c.idx is distinct from c.entry
     and c.entry->>'actor' is distinct from actor::text
  union all
  select 1 from prescriptions r cross join lateral jsonb_each(coalesce(previous->r.id->'medCorrections','{}')) c(idx,entry)
   where r.data->'chore'->'medCorrections'->c.idx is distinct from c.entry
  union all
  select 1 from marks m where m.entry->>'status'='done'
   group by m.pet,m.rx,m.entry->>'scheduled',m.entry->>'time' having count(*)>1
 ) into invalid;
 if invalid then raise exception 'Review pet visibility, prescription or medication confirmation' using errcode='23514'; end if;
end $$;
revoke all on function public.mp_sync_items(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.mp_sync_items(uuid,jsonb) to authenticated;
commit;
