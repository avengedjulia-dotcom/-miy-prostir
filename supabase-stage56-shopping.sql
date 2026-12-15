-- Review only. Apply after stage 5.5 in an isolated database.
begin;
do $$
begin
 if to_regprocedure('public.mp_sync_items_v56_access_prior(uuid,jsonb)') is not null then
  raise exception 'Shopping access is installed; do not overwrite its entry point';
 end if;
 if to_regprocedure('public.mp_sync_items_v55(uuid,jsonb)') is null then
  alter function public.mp_sync_items(uuid,jsonb) rename to mp_sync_items_v55;
 end if;
end $$;
revoke all on function public.mp_sync_items_v55(uuid,jsonb) from public,anon,authenticated;
create or replace function public.mp_sync_items(p_household uuid,p_changes jsonb)
returns table(id text,revision integer,deleted boolean,private boolean)
language plpgsql security definer set search_path='' as $$
declare old_rows jsonb;
begin
 if auth.uid() is null then raise exception 'Household access denied' using errcode='42501'; end if;
 perform 1 from public.households h where h.id=p_household for update;
 perform 1 from public.members m where m.household_id=p_household and m.user_id=auth.uid() for share;
 if not found then raise exception 'Household access denied' using errcode='42501'; end if;
 select jsonb_object_agg(r.id,r.data) into old_rows from public.items r
 where r.household_id=p_household and r.kind='shop' and not r.deleted
  and (r.data ? 'shoppingEvents' or r.data ? 'shoppingReceiptId')
  and exists(select from jsonb_array_elements(p_changes) c where c->>'id'=r.id);
 return query select * from public.mp_sync_items_v55(p_household,p_changes);
 if exists(
  select from jsonb_each(coalesce(old_rows,'{}')) old
  left join public.items r on r.household_id=p_household and r.id=old.key and not r.deleted
  where r.id is null or not coalesce(r.data->'shoppingEvents','[]') @> coalesce(old.value->'shoppingEvents','[]')
    or old.value ? 'shoppingReceiptId' and (r.data->'shoppingReceiptId' is distinct from old.value->'shoppingReceiptId'
      or r.data->'shoppingReceipt' is distinct from old.value->'shoppingReceipt')
 ) then raise exception 'Shopping history is immutable' using errcode='23514'; end if;
 if exists(
  select from public.items r where r.household_id=p_household and not r.deleted and r.kind='shop'
   and r.data ? 'shoppingReceiptId' and not exists(
    select from public.items a
    where a.household_id=r.household_id and a.id='shop:'||(r.data->>'shoppingReceiptId') and a.kind='shop' and not a.deleted
     and a.private=r.private and (not a.private or a.owner_id=r.owner_id) and a.data->>'shoppingReceiptId'=a.data->>'id'
     and a.data->'shoppingReceipt'->'lines' @> jsonb_build_array(jsonb_build_object('id',r.data->>'id'))
   )
 ) then raise exception 'Invalid shopping receipt scope' using errcode='23514'; end if;
 if exists(
  select from public.items r
  cross join lateral (select r.data->'shoppingReceipt' as receipt) q
  where r.household_id=p_household and r.kind='shop' and not r.deleted and r.data ? 'shoppingReceipt'
   and (r.data->>'shoppingReceiptId' is distinct from r.data->>'id' or
    coalesce(q.receipt->>'currency','') !~ '^[A-Z]{3}$' or
    coalesce(q.receipt->>'total','') !~ '^\d{1,16}$' or
    case when jsonb_typeof(q.receipt->'lines') is distinct from 'array' then true else
     jsonb_array_length(q.receipt->'lines') not between 1 and 100 or
     (select count(distinct l->>'id') from jsonb_array_elements(q.receipt->'lines') l)<>jsonb_array_length(q.receipt->'lines') or
     (select coalesce(sum((l->>'net')::numeric),0) from jsonb_array_elements(q.receipt->'lines') l)<>(q.receipt->>'total')::numeric or exists(
       select from jsonb_array_elements(q.receipt->'lines') l
       where coalesce(l->>'net','') !~ '^\d{1,16}$' or not exists(
        select from public.items p where p.household_id=r.household_id and p.id='shop:'||(l->>'id') and not p.deleted
         and p.kind='shop' and p.private=r.private and (not p.private or p.owner_id=r.owner_id)
         and p.data->>'shoppingReceiptId'=r.data->>'id'
         and coalesce(l->>'productId','')=coalesce(p.data->>'inventoryId','')
       )
     ) end)
 ) then raise exception 'Invalid shopping receipt lines' using errcode='23514'; end if;
 if exists(
  select from public.items t
  cross join lateral jsonb_array_elements_text(coalesce(t.data->'shopIds','[]')) sid
  join public.items r on r.household_id=t.household_id and r.id='shop:'||sid.value and not r.deleted
  join public.items a on a.household_id=t.household_id and a.id='shop:'||(r.data->>'shoppingReceiptId') and not a.deleted
  where t.household_id=p_household and t.kind='finTx' and not t.deleted and coalesce(t.data->>'status','posted')<>'cancelled'
   and (t.private or t.data->>'type' is distinct from 'expense' or
    t.data->>'cur' is distinct from a.data->'shoppingReceipt'->>'currency' or
    t.data->>'amount' is distinct from a.data->'shoppingReceipt'->>'total' or
    jsonb_array_length(t.data->'shopIds')<>jsonb_array_length(a.data->'shoppingReceipt'->'lines') or exists(
     select from jsonb_array_elements(a.data->'shoppingReceipt'->'lines') l
     where not (t.data->'shopIds' ? (l->>'id'))
    ))
 ) then raise exception 'Finance entry must match the complete receipt' using errcode='23514'; end if;
end $$;
revoke all on function public.mp_sync_items(uuid,jsonb) from public,anon;
grant execute on function public.mp_sync_items(uuid,jsonb) to authenticated;
commit;
