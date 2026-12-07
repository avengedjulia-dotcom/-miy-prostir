-- Review only. Apply after 5.2 in a separate test database.
begin;
do $$
begin
 if to_regprocedure('public.mp_sync_items_v52(uuid,jsonb)') is null then
  alter function public.mp_sync_items(uuid,jsonb) rename to mp_sync_items_v52;
 end if;
end $$;
revoke all on function public.mp_sync_items_v52(uuid,jsonb) from public,anon,authenticated;
create or replace function public.mp_sync_items(p_household uuid,p_changes jsonb)
returns table(id text,revision integer,deleted boolean,private boolean)
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); prior jsonb;
begin
 if actor is null then raise exception 'Household access denied' using errcode='42501'; end if;
 perform 1 from public.households h where h.id=p_household for update;
 perform 1 from public.members m where m.household_id=p_household and m.user_id=actor for share;
 if not found then raise exception 'Household access denied' using errcode='42501'; end if;
 select coalesce(jsonb_object_agg(i.id,i.data),'{}') into prior from public.items i
 where i.household_id=p_household and not i.deleted and (i.data ? 'cook' or i.data ? 'book')
  and exists(select 1 from jsonb_array_elements(p_changes) c where c->>'id'=i.id);
 return query select r.* from public.mp_sync_items_v52(p_household,p_changes) r;
 if exists(
  select 1 from jsonb_each(prior) old
  left join public.items i on i.household_id=p_household and i.id=old.key and not i.deleted
  where old.value->'cook' ? 'completedAt' and i.data is distinct from old.value
     or old.value ? 'book' and i.data is not null and not i.data ? 'book'
 ) then raise exception 'Recipe history is immutable' using errcode='23514'; end if;
 if exists(
  select 1 from public.items i where i.household_id=p_household and not i.deleted
   and i.data ? 'book' and (i.kind<>'recipes' or jsonb_typeof(i.data->'book'->'ingredients') is distinct from 'array'
    or jsonb_typeof(i.data->'book'->'steps') is distinct from 'array'
    or coalesce(i.data->'book'->>'version','') !~ '^[1-9][0-9]{0,8}$')
 ) then raise exception 'Invalid recipe book' using errcode='23514'; end if;
 if exists(
  select 1 from jsonb_each(prior) old join public.items i on i.household_id=p_household and i.id=old.key and not i.deleted
  where old.value ? 'book' and i.data->'book' is distinct from old.value->'book'
   and ((i.data->'book'->>'version')::integer is distinct from (old.value->'book'->>'version')::integer+1
    or i.data->'book'->'versions'->-1->>'version' is distinct from old.value->'book'->>'version')
 ) then raise exception 'Recipe version must advance with a snapshot of its previous version' using errcode='23514'; end if;
 if exists(
  select 1 from public.items i
  cross join lateral (
   select i.data->>'recipeId' target where i.kind='menu'
   union all select line->>'recipeId' from jsonb_array_elements(coalesce(i.data->'items','[]')) line where i.kind='templates'
  ) link
  join public.items recipe on recipe.household_id=p_household and recipe.id='recipes:'||link.target and not recipe.deleted
  where i.household_id=p_household and i.kind in ('menu','templates') and not i.deleted
   and recipe.private and (not i.private or recipe.owner_id<>i.owner_id)
   and exists(select 1 from jsonb_array_elements(p_changes) c where c->>'id'=i.id)
 ) then raise exception 'Invalid private menu recipe link' using errcode='23514'; end if;
 if exists(
  select 1 from public.items i cross join lateral jsonb_array_elements(coalesce(i.data->'book'->'ingredients','[]')) line
  left join public.items stock on stock.household_id=p_household and not stock.deleted and stock.id='homeItems:'||(line->>'productId')
  where i.household_id=p_household and i.kind='recipes' and not i.deleted and nullif(line->>'productId','') is not null
   and (stock.data->'inventory'->>'group' is distinct from 'food' or stock.private and (not i.private or stock.owner_id<>i.owner_id))
 ) then raise exception 'Invalid recipe ingredient link' using errcode='23514'; end if;
 if exists(
  select 1 from public.items i left join public.items recipe on recipe.household_id=p_household and not recipe.deleted
   and recipe.id='recipes:'||(i.data->'recipeFeedback'->>'recipeId')
  where i.household_id=p_household and not i.deleted and i.data ? 'recipeFeedback'
   and exists(select 1 from jsonb_array_elements(p_changes) c where c->>'id'=i.id)
   and (i.kind<>'homeItems' or i.owner_id<>actor or recipe.id is null
    or recipe.private and (not i.private or recipe.owner_id<>actor)
    or coalesce(i.data->'recipeFeedback'->>'rating','') !~ '^[1-5]$'
    or i.id<>'homeItems:recipe-feedback:'||(recipe.data->>'id')||':'||actor::text)
 ) then raise exception 'Invalid recipe feedback' using errcode='23514'; end if;
 if exists(
  select 1 from public.items s
  where s.household_id=p_household and not s.deleted and s.data ? 'cook'
   and (s.kind<>'homeItems' or not s.private or s.data ?| array['inventory','homeType','plant','pet']
    or jsonb_typeof(s.data->'cook'->'snapshot') is distinct from 'object'
    or nullif(s.data->'cook'->>'recipeId','') is null
    or s.data->'cook' ? 'completedAt' and jsonb_typeof(s.data->'cook'->'activity') is distinct from 'array')
 ) then raise exception 'Invalid cooking session' using errcode='23514'; end if;
 if exists(
  with cooking as (
   select i.*,i.data->'cook' c from public.items i where i.household_id=p_household and not i.deleted and i.data ? 'cook'
  ), movements as (
   select i.*,movement m from public.items i
   cross join lateral jsonb_array_elements(coalesce(i.data->'inventory'->'moves','[]')) movement
   where i.household_id=p_household and not i.deleted and movement->>'source'='cooking'
  ), activity as (
   select s.id,s.owner_id,s.data->>'id' cook_id,v from cooking s
    cross join lateral jsonb_array_elements(coalesce(s.c->'activity','[]')) v where s.c ? 'completedAt'
  )
  select 1 from movements m left join activity a on a.cook_id=m.m->>'event' and a.v->>'id'=m.m->>'id'
   and 'homeItems:'||(a.v->>'productId')=m.id
  where a.id is null or m.data->'inventory'->>'group' is distinct from 'food'
   or m.private and m.owner_id<>a.owner_id or a.owner_id::text is distinct from m.m->>'actor'
   or a.v->>'lot' is distinct from m.m->>'lot' or a.v->>'qty' is distinct from m.m->>'qty'
   or (coalesce(a.v->>'output','false')='true') is distinct from (m.m->>'kind'='receive')
   or m.m->>'kind' not in ('receive','use','consume')
  union all
  select 1 from activity a left join movements m on a.cook_id=m.m->>'event' and a.v->>'id'=m.m->>'id'
   and 'homeItems:'||(a.v->>'productId')=m.id where m.id is null
  union all
  select 1 from activity a group by a.id,a.v->>'id' having count(*)>1
  union all
  select 1 from activity a where a.v->>'output'='true' group by a.id having count(*)>1
 ) then raise exception 'Cooking batch and stock movements must be committed together' using errcode='23514'; end if;
end $$;
revoke all on function public.mp_sync_items(uuid,jsonb) from public,anon;
grant execute on function public.mp_sync_items(uuid,jsonb) to authenticated;
commit;
