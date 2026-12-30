-- New rules: many people post, only the owner sees the posts and picks two,
-- everyone votes on those two, and only the owner sees votes until time is up.
alter table private.entries drop constraint entries_status_check;
alter table private.entries add constraint entries_status_check check (status in ('uploading', 'pending', 'live', 'out', 'winner', 'rejected', 'removed', 'unpicked'));

drop function public.review(bigint, boolean);
create or replace function public.reject(p_entry bigint) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.need_admin();
  if not exists (select 1 from private.entries where id = p_entry and status = 'pending') then raise exception 'That post is already gone.'; end if;
  perform private.bin(p_entry); update private.entries set status = 'rejected' where id = p_entry;
end $$;

-- Starts the voting. The two files have already been copied to the public place.
create function public.pick_two(p_competition bigint, p_a bigint, p_b bigint, p_days int) returns void language plpgsql security definer set search_path = '' as $$
declare e record;
begin
  perform private.need_admin();
  perform 1 from private.competitions where id = p_competition and status = 'open' for update;
  if not found then raise exception 'Voting has already started.'; end if;
  if coalesce(p_days, 0) not between 1 and 14 then raise exception 'Voting can last 1 to 14 days.'; end if;
  if p_a = p_b or (select count(*) from private.entries where competition = p_competition and id in (p_a, p_b) and status = 'pending') <> 2 then raise exception 'Pick two posts.'; end if;
  for e in select id from private.entries where competition = p_competition and status in ('uploading', 'pending') loop
    perform private.bin(e.id); -- the private copy goes for everyone
    if e.id in (p_a, p_b) then update private.entries set status = 'live', place = 'live' where id = e.id;
    else update private.entries set status = 'unpicked' where id = e.id; end if;
  end loop;
  insert into private.duels (competition, round, a, b) values (p_competition, 1, p_a, p_b);
  update private.competitions set status = 'voting', round = 1, closes_at = least(closes_at, now()),
    round_ends_at = case when p_days = 1 then private.round_end() else private.midnight(p_days) end where id = p_competition;
end $$;

create or replace function public.tick() returns void language plpgsql security definer set search_path = '' as $$
declare c record; d record; e record; va int; vb int; a_ok boolean; b_ok boolean; w bigint;
begin
  for e in select id from private.entries where status = 'uploading' and created_at < now() - interval '1 hour' loop
    perform private.bin(e.id); delete from private.entries where id = e.id;
  end loop;
  for c in select * from private.competitions where status <> 'done' for update skip locked loop
    if c.status = 'open' and c.closes_at <= now() then
      -- Too few posts: one more day. Otherwise wait for the owner to pick two.
      if (select count(*) from private.entries where competition = c.id and status in ('uploading', 'pending')) < 2 then
        update private.competitions set closes_at = private.midnight(1) where id = c.id; end if;
    elsif c.status = 'voting' and c.round_ends_at <= now() then
      w := null;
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
      update private.entries set status = 'winner' where id = w;
      update private.competitions set status = 'done', finished_at = now(), winner = w where id = c.id;
    end if;
  end loop;
  for e in select n.id from private.entries n join private.competitions k on k.id = n.competition, private.settings s
           where n.status = 'winner' and n.place is not null and k.finished_at < now() - s.keep_winner loop perform private.bin(e.id); end loop;
end $$;

-- No vote numbers in here until a face-off has ended.
create or replace function public.home() returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'me', (select jsonb_build_object('name', name, 'admin', is_admin, 'points', points, 'earned', earned,
      'asked', (select gift from private.gifts where user_id = p.id and status = 'asked'), 'last', (select jsonb_build_object('gift', gift, 'status', status) from private.gifts where user_id = p.id and status <> 'asked' order by id desc limit 1)) from private.profiles p where id = auth.uid()),
    'gift', (select jsonb_build_object('name', gift, 'points', gift_points) from private.settings where gift is not null and gifts_left > 0),
    'earn', (select jsonb_build_array(vote_points, right_points) from private.settings),
    'duels', (select coalesce(jsonb_agg(x.j order by x.ends, x.id), '[]') from (
      select d.id, c.round_ends_at as ends, jsonb_build_object('id', d.id, 'competition', c.title, 'kind', c.kind, 'ends', c.round_ends_at, 'a', private.card(d.a), 'b', private.card(d.b),
        'pick', (select pick from private.votes where duel = d.id and user_id = auth.uid()),
        'own', exists (select 1 from private.entries where id in (d.a, d.b) and user_id = auth.uid())) as j
      from private.duels d join private.competitions c on c.id = d.competition
      where d.closed_at is null and c.round_ends_at > now() and not exists (select 1 from private.entries where id in (d.a, d.b) and status <> 'live')
      order by c.round_ends_at, d.id limit 40) x),
    'open', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'title', c.title, 'kind', c.kind, 'closes', c.closes_at, 'closed', c.closes_at <= now(),
        'entries', (select count(*) from private.entries where competition = c.id and status = 'pending'),
        'mine', (select jsonb_build_object('title', title, 'status', status) from private.entries where competition = c.id and user_id = auth.uid())) order by c.closes_at, c.id), '[]')
      from private.competitions c where c.status = 'open'),
    'posts', (select coalesce(jsonb_agg(j), '[]') from (select jsonb_build_object('title', e.title, 'status', e.status, 'competition', c.title) as j
      from private.entries e join private.competitions c on c.id = e.competition where e.user_id = auth.uid() and c.status <> 'open' order by e.id desc limit 10) x),
    'winners', (select coalesce(jsonb_agg(j), '[]') from (select jsonb_build_object('title', c.title, 'kind', c.kind, 'when', c.finished_at, 'winner', private.card(c.winner),
        'loser', private.card(case when d.winner = d.a then d.b else d.a end), 'votes', case when d.winner = d.a then jsonb_build_array(d.a_votes, d.b_votes) else jsonb_build_array(d.b_votes, d.a_votes) end) as j
      from private.competitions c join lateral (select * from private.duels where competition = c.id order by round desc limit 1) d on true
      where c.status = 'done' and c.winner is not null order by c.finished_at desc limit 20) x)) $$;

