# Faceoff

Live: https://jayseth34.github.io/faceoff/

Many people post a photo or a video. The owner picks the top two. Everyone votes until the timer ends, and only the owner sees votes before then. Voters earn points towards gifts.

- `npm start`: practice version with sample posts, http://localhost:4400
- `npm start -- --online`: the same screens with the real Supabase project, http://localhost:4401
- `npm test`: tests of all the rules
- `supabase/migrations`: the rules and database. `supabase/functions/media`: files. Private posts stay in Supabase storage. The two picked posts go to ImageKit once `IMAGEKIT_PRIVATE_KEY` and `IMAGEKIT_URL` are set as function secrets.
