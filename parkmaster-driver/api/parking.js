const fs = require('fs');
const path = require('path');

function getEnvConfig() {
  let url = process.env.SUPABASE_URL || '';
  let key = process.env.SUPABASE_KEY || process.env.SUPABASE_ANON_KEY || '';

  if (!url || !key) {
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
      }
    }
  }

  return {
    url: url.replace(/\/+$/, ''),
    key
  };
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
    err.status = lower.includes('just taken') || lower.includes('longer') ? 409 : (lower.includes('no active') ? 404 : res.status);
    throw err;
  }
  return data;
}

// Privacy-preserving state for public drivers: only exposes slot availability status, never other drivers' PII
async function fetchDriverState(cfg, passId = '') {
  const [lots, slots] = await Promise.all([
    sbFetch(cfg, 'lots?select=id,name,rate,created_at&order=created_at.asc'),
    sbFetch(cfg, 'slots?select=id,lot_id,code,slot_order,status&order=slot_order.asc')
  ]);

  const slotsByLot = new Map();
  for (const s of (slots || [])) {
    if (!slotsByLot.has(s.lot_id)) slotsByLot.set(s.lot_id, []);
    slotsByLot.get(s.lot_id).push(s);
  }

  const state = {
    lots: (lots || []).map((l) => ({
      id: l.id,
      name: l.name,
      rate: l.rate,
      slots: slotsByLot.get(l.id) || []
    }))
  };

  let myBooking = null;
  if (passId) {
    try {
      myBooking = await sbFetch(cfg, 'rpc/find_booking', {
        method: 'POST',
        body: { p_query: passId }
      });
    } catch {
      myBooking = null;
    }
  }

  return { state, myBooking };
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
  if (!cfg.url || !cfg.key) {
    return res.status(500).json({ error: 'Server environment variables SUPABASE_URL and SUPABASE_KEY are not configured.' });
  }

  try {
    if (req.method === 'GET') {
      const reqUrl = new URL(req.url, 'http://localhost');
      const passId = String(reqUrl.searchParams.get('passId') || '').trim();
      const result = await fetchDriverState(cfg, passId);
      return res.status(200).json(result);
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ error: 'Method not allowed' });
    }

    const body = await readBody(req);
    const action = body.action;

    if (action === 'book') {
      const driverName = String(body.driverName || '').trim();
      const driverPhone = String(body.driverPhone || '').trim();
      if (!driverName) return res.status(400).json({ error: 'Driver name is required.' });
      if (!driverPhone || driverPhone.replace(/\D/g, '').length < 7) {
        return res.status(400).json({ error: 'Please enter a valid phone number.' });
      }

      const pass = await sbFetch(cfg, 'rpc/book_slot', {
        method: 'POST',
        body: {
          p_lot_id: String(body.lotId || ''),
          p_slot_code: String(body.slotCode || ''),
          p_vehicle: String(body.vehicle || ''),
          p_hours: parseInt(body.hours, 10),
          p_status: 'reserved',
          p_time_label: String(body.timeLabel || ''),
          p_driver_name: driverName,
          p_driver_phone: driverPhone
        }
      });
      const { state } = await fetchDriverState(cfg);
      return res.status(201).json({ state, pass });
    }

    if (action === 'lookup') {
      const pass = await sbFetch(cfg, 'rpc/find_booking', {
        method: 'POST',
        body: { p_query: String(body.query || '') }
      });
      const { state } = await fetchDriverState(cfg);
      return res.status(200).json({ state, pass });
    }

    if (action === 'checkin') {
      await sbFetch(cfg, 'rpc/checkin_slot', {
        method: 'POST',
        body: {
          p_lot_id: String(body.lotId || ''),
          p_slot_code: String(body.slotCode || ''),
          p_pass_id: String(body.passId || ''),
          p_as_owner: false,
          p_time_label: String(body.timeLabel || '')
        }
      });
      const { state, myBooking } = await fetchDriverState(cfg, String(body.passId || ''));
      return res.status(200).json({ state, myBooking });
    }

    if (action === 'cancel') {
      await sbFetch(cfg, 'rpc/cancel_booking', {
        method: 'POST',
        body: {
          p_lot_id: String(body.lotId || ''),
          p_slot_code: String(body.slotCode || ''),
          p_pass_id: String(body.passId || ''),
          p_as_owner: false
        }
      });
      const { state } = await fetchDriverState(cfg);
      return res.status(200).json({ state });
    }

    if (action === 'checkout') {
      const amount = await sbFetch(cfg, 'rpc/checkout_slot', {
        method: 'POST',
        body: {
          p_lot_id: String(body.lotId || ''),
          p_slot_code: String(body.slotCode || ''),
          p_pass_id: String(body.passId || ''),
          p_as_owner: false,
          p_time_label: String(body.timeLabel || '')
        }
      });
      const { state } = await fetchDriverState(cfg);
      return res.status(200).json({ state, amount });
    }

    return res.status(400).json({ error: 'Unknown action.' });
  } catch (err) {
    return res.status(err.status || 400).json({ error: err.message || 'Request failed' });
  }
};
