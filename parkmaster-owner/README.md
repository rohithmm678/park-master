# ParkMaster Owner (Lot Management Website)

Standalone Owner-facing parking management website for Vercel. All Supabase credentials stay hidden on the server side inside Vercel **Environment Variables** (or `.env` locally, gitignored) via `/api/parking.js`.

## Deployment
1. Use the same Supabase project configured with `supabase-setup.sql`.
2. Import this repo in Vercel with **Root Directory** = `parkmaster-owner` and **Framework Preset** = `Other`.
3. In Vercel **Project Settings → Environment Variables**, add the same:
   - `SUPABASE_URL`
   - `SUPABASE_KEY`
4. Deploy!
