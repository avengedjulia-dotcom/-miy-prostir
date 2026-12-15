#!/usr/bin/env bash
# Disposable local PostgreSQL 16, with no published ports and synthetic fixtures.
set -euo pipefail
cd "$(dirname "$0")/.."
scratch=$(mktemp -d)
container=$(docker run --rm -d --network none -e POSTGRES_HOST_AUTH_METHOD=trust postgres:16-alpine)
trap 'docker stop "$container" >/dev/null; rm -r "$scratch"' EXIT
psql() { docker exec -i "$container" psql -X -U postgres -At -v ON_ERROR_STOP=1 "$@"; }
for _ in {1..60}; do
  if docker exec "$container" pg_isready -h 127.0.0.1 -U postgres -q; then break; fi
  sleep 0.25
done
psql <<'SQL' >/dev/null
create extension pgcrypto;
create schema auth;
create role anon;
create role authenticated;
create role service_role;
create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql stable
as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
grant usage on schema auth to public;
create publication supabase_realtime;
alter default privileges in schema public grant all on tables to authenticated,anon;
create schema storage;
create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
create table storage.objects(bucket_id text,name text,primary key(bucket_id,name));
alter table storage.objects enable row level security;
grant usage on schema storage to anon,authenticated;
grant select,insert on storage.objects to anon,authenticated;
SQL
while IFS= read -r migration; do
  psql <"$migration" >"$scratch/migration" 2>&1 || { cat "$scratch/migration"; exit 1; }
done < <(sed -n "s/^[[:space:]]*await load('\([^']*\.sql\)');$/\1/p" tests/finance-ledger-db.mjs | awk '!seen[$0]++')
psql <<'SQL' >/dev/null
insert into auth.users values ('10000000-0000-4000-8000-000000000001'),('10000000-0000-4000-8000-000000000002'),('10000000-0000-4000-8000-000000000003'),('10000000-0000-4000-8000-000000000004');
insert into public.households(id,name,created_by) values ('20000000-0000-4000-8000-000000000001','Fixture','10000000-0000-4000-8000-000000000001');
insert into public.members(household_id,user_id,name,role) values
 ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','A','owner'),
 ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002','B','member'),
 ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000004','D','member');
set role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000001',false);
select * from public.mp_sync_items('20000000-0000-4000-8000-000000000001', '[
 {"id":"templates:race","kind":"templates","data":{"id":"race","name":"Fixture","shoppingList":{"access":{"10000000-0000-4000-8000-000000000002":"editor"}}},"private":false,"deleted":false},
 {"id":"shop:race-need","kind":"shop","data":{"id":"race-need","name":"Fixture","list":"all","qty":"1 шт","shoppingListId":"race"},"private":false,"deleted":false},
 {"id":"shop:revoke-need","kind":"shop","data":{"id":"revoke-need","name":"Fixture revoke","list":"all","qty":"1 шт","shoppingListId":"race"},"private":false,"deleted":false},
 {"id":"homeItems:race-stock","kind":"homeItems","data":{"id":"race-stock","title":"Stock","inventory":{"group":"food","unit":"г","moves":[]}},"private":false,"deleted":false}
]');
SQL
actor() { printf "set role authenticated; select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-00000000000%s',false);\n" "$1"; }
acquire() {
 printf "select public.mp_shopping_acquire('20000000-0000-4000-8000-000000000001','shop:%s','30000000-0000-4000-8000-00000000000%s',1,'1000000');\n" "$1" "$2"
}
refill() { printf "select public.mp_confirm_stock_refill('20000000-0000-4000-8000-000000000001','homeItems:race-stock',1,'1000000');\n"; }
wait_for_lock_holder() {
 for _ in {1..50}; do
  if [[ $(psql -c "select count(*) from pg_stat_activity where application_name='shopping-race-a' and wait_event='PgSleep'") == 1 ]]; then return; fi
  sleep 0.05
 done
 cat "$scratch/a"
 return 1
}
race_a() {
 { echo "set application_name='shopping-race-a';"; actor 1; echo 'begin;'; "$@"; echo 'select pg_sleep(2); commit;'; } |
  psql >"$scratch/a" 2>&1
}
race_a acquire race-need 1 &
a=$!
wait_for_lock_holder
if { actor 2; acquire race-need 2; } | psql -v VERBOSITY=verbose >"$scratch/b" 2>&1; then
 echo 'Concurrent acquisition unexpectedly accepted'; exit 1
