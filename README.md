# Faceoff

Many people post a photo or a video. The owner picks the top two. Everyone votes until the timer ends, and only the owner sees votes before then. Voters earn points towards gifts.

- `npm start`: practice version with sample posts, http://localhost:4400
- `npm start -- --online`: the same screens with the real Supabase project, http://localhost:4401
- `npm test`: tests of all the rules
- `supabase/migrations`: the rules and database. `supabase/functions/media`: files. It uses Cloudflare R2 once `R2_ACCOUNT`, `R2_KEY_ID`, `R2_SECRET` and `R2_PUBLIC` are set as function secrets, and Supabase storage until then.
