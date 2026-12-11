# ParkMaster — Live Multi-User Parking System

This repository contains **two separate websites** linked together via **Supabase**, with **all API keys and database URLs kept private on the server side** (never exposed in browser code or committed to Git):

1. **`parkmaster-driver/`** — Driver Booking Website (`/api/parking.js` serverless proxy + `index.html`)
2. **`parkmaster-owner/`** — Owner Management Website (`/api/parking.js` serverless proxy + `index.html`)

---

## Step 1: Set Up Supabase (Once)
1. Open your Supabase project → **SQL Editor**, paste and run `parkmaster-driver/supabase-setup.sql`.
2. Copy your **Project URL** and **Publishable/Anon key** from **Project Settings → API Keys**.
3. For local testing only, place them in `.env` (already gitignored — see `.env.example`).

---

## Step 2: Deploy Two Separate Websites in Vercel (Keys Stay Hidden)
Import `rohithmm678/park-master` **twice** in Vercel:

### Website 1 — Driver App
- **Project Name:** `parkmaster-driver`
- **Root Directory:** `parkmaster-driver`
- **Framework Preset:** `Other`
- **Environment Variables:**
  - `SUPABASE_URL` = your Supabase URL
  - `SUPABASE_KEY` = your Supabase key

### Website 2 — Owner App
- **Project Name:** `parkmaster-owner`
- **Root Directory:** `parkmaster-owner`
- **Framework Preset:** `Other`
- **Environment Variables:**
  - `SUPABASE_URL` = the same Supabase URL
  - `SUPABASE_KEY` = the same Supabase key