fi
wait "$a"
grep -q 40001 "$scratch/b"
first=$(grep '^shop:protected-purchase:' "$scratch/a")
replayed=$({ actor 1; acquire race-need 1; } | psql | grep '^shop:protected-purchase:')
[[ "$first" == "$replayed" ]]
race_a refill &
a=$!
wait_for_lock_holder
{ actor 2; refill; } | psql >"$scratch/b" 2>&1
wait "$a"
[[ $(grep '^shop:refill:' "$scratch/a") == "$(grep '^shop:refill:' "$scratch/b")" ]]
# Use a shared menu in the native race. Private menu access is exercised in PGlite.
{ actor 1; cat <<'SQL'
select * from public.mp_sync_items('20000000-0000-4000-8000-000000000001','[
 {"id":"menu:race-dish","kind":"menu","data":{"id":"race-dish","date":"2026-12-09","meal":"dinner","mealPlan":{"status":"planned","servings":4}},"private":false,"deleted":false}
]');
select public.mp_shopping_menu_need('20000000-0000-4000-8000-000000000001','templates:race','menu:race-dish',
 'homeItems:race-stock','30000000-0000-4000-8000-000000000004',1,1,1,'600000000');
SQL
} | psql >"$scratch/menu"
# The 5.7 client assigns both editors the same ID for a shared recipe/date/meal/portion tuple.
create_same_cooking_plan() {
 cat <<'SQL'
select * from public.mp_sync_items('20000000-0000-4000-8000-000000000001','[
 {"id":"menu:cooking-menu:shared-fixture","kind":"menu","data":{"id":"cooking-menu:shared-fixture","date":"2026-12-09","meal":"lunch","mealPlan":{"status":"planned","servings":4}},"private":false,"deleted":false}
]');
SQL
}
race_a create_same_cooking_plan &
a=$!
wait_for_lock_holder
if { actor 2; create_same_cooking_plan; } | psql -v VERBOSITY=verbose >"$scratch/b" 2>&1; then
 echo 'Concurrent 5.7 menu creation unexpectedly accepted both writes'; exit 1
fi
wait "$a"
grep -q 40001 "$scratch/b"
[[ $(psql -c "select count(*) from public.items where id='menu:cooking-menu:shared-fixture'") == 1 ]]
echo 'PostgreSQL 16: one shared 5.7 menu plan survives independent concurrent submissions'
menu_need=$(grep '^shop:menu-need:' "$scratch/menu")
[[ -n "$menu_need" ]]
purchase_menu() {
 printf "select public.mp_shopping_acquire('20000000-0000-4000-8000-000000000001','%s','30000000-0000-4000-8000-000000000005',1,'200000000');\n" "$menu_need"
}
reconcile_menu() {
 printf "select public.mp_reconcile_protected_need('20000000-0000-4000-8000-000000000001','templates:race','menu:race-dish','homeItems:race-stock','30000000-0000-4000-8000-000000000006',1,1,%s,'500000000');\n" "$1"
}
race_a purchase_menu &
a=$!
wait_for_lock_holder
if { actor 2; reconcile_menu 1; } | psql -v VERBOSITY=verbose >"$scratch/b" 2>&1; then
 echo 'Stale menu recalculation unexpectedly accepted'; exit 1
fi
wait "$a"
grep -q 40001 "$scratch/b"
[[ $({ actor 2; reconcile_menu 2; } | psql | tail -1) == '300 г' ]]
[[ $({ actor 2; reconcile_menu 2; } | psql | tail -1) == '300 г' ]]
[[ $(psql -c "select count(*) from public.mp_shopping_links where mode='acquire' and target_id='$menu_need' and quantity=200000000") == 1 ]]
reschedule_menu() {
 cat <<'SQL'
select * from public.mp_sync_items('20000000-0000-4000-8000-000000000001','[
 {"id":"menu:race-dish","kind":"menu","data":{"id":"race-dish","date":"2026-12-10","meal":"dinner","mealPlan":{"status":"planned","servings":4}},"expected":1,"private":false,"deleted":false}
]');
SQL
}
race_a reschedule_menu &
a=$!
wait_for_lock_holder
# A different operation key avoids the successful replay above.
if { actor 2; reconcile_menu 3 | sed 's/000000000006/000000000007/'; } | psql -v VERBOSITY=verbose >"$scratch/b" 2>&1; then
 echo 'Recalculation from a stale menu date unexpectedly accepted'; exit 1
fi
wait "$a"
grep -q 40001 "$scratch/b"
[[ $(psql -c "select count(*) from public.mp_menu_need_adjustments where shop_id='$menu_need'") == 1 ]]
[[ $(psql -c "select data->>'qty' from public.items where id='$menu_need'") == '300 г' ]]

