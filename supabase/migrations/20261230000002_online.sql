-- Only for the real Supabase project: file storage and the clock.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('pending', 'pending', false, 20000000, array['image/jpeg', 'video/mp4', 'video/webm']),
  ('live', 'live', true, 20000000, array['image/jpeg', 'video/mp4', 'video/webm']);
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.schedule('faceoff-tick', '*/5 * * * *', 'select public.tick()');
select cron.schedule('faceoff-cleanup', '2-59/10 * * * *', $$ select net.http_post(
  url := 'https://ufltvaohnfgnidxsvkjp.supabase.co/functions/v1/media', body := '{"do":"cleanup"}'::jsonb, headers := '{"content-type":"application/json"}'::jsonb) $$);
