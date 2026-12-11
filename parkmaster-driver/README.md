# ParkMaster Driver (User Booking Website)

Standalone Driver-facing parking booking website for Vercel. All Supabase credentials stay hidden on the server side inside Vercel **Environment Variables** (or `.env` locally, gitignored) via `/api/parking.js`.

## Deployment
1. Run `supabase-setup.sql` once in Supabase **SQL Editor**.
2. Import this repo in Vercel with **Root Directory** = `parkmaster-driver` and **Framework Preset** = `Other`.
3. In Vercel **Project Settings → Environment Variables**, add:
   - `SUPABASE_URL`
   - `SUPABASE_KEY`
4. Deploy!