{ actor 1; cat <<'SQL'
select * from public.mp_sync_items('20000000-0000-4000-8000-000000000001','[
 {"id":"shop:race-exchange","kind":"shop","data":{"id":"race-exchange","name":"Exchange original","list":"bought","qty":"1 шт","shoppingListId":"race","shoppingReceiptId":"race-exchange","shoppingReceipt":{"currency":"UAH","date":"2026-12-09","total":80000,"lines":[{"id":"race-exchange","net":80000}]}},"private":false,"deleted":false},
 {"id":"homeItems:race-old","kind":"homeItems","data":{"id":"race-old","title":"Original","inventory":{"group":"house","unit":"шт","moves":[]}},"private":false,"deleted":false},
 {"id":"homeItems:race-new","kind":"homeItems","data":{"id":"race-new","title":"Replacement","inventory":{"group":"house","unit":"шт","moves":[]}},"private":false,"deleted":false},
 {"id":"finAccounts:race-account","kind":"finAccounts","data":{"id":"race-account","title":"Personal account","cur":"UAH","initial":500000},"private":true,"deleted":false}
]');
select * from public.mp_sync_items('20000000-0000-4000-8000-000000000001','[
 {"id":"finTx:race-expense","kind":"finTx","data":{"id":"race-expense","type":"expense","date":"2026-12-09","cur":"UAH","amount":80000,"accId":"race-account"},"private":true,"deleted":false}
]');
select public.mp_shopping_link_commit('20000000-0000-4000-8000-000000000001','shop:race-exchange','payment','finTx:race-expense','30000000-0000-4000-8000-000000000008',1,1,null,null);
select public.mp_shopping_link_commit('20000000-0000-4000-8000-000000000001','shop:race-exchange','stock','homeItems:race-old','30000000-0000-4000-8000-000000000009',1,1,'1000000','2026-12-09')->'availableLots'->0->>'id' original_lot \gset
select public.mp_shopping_return_stock('20000000-0000-4000-8000-000000000001','shop:race-exchange','homeItems:race-old','30000000-0000-4000-8000-000000000010',1,2,jsonb_build_array(jsonb_build_object('lot',:'original_lot','quantity','1000000')),'2026-12-09');
select public.mp_protected_exchange('20000000-0000-4000-8000-000000000001','shop:race-exchange','30000000-0000-4000-8000-000000000011','start',1,'homeItems:race-new',1,'1000000','80000');
SQL
} | psql >"$scratch/exchange"
collect_exchange() {
 echo "select public.mp_protected_exchange('20000000-0000-4000-8000-000000000001','shop:race-exchange','30000000-0000-4000-8000-000000000011','collect',1)->>'replacement';"
}
race_a collect_exchange &
a=$!
wait_for_lock_holder
{ actor 2; collect_exchange; } | psql >"$scratch/b" 2>&1
wait "$a"
replacement=$(grep '^shop:exchange-purchase:' "$scratch/a")
[[ "$replacement" == "$(grep '^shop:exchange-purchase:' "$scratch/b")" ]]
[[ "$replacement" == "$({ actor 1; collect_exchange; } | psql | grep '^shop:exchange-purchase:')" ]]
[[ $(psql -c "select count(*) from public.items where id like 'shop:exchange-purchase:%'") == 1 ]]
[[ $(psql -c "select jsonb_array_length(data->'inventory'->'moves') from public.items where id='homeItems:race-new'") == 0 ]]
echo 'PostgreSQL 16: two concurrent exchange collections and a lost-response retry return one replacement without receiving it into stock'
{ actor 1; cat <<'SQL'
select * from public.mp_sync_items('20000000-0000-4000-8000-000000000001','[
 {"id":"shop:race-batch","kind":"shop","data":{"id":"race-batch","name":"Batch original","list":"bought","qty":"5 шт","shoppingListId":"race","shoppingReceiptId":"race-batch","shoppingReceipt":{"currency":"UAH","date":"2026-12-09","total":60000,"lines":[{"id":"race-batch","net":50000},{"id":"race-batch-extra","net":10000}]}},"private":false,"deleted":false},
 {"id":"shop:race-batch-extra","kind":"shop","data":{"id":"race-batch-extra","name":"Retained receipt line","list":"bought","qty":"1 шт","shoppingListId":"race","shoppingReceiptId":"race-batch"},"private":false,"deleted":false},
 {"id":"homeItems:race-batch-stock","kind":"homeItems","data":{"id":"race-batch-stock","title":"Batch original","inventory":{"group":"house","unit":"шт","moves":[]}},"private":false,"deleted":false},
 {"id":"finTx:race-batch-expense","kind":"finTx","data":{"id":"race-batch-expense","type":"expense","date":"2026-12-09","cur":"UAH","amount":60000,"accId":"race-account"},"private":true,"deleted":false}
]');
select public.mp_shopping_link_commit('20000000-0000-4000-8000-000000000001','shop:race-batch','payment','finTx:race-batch-expense','30000000-0000-4000-8000-000000000012',1,1,null,null);
select public.mp_shopping_link_commit('20000000-0000-4000-8000-000000000001','shop:race-batch','stock','homeItems:race-batch-stock','30000000-0000-4000-8000-000000000013',1,1,'3000000','2026-12-09');
select public.mp_shopping_link_commit('20000000-0000-4000-8000-000000000001','shop:race-batch','stock','homeItems:race-batch-stock','30000000-0000-4000-8000-000000000017',1,2,'2000000','2026-12-09');
SQL
} | psql >"$scratch/batch"
batch_lot=$(psql -c "select move_id from public.mp_shopping_links where operation='30000000-0000-4000-8000-000000000013'")
[[ $batch_lot =~ ^[0-9a-f-]{36}$ ]]
second_batch_lot=$(psql -c "select move_id from public.mp_shopping_links where operation='30000000-0000-4000-8000-000000000017'")
[[ $second_batch_lot =~ ^[0-9a-f-]{36}$ ]]
start_batch() {
 cat <<SQL
select public.mp_exchange_batch_start(
 '20000000-0000-4000-8000-000000000001','shop:race-batch','30000000-0000-4000-8000-000000000014',1,
 '[{"line":"race-batch","revision":1,"operation":"30000000-0000-4000-8000-000000000015","stock":"homeItems:race-batch-stock","stockRevision":3,"parts":[{"lot":"$batch_lot","quantity":"3000000"},{"lot":"$second_batch_lot","quantity":"1000000"}]}]',
 '[{"stock":"homeItems:race-new","revision":1,"quantity":"3000000","price":"32000"},{"stock":"homeItems:race-new","revision":1,"quantity":"1000000","price":"10000"}]','2026-12-09')->>'returnedValue';
SQL
}
return_batch() {
 printf "select public.mp_shopping_return_stock('20000000-0000-4000-8000-000000000001','shop:race-batch','homeItems:race-batch-stock','30000000-0000-4000-8000-000000000016',1,%s,'[{\"lot\":\"%s\",\"quantity\":\"2000000\"}]','2026-12-09');\n" "$1" "$batch_lot"
}
race_a start_batch &
a=$!
wait_for_lock_holder
if { actor 2; return_batch 3; } | psql -v VERBOSITY=verbose >"$scratch/b" 2>&1; then
 echo 'Simultaneous ordinary return unexpectedly accepted'; exit 1
