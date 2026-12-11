const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const COOKIE_NAME = 'pm_owner_session';
const SESSION_MAX_AGE_SEC = 60 * 60 * 24 * 7; // 7 days

function getEnvConfig() {
  let url = process.env.SUPABASE_URL || '';
  let key = process.env.SUPABASE_KEY || process.env.SUPABASE_ANON_KEY || '';
  let ownerPin = process.env.OWNER_PIN || '';
  let sessionSecret = process.env.SESSION_SECRET || '';

  if (!url || !key || !ownerPin || !sessionSecret) {
    const envPath = path.join(__dirname, '..', '.env');
    if (fs.existsSync(envPath)) {
      const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eq = trimmed.indexOf('=');
        if (eq === -1) continue;
        const k = trimmed.slice(0, eq).trim();
        const v = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
        if (k === 'SUPABASE_URL' && !url) url = v;
        if ((k === 'SUPABASE_KEY' || k === 'SUPABASE_ANON_KEY') && !key) key = v;
        if (k === 'OWNER_PIN' && !ownerPin) ownerPin = v;
        if (k === 'SESSION_SECRET' && !sessionSecret) sessionSecret = v;
      }
    }
  }

  return {
    url: url.replace(/\/+$/, ''),
    key,
    ownerPin,
    sessionSecret
  };
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest();
}