drop function public.vote(bigint, bigint);
create function public.vote(p_duel bigint, p_pick bigint) returns void language plpgsql security definer set search_path = '' as $$
declare u uuid := private.need_user(); d record;
begin
  select x.* into d from private.duels x join private.competitions c on c.id = x.competition where x.id = p_duel and x.closed_at is null and c.round_ends_at > now();
  if d is null then raise exception 'This face-off has ended.'; end if;
  if p_pick is distinct from d.a and p_pick is distinct from d.b then raise exception 'Pick one of the two.'; end if;
  if exists (select 1 from private.entries where id in (d.a, d.b) and user_id = u) then raise exception 'You can''t vote in your own face-off.'; end if;
  insert into private.votes (duel, user_id, pick) values (p_duel, u, p_pick) on conflict do nothing;
  if not found then raise exception 'You already voted here.'; end if;
  update private.profiles set points = points + s.vote_points, earned = earned + s.vote_points from private.settings s where private.profiles.id = u;
end $$;

create or replace function public.admin_queue() returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.need_admin();
  return jsonb_build_object(
    'competitions', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'title', c.title, 'kind', c.kind, 'status', c.status, 'ends', coalesce(c.round_ends_at, c.closes_at), 'closed', c.closes_at <= now(),
        'posts', (select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'title', e.title, 'by', coalesce(p.name, 'Someone'), 'key', e.key) order by e.id), '[]')
          from private.entries e left join private.profiles p on p.id = e.user_id where e.competition = c.id and e.status = 'pending'),
        'duel', (select jsonb_build_object('a', private.card(d.a), 'b', private.card(d.b), 'votes', (select jsonb_build_array(count(*) filter (where pick = d.a), count(*) filter (where pick = d.b)) from private.votes where duel = d.id))
          from private.duels d where d.competition = c.id and d.closed_at is null limit 1)) order by c.closes_at, c.id), '[]') from private.competitions c where c.status <> 'done'),
    'reports', (select coalesce(jsonb_agg(private.card(e.id) || jsonb_build_object('kind', c.kind, 'reasons', r.reasons)), '[]')
      from (select entry, jsonb_agg(reason) as reasons from private.reports group by entry) r join private.entries e on e.id = r.entry and e.status in ('live', 'winner') join private.competitions c on c.id = e.competition),
    'gifts', (select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'gift', g.gift, 'by', p.name, 'email', u.email, 'since', p.created_at, 'votes', (select count(*) from private.votes where user_id = p.id)) order by g.id), '[]')
      from private.gifts g join private.profiles p on p.id = g.user_id join auth.users u on u.id = p.id where g.status = 'asked'),
    'gift', (select jsonb_build_object('name', coalesce(gift, ''), 'points', gift_points, 'left', gifts_left) from private.settings),
    'used', (select coalesce(sum(bytes), 0) from private.entries where place is not null), 'max', (select max_bytes from private.settings));
end $$;

create or replace function public.end_now(p_id bigint) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.need_admin();
  update private.competitions set round_ends_at = least(round_ends_at, now()) where id = p_id and status = 'voting';
  if not found then raise exception 'Voting has not started yet.'; end if;
  perform public.tick();
end $$;
drop function private.pair(bigint, int);

create or replace function public.delete_me() returns void language plpgsql security definer set search_path = '' as $$
declare u uuid := private.need_user(); e record;
begin
  for e in select id, status from private.entries where user_id = u loop
    perform private.bin(e.id);
    if e.status in ('uploading', 'pending', 'rejected', 'unpicked') then delete from private.entries where id = e.id;
    else update private.entries set title = 'Deleted post', status = case when status = 'live' then 'removed' else status end where id = e.id; end if;
  end loop;
  delete from auth.users where id = u;
end $$;

revoke execute on function public.reject(bigint), public.pick_two(bigint, bigint, bigint, int), public.vote(bigint, bigint) from public, anon, authenticated;
grant execute on function public.reject(bigint), public.pick_two(bigint, bigint, bigint, int), public.vote(bigint, bigint) to authenticated;