fi
wait "$a"
grep -q 40001 "$scratch/b"
if { actor 2; return_batch 4; } | psql -v VERBOSITY=verbose >"$scratch/b" 2>&1; then
 echo 'Ordinary return exceeded remaining quantity after refresh'; exit 1
fi
grep -q 23514 "$scratch/b"
[[ $({ actor 1; start_batch; } | psql | tail -1) == 40000 ]]
[[ $(psql -c "select count(*) from public.mp_shopping_links where shop_id='shop:race-batch' and mode='return'") == 1 ]]
echo 'PostgreSQL 16: a partial exchange and ordinary return race use the stock once; the stale return and overdraw after refresh are both rejected'
{ actor 1; cat <<'SQL'
select * from public.mp_sync_items('20000000-0000-4000-8000-000000000001','[
 {"id":"finTx:race-surcharge","kind":"finTx","data":{"id":"race-surcharge","type":"expense","date":"2026-12-09","cur":"UAH","amount":2000,"accId":"race-account"},"private":true,"deleted":false}
]');
SQL
} | psql >"$scratch/settlement"

pay_batch() {
 printf "select public.mp_exchange_batch_finish('20000000-0000-4000-8000-000000000001','shop:race-batch','30000000-0000-4000-8000-000000000014','payment',null,'finTx:race-surcharge',1)->>'paid';\n"
}
race_a pay_batch &
a=$!
wait_for_lock_holder
{ actor 1; pay_batch; } | psql >"$scratch/b" 2>&1
wait "$a"
grep -qx true "$scratch/a"
grep -qx true "$scratch/b"
[[ $(psql -c "select count(*) from public.mp_protected_exchange_batches where payment_id='finTx:race-surcharge'") == 1 ]]
[[ $({ actor 1; pay_batch; } | psql | tail -1) == true ]]
echo 'PostgreSQL 16: two connections settle the same surcharge once; retry after commit returns paid'

