-- Tables live in "private", which the website cannot reach. Everything goes
-- through the functions in "public", and each one checks who is asking.
create schema if not exists private;
revoke all on schema private from public;

create table private.settings (
  id boolean primary key default true check (id),
  tz text not null default 'Asia/Kolkata',       -- days change at midnight here
  max_bytes bigint not null default 800000000,   -- stop taking uploads past this
  max_file bigint not null default 20000000,
  keep_winner interval not null default '7 days',
  vote_points int not null default 1, right_points int not null default 5,
  gift text, gift_points int not null default 500, gifts_left int not null default 0  -- no gift until the owner sets one
);
insert into private.settings default values;

create table private.profiles (
  id uuid primary key references auth.users on delete cascade,
  name text not null, is_admin boolean not null default false, points int not null default 0, earned int not null default 0, created_at timestamptz not null default now()
);
create unique index on private.profiles (lower(name));

create table private.competitions (
  id bigint generated always as identity primary key,
  title text not null, kind text not null check (kind in ('photo', 'video')),
  status text not null default 'open' check (status in ('open', 'voting', 'done')),
  closes_at timestamptz not null, round int not null default 0, round_ends_at timestamptz,
  finished_at timestamptz, winner bigint, created_at timestamptz not null default now()
);
create table private.entries (
  id bigint generated always as identity primary key,
  competition bigint not null references private.competitions on delete cascade,
  user_id uuid references private.profiles on delete set null,
  title text not null, mime text not null, key text not null unique, bytes bigint not null default 0,
  status text not null default 'uploading' check (status in ('uploading', 'pending', 'live', 'out', 'winner', 'rejected', 'removed')),
  place text default 'pending' check (place in ('pending', 'live')),  -- where the file is; null = deleted
  created_at timestamptz not null default now(),
  unique (competition, user_id)
);
create table private.duels (
  id bigint generated always as identity primary key,
  competition bigint not null references private.competitions on delete cascade, round int not null,
  a bigint not null references private.entries on delete cascade, b bigint not null references private.entries on delete cascade,
  closed_at timestamptz, winner bigint, a_votes int not null default 0, b_votes int not null default 0
);
create index on private.duels (competition) where closed_at is null;
create table private.votes (
  duel bigint not null references private.duels on delete cascade,
  user_id uuid not null references private.profiles on delete cascade,
  pick bigint not null, created_at timestamptz not null default now(), primary key (duel, user_id)
);
create table private.reports (
  entry bigint not null references private.entries on delete cascade,
  user_id uuid not null references private.profiles on delete cascade,
  reason text not null, created_at timestamptz not null default now(), primary key (entry, user_id)
);
-- Gifts people asked for. Points come only from voting and can't be bought.
create table private.gifts (
  id bigint generated always as identity primary key, user_id uuid not null references private.profiles on delete cascade,
  gift text not null, cost int not null, status text not null default 'asked' check (status in ('asked', 'sent', 'refused')), created_at timestamptz not null default now()
);
create unique index on private.gifts (user_id) where status = 'asked';

-- Files waiting to be deleted from storage.
create table private.trash (id bigint generated always as identity primary key, bucket text not null, key text not null);

-- ---------- helpers ----------
create function private.need_user() returns uuid language plpgsql stable security definer set search_path = '' as $$
declare u uuid := auth.uid();
begin
  if u is null or not exists (select 1 from private.profiles where id = u) then raise exception 'Please sign in first.'; end if;
  return u;
end $$;
create function private.need_admin() returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from private.profiles where id = auth.uid() and is_admin) then raise exception 'Only the owner can do this.'; end if;
end $$;
create function private.midnight(days int) returns timestamptz language sql stable security definer set search_path = '' as $$
  select (date_trunc('day', now() at time zone tz) + make_interval(days => days)) at time zone tz from private.settings $$;
-- Voting always lasts at least 12 hours and ends at midnight.
create function private.round_end() returns timestamptz language sql stable security definer set search_path = '' as $$
  select case when private.midnight(1) - now() >= interval '12 hours' then private.midnight(1) else private.midnight(2) end $$;
create function private.bin(p_entry bigint) returns void language sql security definer set search_path = '' as $$
  insert into private.trash (bucket, key) select place, key from private.entries where id = p_entry and place is not null;
  update private.entries set place = null where id = p_entry $$;
create function private.pair(c bigint, r int) returns void language sql security definer set search_path = '' as $$
  insert into private.duels (competition, round, a, b)
  select c, r, a, b from (
    select id as a, lead(id) over (order by n) as b, n from (
      select id, row_number() over (order by random()) as n from private.entries where competition = c and status = 'live') s) p
  where n % 2 = 1 and b is not null $$;

