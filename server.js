const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0';

const DATA_DIR = path.join(__dirname, 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

function createDefaultState() {
  return {
    activeLotId: 'lot-1',
    revenue: 1450,
    transactions: [
      { id: 'TX-101', vehicle: 'KA-05-MJ-4821', slot: 'A-02', amount: 100, time: '10:30 AM' },
      { id: 'TX-102', vehicle: 'KA-01-EQ-9012', slot: 'A-07', amount: 150, time: '11:45 AM' }
    ],
    lots: [
      {
        id: 'lot-1',
        name: 'Central Tech Park Lot',
        rate: 50,
        slots: Array.from({ length: 15 }, (_, i) => {
          const code = `A-${String(i + 1).padStart(2, '0')}`;
          if (i === 1) {
            return { code, status: 'occupied', vehicle: 'KA-03-HB-7741', hours: 2, checkIn: '07:30 PM', passId: 'OWNER-SEED-1' };
          }
          if (i === 4) {
            return { code, status: 'reserved', vehicle: 'KA-51-MN-3310', hours: 3, checkIn: '09:30 PM', passId: 'OWNER-SEED-2' };
          }
          if (i === 11) {
            return { code, status: 'maintenance', vehicle: null, hours: 0, checkIn: null, passId: null };
          }
          return { code, status: 'available', vehicle: null, hours: 0, checkIn: null, passId: null };
        })
      }
    ]
  };
}

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function loadState() {
  ensureDataDir();
  try {
    if (fs.existsSync(STATE_FILE)) {
      const raw = fs.readFileSync(STATE_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.lots) && parsed.lots.length > 0) {
        return parsed;
      }
    }
  } catch (err) {
    console.error('Failed to read saved state, restoring defaults:', err.message);
  }
  const initial = createDefaultState();
  saveStateToDisk(initial);
  return initial;
}

