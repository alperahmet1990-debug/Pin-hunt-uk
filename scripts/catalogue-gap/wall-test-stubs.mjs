// Stand-ins for Supabase storage, shared by the wall migration tests
// (profile-wall-123-124.test.mjs, walls-feed-125.test.mjs). Just enough of
// storage.buckets / storage.objects / storage.foldername for 123's private
// wall-photos bucket and its RLS policies, plus the 051/080
// list_account_storage_objects that 123 redefines.
export const STORAGE_STUBS = `
  create table storage.buckets (
    id text primary key, name text, public boolean default false,
    file_size_limit bigint, allowed_mime_types text[]);
  insert into storage.buckets (id) values ('pinhunt-staging-marker'), ('community-photos');
  create table storage.objects (
    id uuid primary key default gen_random_uuid(), bucket_id text not null, name text not null);
  alter table storage.objects enable row level security;
  create function storage.foldername(name text) returns text[] language sql immutable as $$
    select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
  grant usage on schema storage to authenticated;
  grant select, insert, delete on storage.objects to authenticated;
  create function public.list_account_storage_objects(p_user uuid)
    returns table (bucket_id text, name text) language sql as
    $$ select null::text, null::text where false $$;
`;
