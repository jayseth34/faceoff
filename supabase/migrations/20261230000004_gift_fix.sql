-- Supabase refuses updates without a "where" when they come from the website.
create or replace function public.ask_gift() returns void language plpgsql security definer set search_path = '' as $$
declare u uuid := private.need_user(); s record;
begin
  select * into s from private.settings for update;
  if s.gift is null or s.gifts_left < 1 then raise exception 'There are no gifts left right now.'; end if;
  if exists (select 1 from private.gifts where user_id = u and status = 'asked') then raise exception 'You already asked for a gift.'; end if;
  update private.profiles set points = points - s.gift_points where id = u and points >= s.gift_points;
  if not found then raise exception 'You need % points for this gift.', s.gift_points; end if;
  insert into private.gifts (user_id, gift, cost) values (u, s.gift, s.gift_points);
  update private.settings set gifts_left = gifts_left - 1 where id;
end $$;
create or replace function public.set_gift(p_name text, p_points int, p_left int) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.need_admin();
  if length(btrim(coalesce(p_name, ''))) > 60 then raise exception 'Use up to 60 letters for the gift.'; end if;
  if coalesce(p_points, 0) not between 10 and 100000 then raise exception 'Choose 10 to 100000 points.'; end if;
  if coalesce(p_left, -1) not between 0 and 1000 then raise exception 'Choose 0 to 1000 gifts.'; end if;
  update private.settings set gift = nullif(btrim(p_name), ''), gift_points = p_points, gifts_left = p_left where id;
end $$;
create or replace function public.answer_gift(p_id bigint, p_sent boolean) returns void language plpgsql security definer set search_path = '' as $$
declare g record;
begin
  perform private.need_admin();
  update private.gifts set status = case when p_sent then 'sent' else 'refused' end where id = p_id and status = 'asked' returning * into g;
  if g.id is null then raise exception 'Already answered.'; end if;
  if not p_sent then update private.profiles set points = points + g.cost where id = g.user_id; update private.settings set gifts_left = gifts_left + 1 where id; end if;
end $$;
