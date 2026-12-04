begin;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('mp-home-documents','mp-home-documents',false,8388608,
 array['application/pdf','image/jpeg','image/png','image/webp','text/plain'])
on conflict (id) do update set public=false,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;

create table if not exists public.mp_document_files(
 id uuid primary key default gen_random_uuid(),
 document_id uuid not null,
 household_id uuid not null references public.households(id),
 owner_id uuid not null references auth.users(id),
 family boolean not null default false,
 title text not null check(length(title) between 1 and 120),
 state text not null default 'pending' check(state in ('pending','ready','deleting')),
 size_bytes bigint not null check(size_bytes between 1 and 8388608),
 mime text not null check(mime in ('application/pdf','image/jpeg','image/png','image/webp','text/plain')),
 sha256 text not null check(sha256 ~ '^[0-9a-f]{64}$'),
 links text[] not null default '{}',
 created_at timestamptz not null default now(),
 object_path text generated always as (household_id::text||'/'||owner_id::text||'/'||id::text) stored unique
);
alter table public.mp_document_files enable row level security;
revoke all on public.mp_document_files from public, anon, authenticated;
grant select on public.mp_document_files to authenticated;

create or replace function public.mp_document_links(h uuid,o uuid,f boolean,refs text[])
returns boolean language sql stable security definer set search_path='' as $$
 select not exists (
  select 1 from pg_catalog.unnest(refs) r(id)
  where not exists (
   select 1 from public.items i where i.household_id=h and i.id=r.id and not i.deleted
    and i.kind in ('homeItems','finTx','tasks','notes')
    and (not i.private or (not f and i.owner_id=o))
  )
 )
$$;
revoke all on function public.mp_document_links(uuid,uuid,boolean,text[]) from public,anon,authenticated;

create or replace function public.mp_document_can_read(h uuid,o uuid,f boolean,refs text[])
returns boolean language sql stable security definer set search_path='' as $$
 select auth.uid() is not null and (o=auth.uid() or f)
  and exists(select 1 from public.members m where m.household_id=h and m.user_id=auth.uid())
  and public.mp_document_links(h,o,f,refs)
$$;
revoke all on function public.mp_document_can_read(uuid,uuid,boolean,text[]) from public,anon,authenticated;
grant execute on function public.mp_document_can_read(uuid,uuid,boolean,text[]) to authenticated;

drop policy if exists mp_doc_meta_read on public.mp_document_files;
create policy mp_doc_meta_read on public.mp_document_files for select to authenticated using (
 public.mp_document_can_read(household_id,owner_id,family,links) and (state='ready' or owner_id=auth.uid())
);

create or replace function public.mp_document_begin(h uuid,doc uuid,shared boolean,caption text,n bigint,m text,hash text,refs text[])
returns public.mp_document_files language plpgsql security definer set search_path='' as $$
declare
 actor uuid := auth.uid();
 result public.mp_document_files;
begin
 perform 1 from public.households where id=h for update;
 if actor is null or refs is null or cardinality(refs)>32 or not exists(select 1 from public.members u where u.household_id=h and u.user_id=actor)
  or not public.mp_document_links(h,actor,shared,refs)
 then raise exception 'Document access denied' using errcode='42501'; end if;
 if exists(select 1 from public.mp_document_files d where d.household_id=h and d.document_id=doc and d.owner_id<>actor)
 then raise exception 'Document access denied' using errcode='42501'; end if;
 insert into public.mp_document_files(household_id,document_id,owner_id,family,title,size_bytes,mime,sha256,links)
 values(h,doc,actor,shared,caption,n,m,hash,refs) returning * into result;
 return result;
end $$;
revoke all on function public.mp_document_begin(uuid,uuid,boolean,text,bigint,text,text,text[]) from public,anon,authenticated;
grant execute on function public.mp_document_begin(uuid,uuid,boolean,text,bigint,text,text,text[]) to authenticated;