{ actor 1; cat <<'SQL'
select * from public.mp_sync_items('20000000-0000-4000-8000-000000000001','[
 {"id":"shop:race-credit","kind":"shop","data":{"id":"race-credit","name":"Batch original","list":"bought","qty":"5 шт","shoppingListId":"race","shoppingReceiptId":"race-credit","shoppingReceipt":{"currency":"UAH","date":"2026-12-09","total":50000,"lines":[{"id":"race-credit","net":50000}]}},"private":false,"deleted":false},
 {"id":"homeItems:race-credit-stock","kind":"homeItems","data":{"id":"race-credit-stock","title":"Batch original","inventory":{"group":"house","unit":"шт","moves":[]}},"private":false,"deleted":false},
 {"id":"finTx:race-credit-expense","kind":"finTx","data":{"id":"race-credit-expense","type":"expense","date":"2026-12-09","cur":"UAH","amount":50000,"accId":"race-account"},"private":true,"deleted":false}
]');
select public.mp_shopping_link_commit('20000000-0000-4000-8000-000000000001','shop:race-credit','payment','finTx:race-credit-expense','30000000-0000-4000-8000-000000000022',1,1,null,null);
select public.mp_shopping_link_commit('20000000-0000-4000-8000-000000000001','shop:race-credit','stock','homeItems:race-credit-stock','30000000-0000-4000-8000-000000000023',1,1,'5000000','2026-12-09');
SQL
} | psql >"$scratch/batch"
credit_lot=$(psql -c "select move_id from public.mp_shopping_links where shop_id='shop:race-credit' and mode='stock'")
[[ $credit_lot =~ ^[0-9a-f-]{36}$ ]]
start_credit() {
 cat <<SQL
select public.mp_exchange_batch_start(
 '20000000-0000-4000-8000-000000000001','shop:race-credit','30000000-0000-4000-8000-000000000024',1,
 '[{"line":"race-credit","revision":1,"operation":"30000000-0000-4000-8000-000000000025","stock":"homeItems:race-credit-stock","stockRevision":2,"parts":[{"lot":"$credit_lot","quantity":"4000000"}]}]',
 '[{"stock":"homeItems:race-new","revision":1,"quantity":"4000000","price":"38000"}]','2026-12-09')->>'returnedValue';
SQL
}
{ actor 1; start_credit; cat <<'SQL'
select * from public.mp_sync_items('20000000-0000-4000-8000-000000000001','[
 {"id":"finTx:race-refund","kind":"finTx","data":{"id":"race-refund","type":"refund","date":"2026-12-09","cur":"UAH","amount":2000,"accId":"race-account","refundOf":"race-credit-expense"},"private":true,"deleted":false}
]');
SQL
} | psql >"$scratch/refund"
credit_payment() {
 echo "select public.mp_exchange_batch_finish('20000000-0000-4000-8000-000000000001','shop:race-credit','30000000-0000-4000-8000-000000000024','payment',null,'finTx:race-refund',1)->>'paid';"
}
race_a credit_payment &
a=$!
wait_for_lock_holder
{ actor 1; credit_payment; } | psql >"$scratch/b" 2>&1
wait "$a"
grep -qx true "$scratch/a"
grep -qx true "$scratch/b"
[[ $(psql -c "select count(*) from public.mp_protected_exchange_batches where payment_id='finTx:race-refund'") == 1 ]]
[[ $({ actor 1; credit_payment; } | psql | tail -1) == true ]]
echo 'PostgreSQL 16: two connections settle the same refund once; retry after commit returns paid'

