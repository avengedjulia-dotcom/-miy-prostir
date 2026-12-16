#!/usr/bin/env bash
# Synthetic fixtures on a disposable PostgreSQL 16 instance without published ports.
set -euo pipefail
cd "$(dirname "$0")/.."
db=$(docker run --rm -d --network none -e POSTGRES_HOST_AUTH_METHOD=trust postgres:16-alpine)
scratch=$(mktemp -d)
trap 'docker stop "$db" >/dev/null; rm -r "$scratch"' EXIT
sql(){ docker exec -i "$db" psql -XqAt -U postgres -v ON_ERROR_STOP=1 "$@"; }
for _ in {1..60}; do
 if docker exec "$db" pg_isready -h 127.0.0.1 -U postgres -q; then break; fi
 sleep .25
done
sql <<'SQL'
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
 sql <"$migration" >"$scratch/migration" 2>&1 || { cat "$scratch/migration"; exit 1; }
done < <(sed -n "s/^[[:space:]]*await load('\([^']*\.sql\)');$/\1/p" tests/finance-ledger-db.mjs | awk '!seen[$0]++')
sql <supabase-stage61-wishlist.sql >/dev/null
house=20000000-0000-4000-8000-000000000001
a=10000000-0000-4000-8000-000000000001
b=10000000-0000-4000-8000-000000000002
c=10000000-0000-4000-8000-000000000003
d=10000000-0000-4000-8000-000000000004
actor(){ printf "set role authenticated; select set_config('request.jwt.claim.sub','%s',false);\n" "$1"; }
sql <<SQL >/dev/null
insert into auth.users values ('$a'),('$b'),('$c'),('$d');
insert into public.households(id,name,created_by) values ('$house','Fixture','$b');
insert into public.members(household_id,user_id,name,role) values
 ('$house','$a','A','member'),('$house','$b','B','owner'),('$house','$c','C','member');
select set_config('request.jwt.claim.sub','$b',false);
insert into public.items(household_id,id,kind,owner_id,private,data) values
 ('$house','wishLists:b','wishLists','$b',true,'{"id":"b","name":"Закрита колекція"}'),
 ('$house','wish:lamp','wish','$b',true,'{"id":"lamp","listId":"b","title":"Лампа","cat":"Дім","note":"Private note","price":"310"}'),
 ('$house','wish:secret','wish','$b',true,'{"id":"secret","listId":"b","title":"Hidden idea","secret":true,"recipientUid":"$a"}');
SQL
create_link(){ { actor "$b"; printf '%s\n' "select public.mp_wish_create('$house','b','{\"lamp\":1}',array['cat'],7,$1,true,array['$a','$c']::uuid[]);"; } | sql | tail -1; }
public_link=$(create_link false)
restricted_link=$(create_link true)
[[ "$public_link" =~ ^[0-9a-f]{64}$ && "$restricted_link" =~ ^[0-9a-f]{64}$ ]]
view=$(sql -c "set role anon; select public.mp_wish_read('$public_link')")
[[ "$view" == *'Лампа'* && "$view" != *'Private note'* && "$view" != *'310'* && "$view" != *'Hidden idea'* ]]
[[ -z $(sql -c "set role anon; select public.mp_wish_read('$restricted_link')") ]]
secret_link=$({ actor "$b"; echo "select public.mp_wish_create('$house','b','{\"secret\":1}',array[]::text[],7,true,false,array['$c']::uuid[]);"; } | sql | tail -1)
[[ "$secret_link" =~ ^[0-9a-f]{64}$ ]]
[[ -z $(sql -c "set role anon; select public.mp_wish_read('$secret_link')") ]]
[[ -z $({ actor "$a"; echo "select public.mp_wish_read('$secret_link');"; } | sql | tail -1) ]]
[[ $({ actor "$c"; echo "select public.mp_wish_read('$secret_link');"; } | sql | tail -1) == *'Hidden idea'* ]]
[[ $({ actor "$a"; echo "select count(*) from public.items where id='wish:secret';"; } | sql | tail -1) == 0 ]]

for user in "$b" "$d"; do
 [[ -z $({ actor "$user"; echo "select public.mp_wish_read('$restricted_link');"; } | sql | tail -1) ]]
done
[[ $({ actor "$a"; echo "select count(*) from public.items where id='wish:lamp';"; } | sql | tail -1) == 0 ]]
if sql -c "set role anon; select * from public.mp_wish_links" >"$scratch/denied" 2>&1; then exit 1; fi
book(){ printf "select public.mp_wish_book('%s','lamp','30000000-0000-4000-8000-00000000000%s');\n" "$restricted_link" "$1"; }
{ actor "$a"; echo "set application_name='wish61-holder'; begin;"; book 1; echo 'select pg_sleep(4); commit;'; } | sql >"$scratch/a" &
pid_a=$!
for _ in {1..60}; do
 [[ $(sql -c "select count(*) from pg_stat_activity where application_name='wish61-holder' and wait_event='PgSleep'") == 1 ]] && break
 sleep .05
done
[[ $(sql -c "select count(*) from pg_stat_activity where application_name='wish61-holder' and wait_event='PgSleep'") == 1 ]]
{ actor "$c"; echo "set application_name='wish61-contender';"; book 2; } | sql >"$scratch/c" &
pid_c=$!
for _ in {1..35}; do
 [[ $(sql -c "select count(*) from pg_stat_activity where application_name='wish61-contender' and wait_event_type='Lock'") == 1 ]] && break
 sleep .05
