-- People, friends, messages and call setup for World Map Explorer.
-- Run once in the Supabase dashboard: SQL Editor → New query → paste this file → Run.
-- Safe to run again (it only creates what is missing).
--
-- Every table has row-level security: signed-in users can search names, and see only their own
-- friendships, messages and call signals. Messages and calls are only possible between friends.

-- ---------- profiles: the public name people search for ----------
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null unique check (username ~ '^[a-z0-9_]{3,20}$'),
  display_name text not null check (char_length(display_name) between 1 and 40),
  created_at timestamptz not null default now()
);
alter table public.profiles enable row level security;
drop policy if exists "profiles: signed-in users can read" on public.profiles;
create policy "profiles: signed-in users can read" on public.profiles
  for select to authenticated using (true);
drop policy if exists "profiles: create own" on public.profiles;
create policy "profiles: create own" on public.profiles
  for insert to authenticated with check (id = auth.uid());
drop policy if exists "profiles: update own" on public.profiles;
create policy "profiles: update own" on public.profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

-- ---------- friendships: a request, then accepted ----------
create table if not exists public.friendships (
  requester uuid not null references public.profiles (id) on delete cascade,
  addressee uuid not null references public.profiles (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted')),
  created_at timestamptz not null default now(),
  primary key (requester, addressee),
  check (requester <> addressee)
);
-- One friendship per pair, whichever way round it was asked.
create unique index if not exists friendships_pair
  on public.friendships (least(requester, addressee), greatest(requester, addressee));
alter table public.friendships enable row level security;
drop policy if exists "friendships: see own" on public.friendships;
create policy "friendships: see own" on public.friendships
  for select to authenticated using (auth.uid() in (requester, addressee));
drop policy if exists "friendships: ask" on public.friendships;
create policy "friendships: ask" on public.friendships
  for insert to authenticated with check (requester = auth.uid() and status = 'pending');
drop policy if exists "friendships: accept" on public.friendships;
create policy "friendships: accept" on public.friendships
  for update to authenticated using (addressee = auth.uid()) with check (addressee = auth.uid() and status = 'accepted');
drop policy if exists "friendships: remove, decline or cancel" on public.friendships;
create policy "friendships: remove, decline or cancel" on public.friendships
  for delete to authenticated using (auth.uid() in (requester, addressee));

-- Whether two people are friends (used by the rules below; runs with the table owner's rights so
-- the check itself isn't limited by row-level security).
create or replace function public.are_friends(a uuid, b uuid) returns boolean
  language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.friendships
    where status = 'accepted' and ((requester = a and addressee = b) or (requester = b and addressee = a)));
$$;
revoke all on function public.are_friends(uuid, uuid) from public;
grant execute on function public.are_friends(uuid, uuid) to authenticated;

-- ---------- messages between friends ----------
create table if not exists public.messages (
  id bigint generated always as identity primary key,
  sender uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  recipient uuid not null references public.profiles (id) on delete cascade,
  body text not null check (char_length(body) between 1 and 4000),
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index if not exists messages_pair on public.messages (least(sender, recipient), greatest(sender, recipient), created_at desc);
create index if not exists messages_unread on public.messages (recipient) where read_at is null;
alter table public.messages enable row level security;
drop policy if exists "messages: see own" on public.messages;
create policy "messages: see own" on public.messages
  for select to authenticated using (auth.uid() in (sender, recipient));
drop policy if exists "messages: send to friends" on public.messages;
create policy "messages: send to friends" on public.messages
  for insert to authenticated with check (sender = auth.uid() and public.are_friends(sender, recipient));
drop policy if exists "messages: mark read" on public.messages;
create policy "messages: mark read" on public.messages
  for update to authenticated using (recipient = auth.uid()) with check (recipient = auth.uid());
-- Only the read time can be changed, nothing else in a message.
revoke update on public.messages from authenticated;
grant update (read_at) on public.messages to authenticated;

-- ---------- call signals: how two browsers set up a voice or video call ----------
-- Short-lived: each side deletes what it has handled; nothing of the call itself is stored.
create table if not exists public.signals (
  id bigint generated always as identity primary key,
  sender uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  recipient uuid not null references public.profiles (id) on delete cascade,
  call_id uuid not null,
  kind text not null,
  payload jsonb,
  created_at timestamptz not null default now()
);
create index if not exists signals_recipient on public.signals (recipient, created_at);
-- Call setup, plus invitations to see someone's view ("Share my view").
alter table public.signals drop constraint if exists signals_kind_check;
alter table public.signals add constraint signals_kind_check check (kind in (
  'offer', 'answer', 'candidate', 'decline', 'hangup', 'busy', 'view-invite', 'view-accept', 'view-decline', 'view-end'));
alter table public.signals enable row level security;
drop policy if exists "signals: see own" on public.signals;
create policy "signals: see own" on public.signals
  for select to authenticated using (auth.uid() in (sender, recipient));
drop policy if exists "signals: send to friends" on public.signals;
create policy "signals: send to friends" on public.signals
  for insert to authenticated with check (sender = auth.uid() and public.are_friends(sender, recipient));
drop policy if exists "signals: clean up own" on public.signals;
create policy "signals: clean up own" on public.signals
  for delete to authenticated using (auth.uid() in (sender, recipient));

-- ---------- table access for signed-in users ----------
-- Newer Supabase projects don't open new tables to the website's roles automatically. Signed-in
-- users get exactly what the rules above allow; signed-out visitors get nothing.
grant usage on schema public to authenticated;
grant select, insert, update on public.profiles to authenticated;
grant select, insert, update, delete on public.friendships to authenticated;
grant select, insert on public.messages to authenticated;
grant update (read_at) on public.messages to authenticated;
grant select, insert, delete on public.signals to authenticated;

-- ---------- live updates ----------
-- New messages, friend requests and call signals reach the other person's browser straight away.
do $$
declare t text;
begin
  foreach t in array array['messages', 'friendships', 'signals'] loop
    if not exists (select 1 from pg_publication_tables
                   where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
