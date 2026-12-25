-- Выполни весь SQL в Supabase: SQL Editor -> New query -> Run.
create table if not exists public.planner_data (
  user_id uuid primary key references auth.users(id) on delete cascade,
  subjects jsonb not null default '[]'::jsonb,
  events jsonb not null default '[]'::jsonb,
  settings jsonb not null default '{"bed":"23:30","wake":"08:00"}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.planner_data enable row level security;

drop policy if exists "Users can view own planner data" on public.planner_data;
create policy "Users can view own planner data"
on public.planner_data for select to authenticated
using (auth.uid() = user_id);

drop policy if exists "Users can insert own planner data" on public.planner_data;
create policy "Users can insert own planner data"
on public.planner_data for insert to authenticated
with check (auth.uid() = user_id);

drop policy if exists "Users can update own planner data" on public.planner_data;
create policy "Users can update own planner data"
on public.planner_data for update to authenticated
using (auth.uid() = user_id)
with check (auth.uid() = user_id);

-- Приватное хранилище файлов предметов.
insert into storage.buckets (id, name, public, file_size_limit)
values ('study-files', 'study-files', false, 52428800)
on conflict (id) do nothing;

drop policy if exists "Users can read own study files" on storage.objects;
create policy "Users can read own study files"
on storage.objects for select to authenticated
using (bucket_id = 'study-files' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "Users can upload own study files" on storage.objects;
create policy "Users can upload own study files"
on storage.objects for insert to authenticated
with check (bucket_id = 'study-files' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "Users can delete own study files" on storage.objects;
create policy "Users can delete own study files"
on storage.objects for delete to authenticated
using (bucket_id = 'study-files' and (storage.foldername(name))[1] = auth.uid()::text);

-- Включить Realtime для синхронизации изменений между устройствами.
do $$ begin
  alter publication supabase_realtime add table public.planner_data;
exception when duplicate_object then null;
when undefined_object then null;
end $$;
