-- Apply after reapplying shopping-history-graph. The review returns only labels
-- from purchase rows that the current list owner can independently read.
begin;
do $$
begin
 if to_regprocedure('public.mp_shopping_history_graph_impl(uuid,text,integer,jsonb,text,uuid,text,text)') is null then
  raise exception 'Install updated shopping history graph first';
 end if;
end $$;

create or replace function public.mp_shopping_history_review_token(p_household uuid)
returns text language sql stable security definer set search_path='' as $$
 select encode(sha256(convert_to(jsonb_build_array(
  (select jsonb_agg(jsonb_build_array(r.id,r.revision,r.deleted,r.private,r.owner_id,r.data) order by r.id)
   from public.items r where r.household_id=p_household),
  (select jsonb_agg(to_jsonb(l) order by l.operation) from public.mp_shopping_links l where l.household_id=p_household),
  (select jsonb_agg(to_jsonb(s) order by s.item_id) from public.mp_shopping_access_scope s where s.household_id=p_household),
  (select jsonb_agg(to_jsonb(h) order by h.operation) from public.mp_shopping_history_runs h where h.household_id=p_household),
  (select jsonb_agg(to_jsonb(m) order by m.user_id) from public.members m where m.household_id=p_household)
 )::text,'UTF8')),'hex');
$$;
revoke all on function public.mp_shopping_history_review_token(uuid) from public,anon,authenticated;

create or replace function public.mp_shopping_history_review(p_household uuid,p_list text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare root public.items%rowtype; r public.items%rowtype; kind text; status text; reason text; proof integer;
 result jsonb:='[]'; base text; run uuid:=gen_random_uuid();
begin
 perform from public.households h where h.id=p_household for update;
 base:=public.mp_shopping_access_preview(p_household,p_list)->>'review';
 select * into root from public.items i where i.household_id=p_household and i.id=p_list;
 for r in select i.* from public.items i where i.household_id=p_household and i.kind='shop'
   and not i.deleted and i.data->>'shoppingListId'=root.data->>'id'
   and public.mp_exchange_visible(p_household,i.id) order by i.id
 loop
  for kind in
   select 'payment' where nullif(r.data->>'txId','') is not null
   union all select 'menu' where r.data ?| array['mealDemand','shoppingSources']
   union all select 'stock' where not r.data ? 'mealDemand' and r.data ?| array['inventoryId','shoppingPurchase','shoppingReceipts']
   union all select 'legacy' where r.data ?| array['shoppingReturns','shoppingLegacyReturns','shoppingExchange','shoppingRefund']
   union select l.mode from public.mp_shopping_links l where l.household_id=p_household and l.shop_id=r.id
  loop
   proof:=0;
   if exists(select from public.mp_shopping_links l where l.household_id=p_household and l.shop_id=r.id and l.mode=kind)
    then
    status:='migrated'; reason:='journal';
    select count(*) into proof from public.mp_shopping_links l
     where l.household_id=p_household and l.shop_id=r.id and l.mode=kind;
   elsif kind='legacy' or kind='stock' and r.data ?| array['shoppingPurchase','shoppingReceipts'] then
    status:='manual'; reason:='immutable';
   else
    begin
     proof:=public.mp_shopping_history_graph_impl(p_household,p_list,root.revision,'{}',base,run,r.id,kind);
     status:=case when proof>0 then 'confirmed' else 'manual' end;
     reason:=case when proof>0 then 'verified' else 'missing' end;
    exception
     when insufficient_privilege then status:='unavailable'; reason:='access';
     when check_violation or data_exception then
      reason:=case SQLERRM
       when 'Historical stock link lacks stable receipt events' then 'missing'
       when 'Historical receipt event does not prove the stock movement' then 'movement'
       when 'Historical menu needs exact single-source reconciliation' then 'multiple'
       when 'Historical menu source is missing, changed or already linked' then 'menu'
       when 'Historical payment requires reconciliation' then 'payment'
       else 'evidence' end;
      status:=case when reason in ('missing','multiple') then 'manual' else 'incompatible' end;
    end;
   end if;
   result:=result||jsonb_build_array(jsonb_build_object('source',r.id,'label',r.data->>'name',
    'kind',kind,'status',status,'reason',reason,'proof',proof));
  end loop;
 end loop;
 if nullif(root.data->'shoppingList'->>'budgetId','') is not null then
  result:=result||jsonb_build_array(jsonb_build_object('source',p_list,'label',root.data->>'name',
   'kind','budget','status','manual','reason','immutable','proof',0));
 end if;
 return jsonb_build_object('review',public.mp_shopping_history_review_token(p_household),'links',result);
end $$;
revoke all on function public.mp_shopping_history_review(uuid,text) from public,anon;
grant execute on function public.mp_shopping_history_review(uuid,text) to authenticated;

create or replace function public.mp_shopping_confirm_history(p_household uuid,p_list text,p_revision integer,
 p_roles jsonb,p_review text,p_operation uuid,p_token text)
returns integer language plpgsql security definer set search_path='' as $$
begin
 perform from public.households h where h.id=p_household for update;
 perform public.mp_shopping_access_preview(p_household,p_list);
 if not exists(select from public.mp_shopping_history_runs r where r.household_id=p_household
  and r.operation=p_operation and r.list_id=p_list and r.actor=auth.uid())
  and public.mp_shopping_history_review_token(p_household) is distinct from p_token then
  raise exception 'Historical sources changed; review again' using errcode='40001';
 end if;
 return public.mp_shopping_history_graph(p_household,p_list,p_revision,p_roles,p_review,p_operation);
end $$;
revoke all on function public.mp_shopping_confirm_history(uuid,text,integer,jsonb,text,uuid,text) from public,anon;
grant execute on function public.mp_shopping_confirm_history(uuid,text,integer,jsonb,text,uuid,text) to authenticated;
commit;
