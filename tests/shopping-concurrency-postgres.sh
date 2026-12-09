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
insert into auth.users values ('10000000-0000-4000-8000-000000000001'),('10000000-0000-4000-8000-000000000002');
insert into public.households(id,name,created_by) values ('20000000-0000-4000-8000-000000000001','Fixture','10000000-0000-4000-8000-000000000001');
insert into public.members(household_id,user_id,name,role) values
 ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','A','owner'),
 ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002','B','member');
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
 {"id":"shop:race-batch","kind":"shop","data":{"id":"race-batch","name":"Batch original","list":"bought","qty":"5 шт","shoppingListId":"race","shoppingReceiptId":"race-batch","shoppingReceipt":{"currency":"UAH","date":"2026-12-09","total":50000,"lines":[{"id":"race-batch","net":50000}]}},"private":false,"deleted":false},
 {"id":"homeItems:race-batch-stock","kind":"homeItems","data":{"id":"race-batch-stock","title":"Batch original","inventory":{"group":"house","unit":"шт","moves":[]}},"private":false,"deleted":false},
 {"id":"finTx:race-batch-expense","kind":"finTx","data":{"id":"race-batch-expense","type":"expense","date":"2026-12-09","cur":"UAH","amount":50000,"accId":"race-account"},"private":true,"deleted":false}
]');
select public.mp_shopping_link_commit('20000000-0000-4000-8000-000000000001','shop:race-batch','payment','finTx:race-batch-expense','30000000-0000-4000-8000-000000000012',1,1,null,null);
select public.mp_shopping_link_commit('20000000-0000-4000-8000-000000000001','shop:race-batch','stock','homeItems:race-batch-stock','30000000-0000-4000-8000-000000000013',1,1,'5000000','2026-12-09');
SQL
} | psql >"$scratch/batch"
batch_lot=$(psql -c "select move_id from public.mp_shopping_links where shop_id='shop:race-batch' and mode='stock'")
[[ $batch_lot =~ ^[0-9a-f-]{36}$ ]]
start_batch() {
 cat <<SQL
select public.mp_exchange_batch_start(
 '20000000-0000-4000-8000-000000000001','shop:race-batch','30000000-0000-4000-8000-000000000014',1,
 '[{"line":"race-batch","revision":1,"operation":"30000000-0000-4000-8000-000000000015","stock":"homeItems:race-batch-stock","stockRevision":2,"parts":[{"lot":"$batch_lot","quantity":"4000000"}]}]',
 '[{"stock":"homeItems:race-new","revision":1,"quantity":"4000000","price":"40000"}]','2026-12-09')->>'returnedValue';
SQL
}
return_batch() {
 printf "select public.mp_shopping_return_stock('20000000-0000-4000-8000-000000000001','shop:race-batch','homeItems:race-batch-stock','30000000-0000-4000-8000-000000000016',1,%s,'[{\"lot\":\"%s\",\"quantity\":\"2000000\"}]','2026-12-09');\n" "$1" "$batch_lot"
}
race_a start_batch &
a=$!
wait_for_lock_holder
if { actor 2; return_batch 2; } | psql -v VERBOSITY=verbose >"$scratch/b" 2>&1; then
 echo 'Simultaneous ordinary return unexpectedly accepted'; exit 1
fi
wait "$a"
grep -q 40001 "$scratch/b"
if { actor 2; return_batch 3; } | psql -v VERBOSITY=verbose >"$scratch/b" 2>&1; then
 echo 'Ordinary return exceeded remaining quantity after refresh'; exit 1
fi
grep -q 23514 "$scratch/b"
[[ $({ actor 1; start_batch; } | psql | tail -1) == 40000 ]]
[[ $(psql -c "select count(*) from public.mp_shopping_links where shop_id='shop:race-batch' and mode='return'") == 1 ]]
echo 'PostgreSQL 16: a partial exchange and ordinary return race use the stock once; the stale return and overdraw after refresh are both rejected'
revoke_access() {
 cat <<'SQL'
select * from public.mp_sync_items('20000000-0000-4000-8000-000000000001','[
 {"id":"templates:race","kind":"templates","data":{"id":"race","name":"Fixture","shoppingList":{"access":{}}},"expected":1,"private":false,"deleted":false}
]');
SQL
}
race_a revoke_access &
a=$!
wait_for_lock_holder
if { actor 2; acquire revoke-need 3; } | psql -v VERBOSITY=verbose >"$scratch/b" 2>&1; then
 echo 'Revoked acquisition unexpectedly accepted'; exit 1
fi
wait "$a"
grep -q 42501 "$scratch/b"
[[ $(psql -c "select count(*) from public.mp_shopping_links where mode='acquire'") == 2 ]]
[[ $(psql -c "select count(*) from public.items where kind='shop' and data->>'inventoryId'='race-stock'") == 1 ]]
echo 'PostgreSQL 16: independent connections verified acquisition conflict, replay, simultaneous refill and revocation during a purchase'
echo 'PostgreSQL 16: concurrent menu purchase and date change reject stale forecasts; retry preserves 200 g acquired and 300 g open'