create function private.new_user() returns trigger language plpgsql security definer set search_path = '' as $$
declare n text := btrim(coalesce(new.raw_user_meta_data ->> 'name', ''));
begin
  if n !~ '^[[:alnum:]_ .-]{2,20}$' then n := 'Player ' || substr(new.id::text, 1, 6); end if;
  if exists (select 1 from private.profiles where lower(name) = lower(n)) then n := left(n, 13) || ' ' || substr(new.id::text, 1, 6); end if;
  insert into private.profiles (id, name) values (new.id, n);
  return new;
end $$;
create trigger faceoff_new_user after insert on auth.users for each row execute function private.new_user();

-- ---------- the clock: moves every competition forward when its time is up ----------
create function public.tick() returns void language plpgsql security definer set search_path = '' as $$
declare c record; d record; e record; alive int; va int; vb int; a_ok boolean; b_ok boolean; w bigint;
begin
  for e in select id from private.entries where status = 'uploading' and created_at < now() - interval '1 hour' loop
    perform private.bin(e.id); delete from private.entries where id = e.id;
  end loop;
  for c in select * from private.competitions where status <> 'done' for update skip locked loop
    if c.status = 'open' and c.closes_at <= now() then
      -- Wait for the owner to check everything that was posted in time.
      if exists (select 1 from private.entries where competition = c.id and status in ('uploading', 'pending')) then continue; end if;
      select count(*) into alive from private.entries where competition = c.id and status = 'live';
      if alive < 2 then update private.competitions set closes_at = private.midnight(1) where id = c.id; continue; end if;
      perform private.pair(c.id, 1);
      update private.competitions set status = 'voting', round = 1, round_ends_at = private.round_end() where id = c.id;
    elsif c.status = 'voting' and c.round_ends_at <= now() then
      for d in select * from private.duels where competition = c.id and closed_at is null loop
        select count(*) filter (where pick = d.a), count(*) filter (where pick = d.b) into va, vb from private.votes where duel = d.id;
        select status = 'live' into a_ok from private.entries where id = d.a;
        select status = 'live' into b_ok from private.entries where id = d.b;
        -- A tie goes to whoever posted first.
        w := case when a_ok and b_ok then case when va > vb then d.a when vb > va then d.b else least(d.a, d.b) end when a_ok then d.a when b_ok then d.b end;
        update private.duels set closed_at = now(), winner = w, a_votes = va, b_votes = vb where id = d.id;
        if a_ok and b_ok then
          update private.profiles p set points = points + s.right_points, earned = earned + s.right_points from private.votes v, private.settings s where v.duel = d.id and v.pick = w and p.id = v.user_id;
          update private.entries set status = 'out' where id = case when w = d.a then d.b else d.a end;
          perform private.bin(case when w = d.a then d.b else d.a end);
        end if;
      end loop;
      select count(*) into alive from private.entries where competition = c.id and status = 'live';
      if alive < 2 then
        update private.entries set status = 'winner' where competition = c.id and status = 'live' returning id into w;
        update private.competitions set status = 'done', finished_at = now(), winner = case when alive = 1 then w end where id = c.id;
      else
        perform private.pair(c.id, c.round + 1);
        update private.competitions set round = c.round + 1, round_ends_at = private.round_end() where id = c.id;
      end if;
    end if;
  end loop;
  for e in select n.id from private.entries n join private.competitions k on k.id = n.competition, private.settings s
           where n.status = 'winner' and n.place is not null and k.finished_at < now() - s.keep_winner loop perform private.bin(e.id); end loop;
end $$;

-- ---------- what everyone sees ----------
create function private.card(p bigint) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', e.id, 'title', e.title, 'by', coalesce(p.name, 'Someone'), 'key', case when e.place = 'live' then e.key end)
  from private.entries e left join private.profiles p on p.id = e.user_id where e.id = $1 $$;