function saveStateToDisk(nextState) {
  ensureDataDir();
  const tmpFile = `${STATE_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(nextState, null, 2), 'utf8');
  fs.renameSync(tmpFile, STATE_FILE);
}

let state = loadState();
let version = 1;
const sseClients = new Set();

function formatNow() {
  return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function generatePassId() {
  return '#PM-' + crypto.randomInt(1000, 9999);
}

function broadcastState() {
  version += 1;
  const payload = JSON.stringify({ state, version });
  for (const res of sseClients) {
    try {
      res.write(`event: state\ndata: ${payload}\n\n`);
    } catch {
      sseClients.delete(res);
    }
  }
}

function commitState() {
  saveStateToDisk(state);
  broadcastState();
}

function sendJson(res, statusCode, body) {
  const data = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(data);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 64) {
        reject(new Error('Request body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(res, filePath) {
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const mimeTypes = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'application/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.json': 'application/json; charset=utf-8'
    };
    res.writeHead(200, {
      'Content-Type': mimeTypes[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store'
    });
    res.end(content);
  });
}

function findLotAndSlot(lotId, slotCode) {
  const lot = state.lots.find((l) => l.id === lotId);
  if (!lot) return { error: 'Parking lot not found.', status: 404 };
  const slot = lot.slots.find((s) => s.code === slotCode);
  if (!slot) return { error: 'Parking slot not found.', status: 404 };
  return { lot, slot };
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = reqUrl.pathname;

  // Static routes
  if (req.method === 'GET' && (pathname === '/' || pathname === '/driver' || pathname === '/index.html')) {
    return serveStatic(res, path.join(PUBLIC_DIR, 'index.html'));
  }
  if (req.method === 'GET' && (pathname === '/owner' || pathname === '/owner.html')) {
    return serveStatic(res, path.join(PUBLIC_DIR, 'owner.html'));
  }

  // SSE stream for real-time updates across all users
  if (req.method === 'GET' && pathname === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write(`retry: 2000\n`);
    res.write(`event: state\ndata: ${JSON.stringify({ state, version })}\n\n`);
    sseClients.add(res);

    req.on('close', () => {
      sseClients.delete(res);
    });
    return;
  }

  // Snapshot endpoint
  if (req.method === 'GET' && pathname === '/api/state') {
    return sendJson(res, 200, { state, version });
  }

  // API mutations
  try {
    if (req.method === 'POST' && pathname === '/api/bookings') {
      const body = await readJsonBody(req);
      const lotId = String(body.lotId || '');
      const slotCode = String(body.slotCode || '');
      const vehicle = String(body.vehicle || '').trim().toUpperCase().slice(0, 24);
      const hours = parseInt(body.hours, 10);
      const targetStatus = body.status === 'occupied' ? 'occupied' : 'reserved';

      if (!vehicle) {
        return sendJson(res, 400, { error: 'Vehicle registration number is required.' });
      }
      if (!Number.isInteger(hours) || hours < 1 || hours > 24) {
        return sendJson(res, 400, { error: 'Duration must be between 1 and 24 hours.' });
      }

      const found = findLotAndSlot(lotId, slotCode);
      if (found.error) return sendJson(res, found.status, { error: found.error });

      const { lot, slot } = found;
      if (slot.status !== 'available') {
        return sendJson(res, 409, {
          error: `Slot ${slot.code} was just taken (${slot.status})! Please pick another.`,
          state,
          version
        });
      }

      const now = formatNow();
      const passId = generatePassId();

      slot.status = targetStatus;
      slot.vehicle = vehicle;
      slot.hours = hours;
      slot.checkIn = now;
      slot.passId = passId;

      commitState();

      const pass = {
        passId,
        lotId: lot.id,
        lotName: lot.name,
        slotCode: slot.code,
        vehicle,
        hours,
        amount: hours * lot.rate,
        status: targetStatus,
        time: now
      };

      return sendJson(res, 201, { state, version, pass });
    }

    if (req.method === 'POST' && pathname === '/api/bookings/checkin') {
      const body = await readJsonBody(req);
      const found = findLotAndSlot(String(body.lotId || ''), String(body.slotCode || ''));
      if (found.error) return sendJson(res, found.status, { error: found.error });

      const { slot } = found;
      if (slot.status !== 'reserved') {
        return sendJson(res, 409, { error: 'Only reserved slots can be checked in.', state, version });
      }
      if (!body.asOwner && body.passId !== slot.passId) {
        return sendJson(res, 403, { error: 'Pass does not match this slot reservation.' });
      }

      slot.status = 'occupied';
      slot.checkIn = formatNow();
      commitState();
      return sendJson(res, 200, { state, version });
    }

    if (req.method === 'POST' && pathname === '/api/bookings/cancel') {
      const body = await readJsonBody(req);
      const found = findLotAndSlot(String(body.lotId || ''), String(body.slotCode || ''));
      if (found.error) return sendJson(res, found.status, { error: found.error });

      const { slot } = found;
      if (slot.status !== 'reserved' && !(body.asOwner && slot.status === 'occupied')) {
        return sendJson(res, 409, { error: 'Booking can no longer be cancelled.', state, version });
      }
      if (!body.asOwner && body.passId !== slot.passId) {
        return sendJson(res, 403, { error: 'Pass does not match this slot reservation.' });
      }

      slot.status = 'available';
      slot.vehicle = null;
      slot.hours = 0;
      slot.checkIn = null;
      slot.passId = null;

      commitState();
      return sendJson(res, 200, { state, version });
    }

    if (req.method === 'POST' && pathname === '/api/bookings/checkout') {
      const body = await readJsonBody(req);
      const found = findLotAndSlot(String(body.lotId || ''), String(body.slotCode || ''));
      if (found.error) return sendJson(res, found.status, { error: found.error });

      const { lot, slot } = found;
      if (slot.status !== 'occupied') {
        return sendJson(res, 409, { error: 'Slot is not currently occupied.', state, version });
      }
      if (!body.asOwner && body.passId !== slot.passId) {
        return sendJson(res, 403, { error: 'Pass does not match this active session.' });
      }

      const amount = (slot.hours || 1) * lot.rate;
      state.revenue += amount;
      state.transactions.unshift({
        id: 'TX-' + crypto.randomInt(100, 999),
        vehicle: slot.vehicle,
        slot: slot.code,
        amount,
        time: formatNow()
      });
      if (state.transactions.length > 50) {
        state.transactions = state.transactions.slice(0, 50);
      }

      slot.status = 'available';
      slot.vehicle = null;
      slot.hours = 0;
      slot.checkIn = null;
      slot.passId = null;

      commitState();
      return sendJson(res, 200, { state, version, amount });
    }

    if (req.method === 'POST' && pathname === '/api/slots/status') {
      const body = await readJsonBody(req);
      const found = findLotAndSlot(String(body.lotId || ''), String(body.slotCode || ''));
      if (found.error) return sendJson(res, found.status, { error: found.error });

      const { slot } = found;
      const nextStatus = body.status;
      if (nextStatus === 'maintenance') {
        if (slot.status !== 'available') {
          return sendJson(res, 409, { error: 'Only available slots can be set to maintenance.', state, version });
        }
        slot.status = 'maintenance';
      } else if (nextStatus === 'available') {
        if (slot.status !== 'maintenance') {
          return sendJson(res, 409, { error: 'Only maintenance slots can be marked available directly.', state, version });
        }
        slot.status = 'available';
      } else {
        return sendJson(res, 400, { error: 'Unsupported status transition.' });
      }

      commitState();
      return sendJson(res, 200, { state, version });
    }

    if (req.method === 'POST' && pathname === '/api/lots') {
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim().slice(0, 60);
      const count = parseInt(body.slots, 10);
      const rate = parseInt(body.rate, 10);

      if (!name) return sendJson(res, 400, { error: 'Lot name is required.' });
      if (!Number.isInteger(count) || count < 4 || count > 60) {
        return sendJson(res, 400, { error: 'Total slots must be between 4 and 60.' });
      }
      if (!Number.isInteger(rate) || rate < 10 || rate > 1000) {
        return sendJson(res, 400, { error: 'Hourly rate must be between 10 and 1000.' });
      }

      const prefix = String.fromCharCode(65 + (state.lots.length % 26));
      const newLot = {
        id: 'lot-' + Date.now(),
        name,
        rate,
        slots: Array.from({ length: count }, (_, i) => ({
          code: `${prefix}-${String(i + 1).padStart(2, '0')}`,
          status: 'available',
          vehicle: null,
          hours: 0,
          checkIn: null,
          passId: null
        }))
      };

      state.lots.push(newLot);
      state.activeLotId = newLot.id;
      commitState();
      return sendJson(res, 201, { state, version, lot: newLot });
    }

    if (req.method === 'POST' && pathname === '/api/lots/active') {
      const body = await readJsonBody(req);
      const lotId = String(body.lotId || '');
      if (!state.lots.some((l) => l.id === lotId)) {
        return sendJson(res, 404, { error: 'Parking lot not found.' });
      }
      state.activeLotId = lotId;
      commitState();
      return sendJson(res, 200, { state, version });
    }

    if (req.method === 'POST' && pathname === '/api/reset') {
      state = createDefaultState();
      commitState();
      return sendJson(res, 200, { state, version });
    }

    return sendJson(res, 404, { error: 'Endpoint not found.' });
  } catch (err) {
    return sendJson(res, 400, { error: err.message || 'Bad request.' });
  }
});

// Keep SSE connections alive through proxies / idle timeouts
setInterval(() => {
  for (const res of sseClients) {
    try {
      res.write(': ping\n\n');
    } catch {
      sseClients.delete(res);
    }
  }
}, 25000).unref();

server.listen(PORT, HOST, () => {
  console.log(`ParkMaster server running at http://localhost:${PORT}`);
  console.log(`  Driver App: http://localhost:${PORT}/`);
  console.log(`  Owner App:  http://localhost:${PORT}/owner`);
});