revoke_access() {
 cat <<'SQL'
select * from public.mp_sync_items('20000000-0000-4000-8000-000000000001','[
 {"id":"templates:race","kind":"templates","data":{"id":"race","name":"Fixture","shoppingList":{"access":{}}},"expected":1,"private":false,"deleted":false}
]');
SQL
}
{ actor 1; cat <<'SQL'
select * from public.mp_sync_items('20000000-0000-4000-8000-000000000001','[
 {"id":"shop:race-revoke","kind":"shop","data":{"id":"race-revoke","name":"Batch original","list":"bought","qty":"5 шт","shoppingListId":"race","shoppingReceiptId":"race-revoke","shoppingReceipt":{"currency":"UAH","date":"2026-12-09","total":50000,"lines":[{"id":"race-revoke","net":50000}]}},"private":false,"deleted":false},
 {"id":"homeItems:race-revoke-stock","kind":"homeItems","data":{"id":"race-revoke-stock","title":"Batch original","inventory":{"group":"house","unit":"шт","moves":[]}},"private":false,"deleted":false},
 {"id":"finTx:race-revoke-expense","kind":"finTx","data":{"id":"race-revoke-expense","type":"expense","date":"2026-12-09","cur":"UAH","amount":50000,"accId":"race-account"},"private":true,"deleted":false}
]');
select public.mp_shopping_link_commit('20000000-0000-4000-8000-000000000001','shop:race-revoke','payment','finTx:race-revoke-expense','30000000-0000-4000-8000-000000000032',1,1,null,null);
select public.mp_shopping_link_commit('20000000-0000-4000-8000-000000000001','shop:race-revoke','stock','homeItems:race-revoke-stock','30000000-0000-4000-8000-000000000033',1,1,'5000000','2026-12-09');
SQL
} | psql >"$scratch/batch"
revocable_lot=$(psql -c "select move_id from public.mp_shopping_links where shop_id='shop:race-revoke' and mode='stock'")
[[ $revocable_lot =~ ^[0-9a-f-]{36}$ ]]
start_revocable() {
 cat <<SQL
select public.mp_exchange_batch_start(
 '20000000-0000-4000-8000-000000000001','shop:race-revoke','30000000-0000-4000-8000-000000000034',1,
 '[{"line":"race-revoke","revision":1,"operation":"30000000-0000-4000-8000-000000000035","stock":"homeItems:race-revoke-stock","stockRevision":2,"parts":[{"lot":"$revocable_lot","quantity":"4000000"}]}]',
 '[{"stock":"homeItems:race-new","revision":1,"quantity":"4000000","price":"38000"}]','2026-12-09')->>'returnedValue';
SQL
}
start_revocable_as_b() { actor 2; start_revocable; }
race_a start_revocable_as_b &
a=$!
wait_for_lock_holder
{ actor 1; revoke_access; } | psql >"$scratch/b" 2>&1
wait "$a"
grep -qx 40000 "$scratch/a"
[[ $(psql -c "select count(*) from public.mp_shopping_links where shop_id='shop:race-revoke' and mode='return'") == 1 ]]
if { actor 2; start_revocable; } | psql -v VERBOSITY=verbose >"$scratch/b" 2>&1; then
 echo 'Previously accepted exchange was writable after revocation'; exit 1
fi
grep -q 42501 "$scratch/b"
# Restore the editor role for the reverse-order test below.
{ actor 1; revoke_access | sed 's/"access":{}/"access":{"10000000-0000-4000-8000-000000000002":"editor"}/; s/"expected":1/"expected":2/'; } | psql >"$scratch/b" 2>&1
revoke_again() { revoke_access | sed 's/"expected":1/"expected":3/'; }
# Preserve B's authorized snapshot immediately before the committed revocation.
snapshot() {
 { actor "$1"; printf "select public.mp_finance_snapshot('20000000-0000-4000-8000-000000000001')->'rows';\n"; } |
  psql -d "$2" | tail -1
}
{ actor 2; cat <<'SQL'
select * from public.mp_sync_items('20000000-0000-4000-8000-000000000001',
 '[{"id":"notes:native-b-own","kind":"notes","data":{"id":"native-b-own","title":"Private recovery note"},"private":true,"deleted":false}]');
SQL
} | psql >"$scratch/b-note"
snapshot 2 postgres >"$scratch/b-before.json"
race_a revoke_again &
a=$!
wait_for_lock_holder
if { actor 2; start_credit; } | psql -v VERBOSITY=verbose >"$scratch/b" 2>&1; then
 echo 'Revoked exchange unexpectedly accepted'; exit 1
fi
wait "$a"
grep -q 42501 "$scratch/b"
[[ $(psql -c "select count(*) from public.mp_shopping_links where mode='acquire'") == 2 ]]
[[ $(psql -c "select count(*) from public.items where kind='shop' and data->>'inventoryId'='race-stock'") == 1 ]]
echo 'PostgreSQL 16: independent connections verified acquisition conflict, replay, simultaneous refill and both exchange/revocation orders'
echo 'PostgreSQL 16: concurrent menu purchase and date change reject stale forecasts; retry preserves 200 g acquired and 300 g open'