create function public.home() returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'me', (select jsonb_build_object('name', name, 'admin', is_admin, 'points', points, 'earned', earned,
      'asked', (select gift from private.gifts where user_id = p.id and status = 'asked'), 'last', (select jsonb_build_object('gift', gift, 'status', status) from private.gifts where user_id = p.id and status <> 'asked' order by id desc limit 1)) from private.profiles p where id = auth.uid()),
    'gift', (select jsonb_build_object('name', gift, 'points', gift_points) from private.settings where gift is not null and gifts_left > 0),
    'earn', (select jsonb_build_array(vote_points, right_points) from private.settings),
    'duels', (select coalesce(jsonb_agg(x.j order by x.voted, x.id), '[]') from (
      select d.id, v.pick is not null as voted, jsonb_build_object(
        'id', d.id, 'competition', c.title, 'kind', c.kind, 'round', c.round, 'ends', c.round_ends_at,
        'final', (select count(*) = 2 from private.entries where competition = c.id and status = 'live'),
        'a', private.card(d.a), 'b', private.card(d.b), 'pick', v.pick, 'own', o.own,
        'votes', case when v.pick is not null or o.own then (select jsonb_build_array(count(*) filter (where pick = d.a), count(*) filter (where pick = d.b)) from private.votes where duel = d.id) end) as j
      from private.duels d join private.competitions c on c.id = d.competition
      left join private.votes v on v.duel = d.id and v.user_id = auth.uid()
      cross join lateral (select exists (select 1 from private.entries where id in (d.a, d.b) and user_id = auth.uid()) as own) o
      where d.closed_at is null and c.round_ends_at > now() and not exists (select 1 from private.entries where id in (d.a, d.b) and status <> 'live')
      order by v.pick is not null, random() limit 40) x),
    'open', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'title', c.title, 'kind', c.kind, 'closes', c.closes_at,
        'entries', (select count(*) from private.entries where competition = c.id and status = 'live'),
        'mine', (select jsonb_build_object('title', title, 'status', status) from private.entries where competition = c.id and user_id = auth.uid())) order by c.closes_at, c.id), '[]')
      from private.competitions c where c.status = 'open'),
    'winners', (select coalesce(jsonb_agg(j), '[]') from (select jsonb_build_object('title', title, 'kind', kind, 'when', finished_at, 'rounds', round, 'winner', private.card(winner)) as j
      from private.competitions where status = 'done' and winner is not null order by finished_at desc limit 20) x),
    'recent', (select coalesce(jsonb_agg(j), '[]') from (select jsonb_build_object('competition', c.title, 'a', private.card(d.a), 'b', private.card(d.b), 'winner', d.winner, 'votes', jsonb_build_array(d.a_votes, d.b_votes)) as j
      from private.duels d join private.competitions c on c.id = d.competition where d.closed_at > now() - interval '36 hours' and d.winner is not null order by d.closed_at desc, d.id limit 20) x)) $$;

-- ---------- signed-in people ----------
create function public.vote(p_duel bigint, p_pick bigint) returns jsonb language plpgsql security definer set search_path = '' as $$
declare u uuid := private.need_user(); d record;
begin
  select x.* into d from private.duels x join private.competitions c on c.id = x.competition where x.id = p_duel and x.closed_at is null and c.round_ends_at > now();
  if d is null then raise exception 'This face-off has ended.'; end if;
  if p_pick is distinct from d.a and p_pick is distinct from d.b then raise exception 'Pick one of the two.'; end if;
  if exists (select 1 from private.entries where id in (d.a, d.b) and user_id = u) then raise exception 'You can''t vote in your own face-off.'; end if;
  insert into private.votes (duel, user_id, pick) values (p_duel, u, p_pick) on conflict do nothing;
  if not found then raise exception 'You already voted here.'; end if;
  update private.profiles set points = points + s.vote_points, earned = earned + s.vote_points from private.settings s where private.profiles.id = u;
  return (select jsonb_build_array(count(*) filter (where pick = d.a), count(*) filter (where pick = d.b)) from private.votes where duel = p_duel);
end $$;

create function public.ask_gift() returns void language plpgsql security definer set search_path = '' as $$
declare u uuid := private.need_user(); s record;
begin
  select * into s from private.settings for update;
  if s.gift is null or s.gifts_left < 1 then raise exception 'There are no gifts left right now.'; end if;
  if exists (select 1 from private.gifts where user_id = u and status = 'asked') then raise exception 'You already asked for a gift.'; end if;
  update private.profiles set points = points - s.gift_points where id = u and points >= s.gift_points;
  if not found then raise exception 'You need % points for this gift.', s.gift_points; end if;
  insert into private.gifts (user_id, gift, cost) values (u, s.gift, s.gift_points);
  update private.settings set gifts_left = gifts_left - 1;
end $$;

