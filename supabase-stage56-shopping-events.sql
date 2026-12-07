-- Review only. Apply the updated completion migration, then this migration.
begin;
do $$
begin
 if to_regprocedure('public.mp_sync_items_v56_completion(uuid,jsonb)') is null then
  if to_regprocedure('public.mp_sync_items_v56_completion_impl(uuid,jsonb)') is null then
   raise exception 'Install stage 5.6 completion first';
  end if;
  alter function public.mp_sync_items(uuid,jsonb) rename to mp_sync_items_v56_completion;
 end if;
end $$;
revoke all on function public.mp_sync_items_v56_completion(uuid,jsonb) from public,anon,authenticated;
create or replace function public.mp_sync_items(p_household uuid,p_changes jsonb)
returns table(id text,revision integer,deleted boolean,private boolean)
language plpgsql security definer set search_path='' as $$
declare prior jsonb;
begin
 if auth.uid() is null then raise exception 'Household access denied' using errcode='42501'; end if;
 perform from public.households h where h.id=p_household for update;
 perform from public.members m where m.household_id=p_household and m.user_id=auth.uid() for share;
 if not found then raise exception 'Household access denied' using errcode='42501'; end if;
 select jsonb_object_agg(r.id,r.data) into prior from public.items r
 where r.household_id=p_household and r.kind='shop' and not r.deleted and (r.data ? 'shoppingReceipts' or r.data ? 'shoppingLegacyReturns' or r.data ? 'shoppingRefund')
 and exists(select from jsonb_array_elements(p_changes) c where c->>'id'=r.id);
 return query select * from public.mp_sync_items_v56_completion(p_household,p_changes);
 if exists(select from jsonb_each(coalesce(prior,'{}')) prev
   left join public.items r on r.household_id=p_household and r.id=prev.key and not r.deleted
   where r.id is null
    or not coalesce(r.data->'shoppingReceipts','[]') @> coalesce(prev.value->'shoppingReceipts','[]')
    or not coalesce(r.data->'shoppingLegacyReturns','[]') @> coalesce(prev.value->'shoppingLegacyReturns','[]')
    or not coalesce(r.data->'shoppingRefund'->'history','[]') @> coalesce(prev.value->'shoppingRefund'->'history','[]')
    or not coalesce(r.data->'shoppingRefund'->'payments','[]') @> coalesce(prev.value->'shoppingRefund'->'payments','[]'))
 then raise exception 'Purchase receipts are immutable' using errcode='23514'; end if;
 if exists(
  select from public.items r
  left join public.items stock on stock.household_id=r.household_id and stock.id='homeItems:'||(r.data->>'inventoryId') and not stock.deleted
  where r.household_id=p_household and r.kind='shop' and not r.deleted
   and (r.data ? 'shoppingReceipts' or r.data->'shoppingPurchase'->>'deferred'='true')
   and (stock.id is null or stock.private<>r.private or r.private and stock.owner_id<>r.owner_id
    or r.data->'shoppingPurchase'->>'deferred' is distinct from 'true'
    or coalesce(r.data->'shoppingPurchase'->>'lot','')<>''
    or exists(
     select from jsonb_array_elements(coalesce(r.data->'shoppingReceipts','[]')) e
     where coalesce(e->>'quantity','') !~ '^[1-9][0-9]{0,20}$' or not exists(
      select from jsonb_array_elements(coalesce(stock.data->'inventory'->'moves','[]')) m
      where m->>'id'=e->>'id' and m->>'lot'=e->>'lot' and m->>'qty'=e->>'quantity'
        and m->>'kind'='receive' and m->'meta'->>'shop'=r.data->>'id'
     ))
    or exists(
     select from jsonb_array_elements(coalesce(stock.data->'inventory'->'moves','[]')) m
     where m->>'kind'='receive' and m->'meta'->>'shop'=r.data->>'id'
      and not coalesce(r.data->'shoppingReceipts','[]') @> jsonb_build_array(jsonb_build_object('id',m->>'id'))
    )
    or (select count(*)<>count(distinct e->>'id') or coalesce(sum((e->>'quantity')::numeric),0)>(r.data->'shoppingPurchase'->>'quantity')::numeric
      from jsonb_array_elements(coalesce(r.data->'shoppingReceipts','[]')) e))
 ) then raise exception 'Deferred receipt exceeds or does not match acquisition' using errcode='23514'; end if;
 if exists(
  select from public.items t
  left join public.items r on r.household_id=t.household_id and r.id='shop:'||(t.data->>'shoppingPrivateReceipt') and not r.deleted
  where t.household_id=p_household and t.kind='finTx' and not t.deleted and t.data ? 'shoppingPrivateReceipt'
   and (r.id is null or not r.private or not t.private or r.owner_id<>t.owner_id or not r.data ? 'shoppingReceipt'
    or not exists(select from public.items a where a.household_id=t.household_id and a.id='finAccounts:'||(t.data->>'accId')
     and a.kind='finAccounts' and not a.deleted and a.private and a.owner_id=t.owner_id)
    or t.data->>'type' is distinct from 'expense' or t.data->>'amount' is distinct from r.data->'shoppingReceipt'->>'total'
    or t.data->>'cur' is distinct from r.data->'shoppingReceipt'->>'currency'
    or exists(select from public.items x where x.household_id=t.household_id and x.kind='finTx' and x.id<>t.id and not x.deleted
     and coalesce(x.data->>'status','posted')='posted' and x.data->>'shoppingPrivateReceipt'=t.data->>'shoppingPrivateReceipt'
     and coalesce(t.data->>'status','posted')='posted'))
 ) then raise exception 'Invalid private receipt finance link' using errcode='23514'; end if;
 if exists(
  select from public.items r
  left join public.items anchor on anchor.household_id=r.household_id and anchor.id='shop:'||(r.data->>'shoppingReceiptId') and not anchor.deleted
  left join lateral (select e from jsonb_array_elements(coalesce(anchor.data->'shoppingReceipt'->'lines','[]')) e
    where e->>'id'=r.data->>'id' limit 1) line on true
  where r.household_id=p_household and r.kind='shop' and not r.deleted and r.data ? 'shoppingRefund'
   and (line.e is null or r.data->'shoppingRefund'->>'currency' is distinct from anchor.data->'shoppingReceipt'->>'currency'
    or coalesce(r.data->'shoppingRefund'->>'expected','') !~ '^[1-9][0-9]{0,15}$'
    or (r.data->'shoppingRefund'->>'expected')::numeric>(line.e->>'net')::numeric
    or exists(
     select from jsonb_array_elements_text(coalesce(r.data->'shoppingRefund'->'payments','[]')) e
     left join public.items payment on payment.household_id=r.household_id and payment.id='finTx:'||e.value and not payment.deleted
     left join public.items source on source.household_id=r.household_id and source.id='finTx:'||(payment.data->>'refundOf') and not source.deleted
     where payment.id is null or source.id is null or payment.private<>r.private or source.private<>r.private
      or r.private and (payment.owner_id<>r.owner_id or source.owner_id<>r.owner_id)
      or payment.data->>'type' is distinct from 'refund' or payment.data->>'cur' is distinct from anchor.data->'shoppingReceipt'->>'currency'
      or r.private and source.data->>'shoppingPrivateReceipt' is distinct from anchor.data->>'id'
      or not r.private and not coalesce(source.data->'shopIds','[]') ? (r.data->>'id')
      or exists(select from public.items other where other.household_id=r.household_id and other.kind='shop' and other.id<>r.id and not other.deleted
       and coalesce(other.data->'shoppingRefund'->'payments','[]') ? e.value)
    )
    or (select count(*)<>count(distinct e.value) or coalesce(sum((payment.data->>'amount')::numeric),0)>(r.data->'shoppingRefund'->>'expected')::numeric
     from jsonb_array_elements_text(coalesce(r.data->'shoppingRefund'->'payments','[]')) e
     join public.items payment on payment.household_id=r.household_id and payment.id='finTx:'||e.value and not payment.deleted))
 ) then raise exception 'Invalid shopping refund link' using errcode='23514'; end if;

end $$;
revoke all on function public.mp_sync_items(uuid,jsonb) from public,anon;
grant execute on function public.mp_sync_items(uuid,jsonb) to authenticated;
commit;