{ actor 1; cat <<'SQL'
select * from public.mp_sync_items('20000000-0000-4000-8000-000000000001','[
 {"id":"templates:restore-history","kind":"templates","data":{"id":"restore-history","name":"Restore history","shoppingList":{}},"private":false,"deleted":false},
 {"id":"homeItems:restore-lot","kind":"homeItems","data":{"id":"restore-lot","title":"Fixture stock","inventory":{"group":"house","unit":"шт","moves":[
  {"id":"restore-receive","lot":"restore-receive","kind":"receive","date":"2026-12-09","actor":"10000000-0000-4000-8000-000000000001","qty":"1000000","meta":{}}]}},"private":false,"deleted":false},
 {"id":"shop:restore-purchase","kind":"shop","data":{"id":"restore-purchase","name":"Fixture stock","shoppingListId":"restore-history","list":"bought","qty":"1 шт","inventoryId":"restore-lot","shoppingEvents":[
  {"id":"restore-receive","amount":"1","unit":"шт","productId":"restore-lot","actor":"10000000-0000-4000-8000-000000000001"}]},"private":false,"deleted":false}
]');
select public.mp_shopping_history_graph('20000000-0000-4000-8000-000000000001','templates:restore-history',1,'{}',
 public.mp_shopping_access_preview('20000000-0000-4000-8000-000000000001','templates:restore-history')->>'review',
 '30000000-0000-4000-8000-000000000040');
SQL
} | psql >"$scratch/restore-history"
[[ $(tail -1 "$scratch/restore-history") == 1 ]]
[[ $(psql -c "select revision from public.items where id='homeItems:restore-lot'") == 1 ]]

# Stage 5.7 recommendation fixture. This list remains open to A and B
# independently of the 5.6 revocation cases in the other list.
{ actor 1; cat <<'SQL'
select * from public.mp_sync_items('20000000-0000-4000-8000-000000000001',jsonb_build_array(
 '{"id":"templates:cook-native","kind":"templates","data":{"id":"cook-native","name":"Закриті покупки 5.7","shoppingList":{"access":{"10000000-0000-4000-8000-000000000002":"editor"}}},"private":false,"deleted":false}'::jsonb,
 '{"id":"homeItems:cook-native-milk","kind":"homeItems","data":{"id":"cook-native-milk","title":"Молоко для приймання","inventory":{"group":"food","unit":"мл","moves":[]}},"private":false,"deleted":false}'::jsonb,
 '{"id":"recipes:cook-native-recipe","kind":"recipes","data":{"id":"cook-native-recipe","title":"Каша для приймання","serves":2,"book":{"version":1,"ingredients":[{"id":"milk","name":"Молоко","productId":"cook-native-milk","quantity":"600","unit":"мл"}],"steps":[]}},"private":false,"deleted":false}'::jsonb,
 jsonb_build_object('id','menu:cook-native-dish','kind','menu','private',false,'deleted',false,'data',
 jsonb_build_object('id','cook-native-dish','date',current_date,'meal','dinner','recipeId','cook-native-recipe',
 'mealPlan',jsonb_build_object('status','planned','servings',2)))));
SQL
} | psql >"$scratch/cooking-native"

cooking_revisions() {
 { actor 2; cat <<'SQL'
select coalesce(jsonb_object_agg(r->>'id',r->'revision'),'{}')
 from jsonb_array_elements(public.mp_finance_snapshot('20000000-0000-4000-8000-000000000001')->'rows') r
 where not (r->>'deleted')::boolean and r->>'kind' in ('shop','menu','recipes','homeItems','templates');
SQL
 } | psql | tail -1
}
reserve_cooking_lot() {
 cat <<'SQL'
select * from public.mp_sync_items('20000000-0000-4000-8000-000000000001',jsonb_build_array(jsonb_build_object(
 'id','homeItems:cook-native-milk','kind','homeItems','expected',1,'private',false,'deleted',false,'data',jsonb_build_object(
 'id','cook-native-milk','title','Молоко для приймання','inventory',jsonb_build_object('group','food','unit','мл','moves',jsonb_build_array(
 jsonb_build_object('id','cook-receive','lot','cook-lot','kind','receive','qty','1000000','date',current_date,
 'actor','10000000-0000-4000-8000-000000000001','meta',jsonb_build_object('expiry',current_date+5)),
 jsonb_build_object('id','cook-reserved','lot','cook-lot','kind','reserve','qty','1000000','date',current_date,
 'actor','10000000-0000-4000-8000-000000000001')))))));
SQL
}
confirm_cooking_ordinary() {
 cat <<SQL
select public.mp_cooking_reconcile('20000000-0000-4000-8000-000000000001','recipes:cook-native-recipe',null,'$1',
 '[{"id":"shop:cook-native-ordinary","kind":"shop","private":false,"deleted":false,"data":{"id":"cook-native-ordinary","name":"Молоко","inventoryId":"cook-native-milk","inventoryNeed":"600000000","qty":"600 мл","list":"all"}}]');
SQL
}
old_cooking_revisions=$(cooking_revisions)
race_a reserve_cooking_lot &
a=$!
wait_for_lock_holder
if { actor 2; confirm_cooking_ordinary "$old_cooking_revisions"; } | psql -v VERBOSITY=verbose >"$scratch/b" 2>&1; then
 echo 'Ordinary recalculation accepted a stale reserve'; exit 1