create function public.report(p_entry bigint, p_reason text) returns void language plpgsql security definer set search_path = '' as $$
declare u uuid := private.need_user();
begin
  if not exists (select 1 from private.entries where id = p_entry and status in ('live', 'winner')) then raise exception 'That post is already gone.'; end if;
  insert into private.reports values (p_entry, u, left(btrim(coalesce(p_reason, '')), 200)) on conflict do nothing;
end $$;

create function public.begin_entry(p_competition bigint, p_title text, p_mime text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare u uuid := private.need_user(); c record; old record; s record; n record; t text := btrim(coalesce(p_title, '')); ext text;
begin
  select * into s from private.settings;
  select * into c from private.competitions where id = p_competition and status = 'open' and closes_at > now();
  if c is null then raise exception 'This competition is closed.'; end if;
  if length(t) not between 2 and 40 then raise exception 'Give it a title of 2 to 40 letters.'; end if;
  ext := case p_mime when 'image/jpeg' then 'jpg' when 'video/mp4' then 'mp4' when 'video/webm' then 'webm' end;
  if ext is null or (c.kind = 'photo') <> (ext = 'jpg') then raise exception 'This competition needs a %.', c.kind; end if;
  if (select coalesce(sum(bytes), 0) from private.entries where place is not null) > s.max_bytes then raise exception 'We are full right now. Please try again tomorrow.'; end if;
  select * into old from private.entries where competition = c.id and user_id = u;
  if old.status in ('uploading', 'rejected') then perform private.bin(old.id); delete from private.entries where id = old.id;
  elsif old.id is not null then raise exception 'You already posted in this one.'; end if;
  insert into private.entries (competition, user_id, title, mime, key) values (c.id, u, t, p_mime, gen_random_uuid() || '.' || ext) returning * into n;
  return jsonb_build_object('id', n.id, 'key', n.key);
end $$;
create function public.my_upload(p_entry bigint) returns text language plpgsql security definer set search_path = '' as $$
declare k text;
begin
  select key into k from private.entries where id = p_entry and user_id = private.need_user() and status = 'uploading';
  if k is null then raise exception 'That upload was not found.'; end if;
  return k;
end $$;
-- Only our own server may call this, after it has measured the file.
create function public.finish_entry(p_entry bigint, p_bytes bigint) returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_bytes > 0 and p_bytes <= (select max_file from private.settings) then
    update private.entries set status = 'pending', bytes = p_bytes where id = p_entry and status = 'uploading'; return found;
  end if;
  perform private.bin(p_entry); delete from private.entries where id = p_entry and status = 'uploading'; return false;
end $$;

create function public.delete_me() returns void language plpgsql security definer set search_path = '' as $$
declare u uuid := private.need_user(); e record;
begin
  for e in select id, status from private.entries where user_id = u loop
    perform private.bin(e.id);
    if e.status in ('uploading', 'pending', 'rejected') then delete from private.entries where id = e.id;
    else update private.entries set title = 'Deleted post', status = case when status = 'live' then 'removed' else status end where id = e.id; end if;
  end loop;
  delete from auth.users where id = u;
end $$;

-- ---------- the owner ----------
create function public.admin_queue() returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.need_admin();
  return jsonb_build_object(
    'pending', (select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'title', e.title, 'by', coalesce(p.name, 'Someone'), 'key', e.key, 'kind', c.kind, 'competition', c.title) order by e.created_at), '[]')
      from private.entries e join private.competitions c on c.id = e.competition left join private.profiles p on p.id = e.user_id where e.status = 'pending'),
    'reports', (select coalesce(jsonb_agg(private.card(e.id) || jsonb_build_object('kind', c.kind, 'reasons', r.reasons)), '[]')
      from (select entry, jsonb_agg(reason) as reasons from private.reports group by entry) r join private.entries e on e.id = r.entry and e.status in ('live', 'winner') join private.competitions c on c.id = e.competition),
    'competitions', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'title', title, 'kind', kind, 'status', status, 'round', round, 'ends', coalesce(round_ends_at, closes_at),
        'live', (select count(*) from private.entries where competition = c.id and status = 'live')) order by id desc), '[]') from private.competitions c where status <> 'done'),
    'gifts', (select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'gift', g.gift, 'by', p.name, 'email', u.email, 'since', p.created_at, 'votes', (select count(*) from private.votes where user_id = p.id)) order by g.id), '[]')
      from private.gifts g join private.profiles p on p.id = g.user_id join auth.users u on u.id = p.id where g.status = 'asked'),
    'gift', (select jsonb_build_object('name', coalesce(gift, ''), 'points', gift_points, 'left', gifts_left) from private.settings),
    'used', (select coalesce(sum(bytes), 0) from private.entries where place is not null), 'max', (select max_bytes from private.settings));