done
[[ $(sql -c "select count(*) from pg_stat_activity where application_name='wish61-contender' and wait_event_type='Lock'") == 1 ]]
wait "$pid_a" "$pid_c"
reservation=$(sql -c 'select id from public.mp_wish_reservations where cancelled_at is null')
[[ "$reservation" =~ ^[0-9a-f-]{36}$ ]]
[[ $({ actor "$a"; book 1; } | sql | tail -1) == "$reservation" ]]
[[ $({ actor "$b"; echo "select public.mp_wish_my_bookings('$house','$reservation');"; } | sql | tail -1) == '[]' ]]
{ actor "$a"; echo "select public.mp_wish_my_bookings('$house','$reservation');"; } | sql >/dev/null
[[ -n $({ actor "$c"; book 2; } | sql | tail -1) ]]
id=$(sql -c "select id from public.mp_wish_links where restricted and bookable")
{ actor "$b"; echo "select public.mp_wish_manage('$house','$id');"; } | sql >/dev/null
[[ -z $({ actor "$c"; book 2; } | sql | tail -1) ]]
[[ $(sql -c 'select count(*) from public.mp_wish_reservations where cancelled_at is null') == 1 ]]
sql -c "update public.mp_wish_links set expires_at=now()-interval '1 day' where not restricted" >/dev/null
[[ -z $(sql -c "set role anon; select public.mp_wish_read('$public_link')") ]]
barrier(){
 local app=$1 event=$2
 for _ in {1..50}; do
  if [[ $(sql -c "select count(*) from pg_stat_activity where application_name='$app' and $event") == 1 ]]; then return; fi
  sleep .05
 done
 return 1
}
race_link(){
 restricted_link=$(create_link true)
 id=$(sql -c "select id from public.mp_wish_links where token_hash=sha256(convert_to('$restricted_link','UTF8'))")
}
revoke(){ echo "select public.mp_wish_manage('$house','$id');"; }
cancel(){ echo "select public.mp_wish_my_bookings('$house','$1');"; }
holder(){ { echo "set application_name='wish61-race-first';"; actor "$1"; echo 'begin;'; shift; "$@"; echo 'select pg_sleep(5); commit;'; } | sql; }
contender(){ { echo "set application_name='wish61-race-second';"; actor "$1"; shift; "$@"; } | sql; }
overlap(){
 barrier wish61-race-first "wait_event='PgSleep'"
 contender "$@" >"$scratch/second" &
 second_pid=$!
 barrier wish61-race-second "wait_event_type='Lock'"
 wait "$second_pid" "$first_pid"
}
old=$(sql -c 'select id from public.mp_wish_reservations where cancelled_at is null')
{ actor "$c"; cancel "$old"; } | sql >/dev/null
race_link
holder "$b" revoke >"$scratch/first" &
first_pid=$!
overlap "$a" book 3
[[ -z $(tail -1 "$scratch/second") ]]
[[ $(sql -c 'select count(*) from public.mp_wish_reservations where cancelled_at is null') == 0 ]]
race_link
holder "$a" book 4 >"$scratch/first" &
first_pid=$!
overlap "$b" revoke
saved=$(sql -c 'select id from public.mp_wish_reservations where cancelled_at is null')
[[ "$saved" =~ ^[0-9a-f-]{36}$ ]]
[[ -z $({ actor "$a"; book 4; } | sql | tail -1) ]]
race_link
holder "$a" cancel "$saved" >"$scratch/first" &
first_pid=$!
overlap "$c" book 5
[[ $(sql -c 'select count(*) from public.mp_wish_reservations where cancelled_at is null') == 1 ]]
[[ -n $(tail -1 "$scratch/second") ]]
still_public=$(create_link false)
sql -c "delete from public.members where household_id='$house' and user_id='$c';" >/dev/null
[[ -z $({ actor "$c"; echo "select public.mp_wish_read('$restricted_link');"; } | sql | tail -1) ]]
[[ -z $({ actor "$c"; book 5; } | sql | tail -1) ]]
[[ $({ actor "$c"; echo "select public.mp_wish_my_bookings('$house');"; } | sql | tail -1) == '[]' ]]
{ actor "$b"; echo "select public.mp_sync_items('$house','[{\"id\":\"wish:lamp\",\"kind\":\"wish\",\"expected\":1,\"private\":true,\"deleted\":true,\"data\":{}}]');"; } | sql >/dev/null
[[ $(sql -c "set role anon; select public.mp_wish_read('$still_public')->'items'") == '[]' ]]
echo 'PostgreSQL 16: scoped projections, both revocation orders, overlapping cancellation and booking, replay and expiry passed'
if [[ -n ${MP_WISH_BROWSER_TEST:-} ]]; then
 sql <<SQL >/dev/null
insert into public.members(household_id,user_id,name,role) values ('$house','$c','C','member');
select set_config('request.jwt.claim.sub','$b',false);
insert into public.items(household_id,id,kind,owner_id,private,data) values
 ('$house','wishLists:browser','wishLists','$b',true,'{"id":"browser","name":"Колекція для перевірки","private":true}'),
 ('$house','wish:book','wish','$b',true,'{"id":"book","listId":"browser","title":"Синтетична книжка","cat":"Книги","status":"idea","note":"Private note","photo":"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRV8AAAAASUVORK5CYII="}');
select set_config('request.jwt.claim.sub','$a',false);
insert into public.items(household_id,id,kind,owner_id,private,data) values
 ('$house','wishLists:surprise','wishLists','$a',true,'{"id":"surprise","name":"Приватна колекція","private":true}'),
 ('$house','wish:surprise','wish','$a',true,'{"id":"surprise","listId":"surprise","title":"SYNTHETIC SECRET MARKER","secret":true,"recipientUid":"$b"}');
SQL
 MP_WISH_DB="$db" node "$MP_WISH_BROWSER_TEST"
fi
