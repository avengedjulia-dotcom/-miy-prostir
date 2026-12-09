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
[[ $(psql -c "select count(*) from public.mp_shopping_links where mode='acquire'") == 1 ]]
[[ $(psql -c "select count(*) from public.items where kind='shop' and data->>'inventoryId'='race-stock'") == 1 ]]
echo 'PostgreSQL 16: independent connections verified acquisition conflict, replay, simultaneous refill and revocation during a purchase'