end $$;
create function public.admin_pending_key(p_entry bigint) returns text language plpgsql stable security definer set search_path = '' as $$
begin perform private.need_admin(); return (select key from private.entries where id = p_entry and status = 'pending'); end $$;
create function public.review(p_entry bigint, p_ok boolean) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.need_admin();
  if not exists (select 1 from private.entries where id = p_entry and status = 'pending') then raise exception 'Already checked.'; end if;
  perform private.bin(p_entry); -- the private copy goes either way
  update private.entries set status = case when p_ok then 'live' else 'rejected' end, place = case when p_ok then 'live' end where id = p_entry;
end $$;
create function public.resolve_report(p_entry bigint, p_remove boolean) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.need_admin();
  if p_remove then
    perform private.bin(p_entry); update private.entries set status = 'removed' where id = p_entry;
    update private.competitions set winner = null where winner = p_entry;
  end if;
  delete from private.reports where entry = p_entry;
end $$;
create function public.create_competition(p_title text, p_kind text, p_days int) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.need_admin();
  if length(btrim(coalesce(p_title, ''))) not between 3 and 50 then raise exception 'Give it a title of 3 to 50 letters.'; end if;
  if coalesce(p_days, 0) not between 1 and 14 then raise exception 'Posting can stay open for 1 to 14 days.'; end if;
  insert into private.competitions (title, kind, closes_at) values (btrim(p_title), p_kind, private.midnight(p_days));
end $$;
create function public.cancel_competition(p_id bigint) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.need_admin(); perform private.bin(id) from private.entries where competition = p_id; delete from private.competitions where id = p_id;
end $$;
-- Ends posting, or today's voting, straight away.
create function public.end_now(p_id bigint) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.need_admin();
  if exists (select 1 from private.entries where competition = p_id and status in ('uploading', 'pending')) then raise exception 'Check the waiting posts first.'; end if;
  if (select count(*) from private.entries where competition = p_id and status = 'live') < 2 and exists (select 1 from private.competitions where id = p_id and status = 'open') then raise exception 'It needs at least 2 approved posts.'; end if;
  update private.competitions set closes_at = least(closes_at, now()), round_ends_at = least(round_ends_at, now()) where id = p_id and status <> 'done';
  perform public.tick();
end $$;

create function public.set_gift(p_name text, p_points int, p_left int) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.need_admin();
  if length(btrim(coalesce(p_name, ''))) > 60 then raise exception 'Use up to 60 letters for the gift.'; end if;
  if coalesce(p_points, 0) not between 10 and 100000 then raise exception 'Choose 10 to 100000 points.'; end if;
  if coalesce(p_left, -1) not between 0 and 1000 then raise exception 'Choose 0 to 1000 gifts.'; end if;
  update private.settings set gift = nullif(btrim(p_name), ''), gift_points = p_points, gifts_left = p_left;
end $$;
-- Refusing gives the points back.
create function public.answer_gift(p_id bigint, p_sent boolean) returns void language plpgsql security definer set search_path = '' as $$
declare g record;
begin
  perform private.need_admin();
  update private.gifts set status = case when p_sent then 'sent' else 'refused' end where id = p_id and status = 'asked' returning * into g;
  if g.id is null then raise exception 'Already answered.'; end if;
  if not p_sent then update private.profiles set points = points + g.cost where id = g.user_id; update private.settings set gifts_left = gifts_left + 1; end if;
end $$;

create function public.get_trash() returns jsonb language sql security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'bucket', bucket, 'key', key)), '[]') from (select * from private.trash order by id limit 100) t $$;
create function public.clear_trash(p_ids bigint[]) returns void language sql security definer set search_path = '' as $$ delete from private.trash where id = any (p_ids) $$;

revoke execute on all functions in schema public from public, anon, authenticated;
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function public.home() to anon, authenticated;
grant execute on function public.vote(bigint, bigint), public.report(bigint, text), public.begin_entry(bigint, text, text), public.my_upload(bigint), public.delete_me(), public.ask_gift(), public.set_gift(text, int, int), public.answer_gift(bigint, boolean),
  public.admin_queue(), public.admin_pending_key(bigint), public.review(bigint, boolean), public.resolve_report(bigint, boolean),
  public.create_competition(text, text, int), public.cancel_competition(bigint), public.end_now(bigint) to authenticated;
grant execute on function public.tick(), public.finish_entry(bigint, bigint), public.get_trash(), public.clear_trash(bigint[]) to service_role;