fi
wait "$a"
grep -q 40001 "$scratch/b" || { cat "$scratch/b"; exit 1; }
[[ $(psql -c "select count(*) from public.items where id='shop:cook-native-ordinary'") == 0 ]]
new_cooking_revisions=$(cooking_revisions)
{ actor 2; confirm_cooking_ordinary "$new_cooking_revisions"; confirm_cooking_ordinary "$new_cooking_revisions"; } | psql >/dev/null
[[ $(psql -c "select count(*) from public.items where id='shop:cook-native-ordinary' and revision=1") == 1 ]]
echo 'PostgreSQL 16: ordinary 5.7 recalculation serializes against reserve writes, rejects an old quote and safely replays the accepted command'

# Server-side recovery is exercised separately from browser profile encryption.
# The disposable second database has no network access and shares only local roles.
docker exec "$container" pg_dump -U postgres -Fc postgres >"$scratch/server.dump"
psql -c 'create database shopping_restore' >/dev/null
docker exec -i "$container" pg_restore -U postgres -d shopping_restore --exit-on-error <"$scratch/server.dump"
graph_digest() {
 psql -d "$1" <<'SQL'
select md5(string_agg(to_jsonb(h)::text, '|' order by id)) from public.households h;
select md5(string_agg(to_jsonb(x)::text, '|' order by household_id,id)) from public.mp_protected_exchanges x;
select md5(string_agg(to_jsonb(r)::text, '|' order by household_id,id)) from public.items r;
select md5(string_agg(to_jsonb(s)::text, '|' order by household_id,item_id)) from public.mp_shopping_access_scope s;
select md5(string_agg(to_jsonb(l)::text, '|' order by household_id,operation)) from public.mp_shopping_links l;
select md5(string_agg(to_jsonb(b)::text, '|' order by household_id,id)) from public.mp_protected_exchange_batches b;
select md5(string_agg(to_jsonb(x)::text, '|' order by household_id,operation)) from public.mp_shopping_history_runs x;
select md5(string_agg(to_jsonb(n)::text, '|' order by household_id,operation)) from public.mp_menu_need_adjustments n;
select md5(string_agg(to_jsonb(m)::text, '|' order by household_id,user_id)) from public.members m;
SQL
}
[[ "$(graph_digest postgres)" == "$(graph_digest shopping_restore)" ]]
batch_view() {
 printf "select public.mp_exchange_batch_view('20000000-0000-4000-8000-000000000001','shop:race-batch')->>'paid';\n"
}
[[ $({ actor 1; batch_view; } | psql -d shopping_restore | tail -1) == true ]]
if { actor 2; batch_view; } | psql -d shopping_restore -v VERBOSITY=verbose >"$scratch/b" 2>&1; then
 echo 'Revoked exchange unexpectedly visible in restored database'; exit 1
fi
grep -q 42501 "$scratch/b"
if { actor 2; pay_batch; } | psql -d shopping_restore -v VERBOSITY=verbose >"$scratch/b" 2>&1; then
 echo 'Revoked exchange unexpectedly writable in restored database'; exit 1
fi
grep -q 42501 "$scratch/b"
# Re-delivery must return the same settlement and remain a no-op after restore.
[[ $({ actor 1; pay_batch; } | psql -d shopping_restore | tail -1) == true ]]
[[ $({ actor 1; credit_payment; } | psql -d shopping_restore | tail -1) == true ]]
[[ "$(graph_digest postgres)" == "$(graph_digest shopping_restore)" ]]
if [[ -n ${MP_NATIVE_BROWSER_TEST:-} ]]; then
 snapshot 1 postgres >"$scratch/a-before.json"
 snapshot 1 shopping_restore >"$scratch/a-restored.json"
 snapshot 2 shopping_restore >"$scratch/b-restored.json"
 snapshot 4 shopping_restore >"$scratch/d-restored.json"
 cmp "$scratch/a-before.json" "$scratch/a-restored.json"
 MP_PG_CONTAINER="$container" MP_PG_FIXTURE="$scratch" node "$MP_NATIVE_BROWSER_TEST"
fi
echo 'PostgreSQL 16: server dump restored byte-equivalent logical snapshots of records, ACL, purchases, exchange and reconciliation journals; revocation still applies'