function safeEqualString(a, b) {
  return crypto.timingSafeEqual(sha256(a), sha256(b));
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

function createSessionToken(secret) {
  const payload = Buffer.from(JSON.stringify({
    role: 'owner',
    exp: Date.now() + SESSION_MAX_AGE_SEC * 1000
  })).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySessionToken(token, secret) {
  if (!token || !secret || !token.includes('.')) return false;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return false;
  const expectedSig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  if (!safeEqualString(sig, expectedSig)) return false;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return parsed.role === 'owner' && typeof parsed.exp === 'number' && parsed.exp > Date.now();
  } catch {
    return false;
  }
}

function setSessionCookie(req, res, token) {
  const isHttps = req.headers['x-forwarded-proto'] === 'https';
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${SESSION_MAX_AGE_SEC}`
  ];
  if (isHttps) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req, res) {
  const isHttps = req.headers['x-forwarded-proto'] === 'https';
  const parts = [
    `${COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0'
  ];
  if (isHttps) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function buildHeaders(key) {
  const headers = {
    apikey: key,
    'Content-Type': 'application/json'
  };
  if (key.startsWith('eyJ')) {
    headers.Authorization = `Bearer ${key}`;
  }
  return headers;
}

async function sbFetch(cfg, pathWithQuery, options = {}) {
  const res = await fetch(`${cfg.url}/rest/v1/${pathWithQuery}`, {
    method: options.method || 'GET',
    headers: buildHeaders(cfg.key),
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { message: text };
  }
  if (!res.ok) {
    const msg = data?.message || data?.error || `Supabase error (${res.status})`;
    const lower = msg.toLowerCase();
    const err = new Error(msg);
    err.status = lower.includes('just taken') || lower.includes('changed') || lower.includes('cannot delete') ? 409 : res.status;
    throw err;
  }
  return data;
}

async function fetchOwnerState(cfg) {
  const [metaRows, lots, slots, transactions] = await Promise.all([
    sbFetch(cfg, 'app_meta?key=eq.singleton&select=active_lot_id,revenue'),
    sbFetch(cfg, 'lots?select=id,name,rate,created_at&order=created_at.asc'),
    sbFetch(cfg, 'slots?select=id,lot_id,code,slot_order,status,vehicle,driver_name,driver_phone,hours,check_in,pass_id&order=slot_order.asc'),
    sbFetch(cfg, 'transactions?select=id,lot_id,vehicle,driver_name,driver_phone,slot_code,amount,tx_time,created_at&order=created_at.desc&limit=30')
  ]);

  const meta = (metaRows && metaRows[0]) || {};
  const slotsByLot = new Map();
  for (const s of (slots || [])) {
    if (!slotsByLot.has(s.lot_id)) slotsByLot.set(s.lot_id, []);
    slotsByLot.get(s.lot_id).push(s);
  }

  const combinedLots = (lots || []).map((l) => ({
    id: l.id,
    name: l.name,
    rate: l.rate,
    slots: slotsByLot.get(l.id) || []
  }));

  return {
    activeLotId: meta.active_lot_id || combinedLots[0]?.id || 'lot-1',
    revenue: meta.revenue ?? 0,
    transactions: transactions || [],
    lots: combinedLots
  };
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new Error('Invalid JSON body')); }
    });
    req.on('error', reject);
  });
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const cfg = getEnvConfig();
  if (!cfg.url || !cfg.key || !cfg.ownerPin || !cfg.sessionSecret) {
    return res.status(500).json({ error: 'Server environment variables (SUPABASE_URL, SUPABASE_KEY, OWNER_PIN, SESSION_SECRET) are not fully configured.' });
  }

  try {
    if (req.method === 'POST') {
      const body = await readBody(req);
      const action = body.action;

      if (action === 'login') {
        const pin = String(body.pin || '').trim();
        if (!pin || !safeEqualString(pin, cfg.ownerPin)) {
          return res.status(401).json({ authenticated: false, error: 'Incorrect Owner PIN.' });
        }
        const token = createSessionToken(cfg.sessionSecret);
        setSessionCookie(req, res, token);
        const state = await fetchOwnerState(cfg);
        return res.status(200).json({ authenticated: true, state });
      }

      if (action === 'logout') {
        clearSessionCookie(req, res);
        return res.status(200).json({ authenticated: false });
      }

      // Require authenticated Owner session for all management actions
      const cookies = parseCookies(req.headers.cookie);
      if (!verifySessionToken(cookies[COOKIE_NAME], cfg.sessionSecret)) {
        return res.status(401).json({ authenticated: false, error: 'Session expired. Please log in.' });
      }

      if (action === 'book') {
        await sbFetch(cfg, 'rpc/book_slot', {
          method: 'POST',
          body: {
            p_lot_id: String(body.lotId || ''),
            p_slot_code: String(body.slotCode || ''),
            p_vehicle: String(body.vehicle || ''),
            p_hours: parseInt(body.hours, 10),
            p_status: body.status === 'occupied' ? 'occupied' : 'reserved',
            p_time_label: String(body.timeLabel || ''),
            p_driver_name: String(body.driverName || 'Walk-in Driver'),
            p_driver_phone: String(body.driverPhone || '')
          }
        });
        const state = await fetchOwnerState(cfg);
        return res.status(201).json({ state });
      }

      if (action === 'checkin') {
        await sbFetch(cfg, 'rpc/checkin_slot', {
          method: 'POST',
          body: {
            p_lot_id: String(body.lotId || ''),
            p_slot_code: String(body.slotCode || ''),
            p_pass_id: null,
            p_as_owner: true,
            p_time_label: String(body.timeLabel || '')
          }
        });
        const state = await fetchOwnerState(cfg);
        return res.status(200).json({ state });
      }

      if (action === 'cancel') {
        await sbFetch(cfg, 'rpc/cancel_booking', {
          method: 'POST',
          body: {
            p_lot_id: String(body.lotId || ''),
            p_slot_code: String(body.slotCode || ''),
            p_pass_id: null,
            p_as_owner: true
          }
        });
        const state = await fetchOwnerState(cfg);
        return res.status(200).json({ state });
      }

      if (action === 'checkout') {
        const amount = await sbFetch(cfg, 'rpc/checkout_slot', {
          method: 'POST',
          body: {
            p_lot_id: String(body.lotId || ''),
            p_slot_code: String(body.slotCode || ''),
            p_pass_id: null,
            p_as_owner: true,
            p_time_label: String(body.timeLabel || '')
          }
        });
        const state = await fetchOwnerState(cfg);
        return res.status(200).json({ state, amount });
      }

      if (action === 'maintenance') {
        await sbFetch(cfg, 'rpc/set_slot_maintenance', {
          method: 'POST',
          body: {
            p_lot_id: String(body.lotId || ''),
            p_slot_code: String(body.slotCode || ''),
            p_status: String(body.status || '')
          }
        });
        const state = await fetchOwnerState(cfg);
        return res.status(200).json({ state });
      }

      if (action === 'createLot') {
        const lotId = await sbFetch(cfg, 'rpc/create_lot', {
          method: 'POST',
          body: {
            p_name: String(body.name || ''),
            p_slot_count: parseInt(body.slots, 10),
            p_rate: parseInt(body.rate, 10)
          }
        });
        const state = await fetchOwnerState(cfg);
        return res.status(201).json({ state, lotId });
      }

      if (action === 'updateLot') {
        await sbFetch(cfg, 'rpc/update_lot', {
          method: 'POST',
          body: {
            p_lot_id: String(body.lotId || ''),
            p_name: String(body.name || ''),
            p_rate: parseInt(body.rate, 10)
          }
        });
        const state = await fetchOwnerState(cfg);
        return res.status(200).json({ state });
      }

      if (action === 'deleteLot') {
        const nextLotId = await sbFetch(cfg, 'rpc/delete_lot', {
          method: 'POST',
          body: { p_lot_id: String(body.lotId || '') }
        });
        const state = await fetchOwnerState(cfg);
        return res.status(200).json({ state, nextLotId });
      }

      if (action === 'reset') {
        await sbFetch(cfg, 'rpc/reset_demo', { method: 'POST', body: {} });
        const state = await fetchOwnerState(cfg);
        return res.status(200).json({ state });
      }

      return res.status(400).json({ error: 'Unknown action.' });
    }

    if (req.method === 'GET') {
      const cookies = parseCookies(req.headers.cookie);
      if (!verifySessionToken(cookies[COOKIE_NAME], cfg.sessionSecret)) {
        return res.status(401).json({ authenticated: false, error: 'Owner login required.' });
      }
      const state = await fetchOwnerState(cfg);
      return res.status(200).json({ authenticated: true, state });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    return res.status(err.status || 400).json({ error: err.message || 'Request failed' });
  }
};
