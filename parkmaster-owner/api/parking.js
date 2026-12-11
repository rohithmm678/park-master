const fs = require('fs');
const path = require('path');

function getEnvConfig() {
  let url = process.env.SUPABASE_URL || '';
  let key = process.env.SUPABASE_KEY || process.env.SUPABASE_ANON_KEY || '';

  // Local fallback for .env if not injected by Vercel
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
    const err = new Error(msg);
    err.status = msg.toLowerCase().includes('just taken') || msg.toLowerCase().includes('changed') ? 409 : res.status;
    throw err;
  }
  return data;
}

async function fetchOwnerState(cfg) {
  const [metaRows, lots, slots, transactions] = await Promise.all([
    sbFetch(cfg, 'app_meta?key=eq.singleton&select=active_lot_id,revenue'),
    sbFetch(cfg, 'lots?select=id,name,rate,created_at&order=created_at.asc'),
    sbFetch(cfg, 'slots?select=id,lot_id,code,slot_order,status,vehicle,hours,check_in,pass_id&order=slot_order.asc'),
    sbFetch(cfg, 'transactions?select=id,lot_id,vehicle,slot_code,amount,tx_time,created_at&order=created_at.desc&limit=20')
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
  if (!cfg.url || !cfg.key) {
    return res.status(500).json({ error: 'Server environment variables SUPABASE_URL and SUPABASE_KEY are not configured.' });
  }

  try {
    if (req.method === 'GET') {
      const state = await fetchOwnerState(cfg);
      return res.status(200).json({ state });
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ error: 'Method not allowed' });
    }

    const body = await readBody(req);
    const action = body.action;

    if (action === 'book') {
      await sbFetch(cfg, 'rpc/book_slot', {
        method: 'POST',
        body: {
          p_lot_id: String(body.lotId || ''),
          p_slot_code: String(body.slotCode || ''),
          p_vehicle: String(body.vehicle || ''),
          p_hours: parseInt(body.hours, 10),
          p_status: body.status === 'occupied' ? 'occupied' : 'reserved',
          p_time_label: String(body.timeLabel || '')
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

    if (action === 'reset') {
      await sbFetch(cfg, 'rpc/reset_demo', { method: 'POST', body: {} });
      const state = await fetchOwnerState(cfg);
      return res.status(200).json({ state });
    }

    return res.status(400).json({ error: 'Unknown action.' });
  } catch (err) {
    return res.status(err.status || 400).json({ error: err.message || 'Request failed' });
  }
};

