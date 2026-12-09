-- Review locally after shopping-exchange-lines.
begin;
do $$
begin
 if to_regprocedure('public.mp_exchange_batch_view(uuid,text)') is null then
  raise exception 'Install protected exchange lines first';
 end if;
end $$;

create or replace function public.mp_shopping_migrate_payment(p_household uuid,p_list text,p_receipt text,
 p_revision integer,p_roles jsonb,p_review text,p_operation uuid)
returns void language plpgsql security definer set search_path='' as $$
declare root public.items%rowtype; receipt public.items%rowtype; payment public.items%rowtype;
 prior public.mp_shopping_links%rowtype; scoped_revision integer; actor uuid:=auth.uid();
begin
 perform from public.households h where h.id=p_household for update;
 perform from public.members m where m.household_id=p_household and m.user_id=actor for share;
 if not found then raise exception 'Shopping list unavailable' using errcode='42501'; end if;
 perform public.mp_shopping_access_preview(p_household,p_list);
 select * into root from public.items r where r.household_id=p_household and r.id=p_list;
 select * into prior from public.mp_shopping_links l where l.household_id=p_household and l.operation=p_operation;
 if found then
  if prior.mode='payment' and prior.shop_id=p_receipt and prior.actor=actor
   and root.data->'shoppingList'->'access'=p_roles and exists(
    select from public.mp_shopping_access_scope s where s.household_id=p_household and s.item_id=p_receipt and s.list_id=p_list)
  then return; end if;
  raise exception 'Migration key already used or permissions changed' using errcode='40001';
 end if;
 if root.revision is distinct from p_revision
  or public.mp_shopping_access_preview(p_household,p_list)->>'review' is distinct from p_review then
  raise exception 'Historical list changed' using errcode='40001'; end if;
 select * into receipt from public.items r where r.household_id=p_household and r.id=p_receipt
  and r.kind='shop' and not r.deleted and r.owner_id=actor and not r.private
  and r.data->>'shoppingListId'=root.data->>'id' and r.data ? 'shoppingReceipt';
 select * into payment from public.items r where r.household_id=p_household and r.id='finTx:'||(receipt.data->>'txId')
  and r.kind='finTx' and not r.deleted and r.private and r.owner_id=actor;
 if p_operation is null or receipt.id is null or payment.id is null then
  raise exception 'Receipt lacks an exact personal payment reference' using errcode='23514'; end if;

 -- Only the proven direct reference is removed. Receipt data, account,
 -- financial history and stock movements remain byte-for-byte intact.
 perform public.mp_sync_items(p_household,jsonb_build_array(jsonb_build_object(
  'id',receipt.id,'kind','shop','data',receipt.data-'txId','expected',receipt.revision,'private',false,'deleted',false)));
 perform public.mp_shopping_access_apply(p_household,p_list,p_revision,p_roles,
  public.mp_shopping_access_preview(p_household,p_list)->>'review');
 select r.revision into scoped_revision from public.items r where r.household_id=p_household and r.id=p_receipt;
 perform public.mp_shopping_link_commit(p_household,p_receipt,'payment',payment.id,p_operation,
  scoped_revision,payment.revision,null,null);
end $$;
revoke all on function public.mp_shopping_migrate_payment(uuid,text,text,integer,jsonb,text,uuid) from public,anon;
grant execute on function public.mp_shopping_migrate_payment(uuid,text,text,integer,jsonb,text,uuid) to authenticated;
commit;
