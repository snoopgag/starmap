# Profiles and accounts

Starmap profiles hold a person's bookmarks, observing log, "observed" marks, study
programme progress, quiz scores, custom lists and home location.

## Local profiles (always on)

Profiles live in the browser (`localStorage`, key `starmap.profiles.v1`). Several people can
share one device: each profile can have an optional 4+ digit PIN (stored only as a SHA-256
hash; it keeps housemates out, it is not real security). Profiles can be exported to a JSON
file and imported on another device, and any view can be shared as a short `sm1:` code.

## Cloud accounts (optional, Supabase)

To let people sign in with email and password and get the same profile on every device:

1. Create a free project at <https://supabase.com>.
2. In the SQL editor, run:

```sql
create table if not exists public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  data        jsonb not null default '{}'::jsonb,
  updated_at  timestamptz not null default now()
);

alter table public.profiles enable row level security;

-- each signed-in user can read and write only their own row
create policy "own profile: select" on public.profiles
  for select using (auth.uid() = id);
create policy "own profile: insert" on public.profiles
  for insert with check (auth.uid() = id);
create policy "own profile: update" on public.profiles
  for update using (auth.uid() = id) with check (auth.uid() = id);
create policy "own profile: delete" on public.profiles
  for delete using (auth.uid() = id);
```

3. Under *Authentication → URL configuration*, add the site's address as the Site URL.
4. Copy the project URL and the **anon** public key (*Project settings → API*) into
   `web/js/config.js`:

```js
supabase: { url: 'https://YOUR-PROJECT.supabase.co', anonKey: 'eyJ...' },
```

The anon key is designed to be public; row-level security above is what protects the data.
Never put the `service_role` key in the site.

When configured, the profile panel shows *Sign in / Create account*. A signed-in profile
syncs to the `profiles` row on every change (debounced) and is restored on any device.
