-- Review only. Apply after 5.3 in an isolated test database.
begin;
do $$
begin
 if to_regprocedure('public.mp_sync_items_v53(uuid,jsonb)') is null then
  alter function public.mp_sync_items(uuid,jsonb) rename to mp_sync_items_v53;
 end if;
end $$;
revoke all on function public.mp_sync_items_v53(uuid,jsonb) from public,anon,authenticated;
create or replace function public.mp_sync_items(p_household uuid,p_changes jsonb)
returns table(id text,revision integer,deleted boolean,private boolean)
language plpgsql security definer set search_path='' as $$
begin
 return query select v.* from public.mp_sync_items_v53(p_household,p_changes) v;
 if exists(
  select 1 from public.items m
  where m.household_id=p_household and not m.deleted and m.data ? 'mealPlan'
   and (m.kind<>'menu' or jsonb_typeof(m.data->'mealPlan') is distinct from 'object'
    or coalesce(m.data->>'date','') !~ '^\d{4}-\d\d-\d\d$'
    or coalesce(m.data->>'meal','') not in ('breakfast','second','lunch','afternoon','dinner','snack','other')
    or coalesce(m.data->'mealPlan'->>'servings','') !~ '^([1-9][0-9]{0,1}|1[0-9]{2}|200)$'
    or coalesce(m.data->'mealPlan'->>'status','') not in ('planned','partial','cooking','cooked','moved','cancelled','skipped'))
 ) then raise exception 'Invalid meal plan' using errcode='23514'; end if;
 if exists(
  select 1 from public.items m
  cross join lateral (
   select m.data->>'recipeId' target,'recipes' kind
   union all select m.data->'mealPlan'->>'stockId','homeItems'
   union all select selection->>'productId','homeItems'
    from jsonb_each(coalesce(m.data->'mealPlan'->'choices','{}')) as chosen(key,selection)
   union all select m.data->'mealPlan'->>'cook','people'
   union all select m.data->'mealPlan'->>'buyer','people'
   union all select m.data->'mealPlan'->>'preparer','people'
   union all select m.data->'mealPlan'->>'checker','people'
   union all select participant,'people'
    from jsonb_array_elements_text(coalesce(m.data->'mealPlan'->'participants','[]')) as p(participant)
  ) ref
  left join public.items target on target.household_id=m.household_id and target.id=ref.kind||':'||ref.target and not target.deleted
  where m.household_id=p_household and not m.deleted and m.kind='menu' and m.data ? 'mealPlan' and nullif(ref.target,'') is not null
   and (target.id is null or target.private and (not m.private or target.owner_id<>m.owner_id)
    or ref.kind='homeItems' and target.data->'inventory'->>'group' is distinct from 'food')
 ) then raise exception 'Inaccessible meal plan reference' using errcode='23514'; end if;
 if exists(
  select 1 from public.items m join public.items r on r.household_id=m.household_id
   and r.id='recipes:'||(m.data->>'recipeId') and not r.deleted
  where m.household_id=p_household and m.kind='menu' and not m.deleted
   and coalesce(m.data->'mealPlan'->>'recipeVersion','0')<>'0'
   and exists(select 1 from jsonb_array_elements(p_changes) c where c->>'id'=m.id)
   and m.data->'mealPlan'->>'recipeVersion' is distinct from coalesce(r.data->'book'->>'version','1')
   and not exists(select 1 from jsonb_array_elements(coalesce(r.data->'book'->'versions','[]')) v
    where v->>'version'=m.data->'mealPlan'->>'recipeVersion')
 ) then raise exception 'Meal recipe version is unavailable' using errcode='23514'; end if;
 if exists(
  with journals as (
   select i.id stock_id,i.owner_id,i.private,coalesce(i.data->'inventory'->>'archived','false')='true' archived,j.value move
   from public.items i cross join lateral jsonb_array_elements(coalesce(i.data->'inventory'->'moves','[]')) j
   where i.household_id=p_household and not i.deleted and i.kind='homeItems'
  ), active as (
   select hold.*
   from journals hold
   where hold.move->>'kind'='reserve' and hold.move->>'source'='meal-plan'
    and (hold.move->>'qty')::numeric>coalesce((
     select sum((used.move->>'qty')::numeric) from journals used
     where used.stock_id=hold.stock_id and used.move->>'reserve'=hold.move->>'id' and used.move->>'kind' in ('consume','release')
    ),0)
  )
  select 1 from active hold
  left join public.items m on m.household_id=p_household and m.id='menu:'||(hold.move->>'event') and not m.deleted
  where m.id is null or not m.data ? 'mealPlan' or m.data->'mealPlan'->>'status' in ('cancelled','skipped','cooked')
   or coalesce(hold.move->>'need','')=''
   or hold.archived or hold.private<>m.private or hold.private and m.owner_id<>hold.owner_id
  union all
  select 1 from active h group by h.stock_id,h.move->>'event',h.move->>'lot' having count(*)>1
  union all
  select 1 from journals used join journals hold on hold.stock_id=used.stock_id and hold.move->>'id'=used.move->>'reserve'
  left join public.items c on c.household_id=p_household and c.id='homeItems:'||(used.move->>'event') and not c.deleted
  where hold.move->>'source'='meal-plan' and used.move->>'kind' in ('consume','release')
   and not coalesce((used.move->>'source'='meal-plan' and used.move->>'event'=hold.move->>'event') or
    (used.move->>'source'='cooking' and c.data->'cook'->>'menuId'=hold.move->>'event'),false)
  union all
  select 1 from journals used left join public.items m on m.household_id=p_household
   and m.id='menu:'||(used.move->>'event') and not m.deleted
  where used.move->>'source'='meal-plan' and used.move->>'kind' in ('use','consume')
   and (m.id is null or m.data->'mealPlan'->>'status' is distinct from 'cooked'
    or used.stock_id is distinct from 'homeItems:'||(m.data->'mealPlan'->>'stockId')
    or used.move->>'id' is distinct from 'menu-serving:'||(m.data->>'id')
    or (used.move->>'qty')::numeric is distinct from (m.data->'mealPlan'->>'servings')::numeric*1000000)
 ) then raise exception 'Invalid or duplicate active meal plan reservation' using errcode='23514'; end if;
 if exists(
  select 1 from public.items i cross join lateral jsonb_array_elements(coalesce(i.data->'items','[]')) e
  left join public.items stock on stock.household_id=i.household_id and stock.id='homeItems:'||(e->'plan'->>'stockId') and not stock.deleted
  where i.household_id=p_household and i.kind='templates' and not i.deleted and i.data ? 'mealTemplate'
   and nullif(e->'plan'->>'stockId','') is not null
   and (stock.data->'inventory'->>'group' is distinct from 'food' or stock.private and (not i.private or stock.owner_id<>i.owner_id))
 ) then raise exception 'Inaccessible template stock' using errcode='23514'; end if;
 if exists(
  select 1 from public.items i cross join lateral jsonb_array_elements_text(coalesce(i.data->'mealDemand'->'dishIds','[]')) d
  left join public.items m on m.household_id=i.household_id and m.id='menu:'||d and not m.deleted
  where i.household_id=p_household and i.kind='shop' and not i.deleted and i.data ? 'mealDemand'
   and (m.id is null or m.private and (not i.private or m.owner_id<>i.owner_id)
    or i.data->'mealDemand'->>'productId' is distinct from i.data->>'inventoryId')
 ) then raise exception 'Inaccessible shopping demand' using errcode='23514'; end if;
 if exists(
  select 1 from public.items task left join public.items m on m.household_id=task.household_id
   and m.id='menu:'||(task.data->>'mealPlanId') and not m.deleted
  where task.household_id=p_household and not task.deleted and task.kind='tasks' and task.data ? 'mealPlanId'
   and (m.id is null or m.private and (not task.private or m.owner_id<>task.owner_id))
 ) then raise exception 'Inaccessible meal preparation task' using errcode='23514'; end if;
 if exists(
  select 1 from public.items i left join public.items m on m.household_id=i.household_id
   and m.id='menu:'||(i.data->'cook'->>'menuId') and not m.deleted
  where i.household_id=p_household and not i.deleted and i.data->'cook' ? 'menuId'
   and (m.id is null or m.data->'mealPlan'->>'sessionId' is distinct from i.data->>'id'
    or m.data->>'recipeId' is distinct from i.data->'cook'->>'recipeId'
    or (i.data->'cook' ? 'completedAt' and m.data->'mealPlan'->>'status' is distinct from 'cooked')
    or (not i.data->'cook' ? 'completedAt' and m.data->'mealPlan'->>'status' is distinct from 'cooking')
    or m.private and m.owner_id<>i.owner_id)
 ) then raise exception 'Cooking session does not match the menu' using errcode='23514'; end if;
end $$;
revoke all on function public.mp_sync_items(uuid,jsonb) from public,anon;
grant execute on function public.mp_sync_items(uuid,jsonb) to authenticated;
commit;