drop policy if exists mp_doc_storage_read on storage.objects;
create policy mp_doc_storage_read on storage.objects for select to authenticated using (
 bucket_id='mp-home-documents' and exists(select 1 from public.mp_document_files d where d.object_path=name and d.state='ready')
);
drop policy if exists mp_doc_storage_upload on storage.objects;
create policy mp_doc_storage_upload on storage.objects for insert to authenticated with check (
 bucket_id='mp-home-documents' and exists(
  select 1 from public.mp_document_files d where d.object_path=name and d.state='pending' and d.owner_id=auth.uid()
 )
);

-- Restrictive guards prevent unrelated permissive policies from widening this bucket.
create or replace function public.mp_document_storage_allowed(path text,upload boolean)
returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.mp_document_files d where d.object_path=path
  and public.mp_document_can_read(d.household_id,d.owner_id,d.family,d.links)
  and (case when upload then d.state='pending' and d.owner_id=auth.uid() else d.state='ready' end))
$$;
revoke all on function public.mp_document_storage_allowed(text,boolean) from public;
grant execute on function public.mp_document_storage_allowed(text,boolean) to anon,authenticated;
drop policy if exists mp_doc_storage_guard_read on storage.objects;
create policy mp_doc_storage_guard_read on storage.objects as restrictive for select to public using (
 bucket_id<>'mp-home-documents' or public.mp_document_storage_allowed(name,false)
);
drop policy if exists mp_doc_storage_guard_insert on storage.objects;
create policy mp_doc_storage_guard_insert on storage.objects as restrictive for insert to public with check (
 bucket_id<>'mp-home-documents' or public.mp_document_storage_allowed(name,true)
);
drop policy if exists mp_doc_storage_guard_update on storage.objects;
create policy mp_doc_storage_guard_update on storage.objects as restrictive for update to public
 using (bucket_id<>'mp-home-documents') with check (bucket_id<>'mp-home-documents');
drop policy if exists mp_doc_storage_guard_delete on storage.objects;
create policy mp_doc_storage_guard_delete on storage.objects as restrictive for delete to public using (bucket_id<>'mp-home-documents');

-- Only a trusted verifier calls this after downloading and checking signature, size and digest.
create or replace function public.mp_document_finalize(file_id uuid,verified_size bigint,verified_mime text,verified_hash text)
returns void language plpgsql security definer set search_path='' as $$
begin
 update public.mp_document_files d set state='ready' where d.id=file_id and d.state='pending'
  and d.size_bytes=verified_size and d.mime=verified_mime and d.sha256=verified_hash
  and exists(select 1 from public.members u where u.household_id=d.household_id and u.user_id=d.owner_id)
  and public.mp_document_links(d.household_id,d.owner_id,d.family,d.links)
  and exists(select 1 from storage.objects o where o.bucket_id='mp-home-documents' and o.name=d.object_path);
 if not found then raise exception 'Verification failed' using errcode='23514'; end if;
end $$;
revoke all on function public.mp_document_finalize(uuid,bigint,text,text) from public,anon,authenticated;
grant execute on function public.mp_document_finalize(uuid,bigint,text,text) to service_role;

-- Queue deletion by owner. A trusted worker deletes the Storage object first, then completes the queue item.
create or replace function public.mp_document_request_delete(file_id uuid)
returns void language plpgsql security definer set search_path='' as $$
begin
 update public.mp_document_files d set state='deleting'
 where d.id=file_id and d.owner_id=auth.uid()
  and exists(select 1 from public.members m where m.household_id=d.household_id and m.user_id=auth.uid());
 if not found then raise exception 'Document access denied' using errcode='42501'; end if;
end $$;
revoke all on function public.mp_document_request_delete(uuid) from public,anon,authenticated;
grant execute on function public.mp_document_request_delete(uuid) to authenticated;

create or replace function public.mp_document_finish_delete(file_id uuid)
returns void language sql security definer set search_path='' as $$
 delete from public.mp_document_files d where d.id=file_id and d.state='deleting'
  and not exists(select 1 from storage.objects o where o.bucket_id='mp-home-documents' and o.name=d.object_path)
$$;
revoke all on function public.mp_document_finish_delete(uuid) from public,anon,authenticated;
grant execute on function public.mp_document_finish_delete(uuid) to service_role;

commit;
