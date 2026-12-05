// Shared data for Meats & Plants on Vercel. Every phone reads and writes here, so what staff do
// (punches, leave requests, punch-fix requests) reaches the owner's dashboard.
// Storage: Upstash Redis from the Vercel Marketplace (free tier). Vercel adds its address and key
// as environment variables when the store is connected to this project; nothing is typed by hand.
import crypto from 'node:crypto';

// Vercel may add a custom prefix to the store's variable names (e.g. STORAGE_KV_REST_API_URL), so look for any match.
function findEnv(suffixes, avoid) {
  const keys = Object.keys(process.env);
  for (const suf of suffixes) {
    const k = keys.find((x) => x.endsWith(suf) && !(avoid && x.includes(avoid)) && process.env[x]);
    if (k) return { key: k, value: process.env[k] };
  }
  return { key: null, value: '' };
}
const URL_ENV = findEnv(['KV_REST_API_URL', 'UPSTASH_REDIS_REST_URL', 'REDIS_REST_URL']);
const TOKEN_ENV = findEnv(['KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_TOKEN', 'REDIS_REST_TOKEN'], 'READ_ONLY');
const STORE_URL = URL_ENV.value;
const STORE_TOKEN = TOKEN_ENV.value;
const P = 'mp:';
const DEFAULT_PASSWORD = process.env.OWNER_PASSWORD || 'meats2026';
const SESSION_DAYS = 30;

// What each collection holds and who may write it. Staff may only add new items to these.
const HASH = { employees: 'employees', leaveRequests: 'leaves', punchRequests: 'punchreq' };
const STAFF_CAN_ADD = new Set(['punches', 'leaveRequests', 'punchRequests']);
const PAY_FIELDS = ['daily_wage', 'monthly_salary', 'pin'];

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;
const PUNCH_TYPES = new Set(['check_in', 'start_break', 'end_break', 'check_out']);

async function store(commands) {
  const res = await fetch(`${STORE_URL}/pipeline`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${STORE_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(commands)
  });
  if (!res.ok) throw new Error(`Store error ${res.status}`);
  const out = await res.json();
  return out.map((x) => {
    if (x && x.error) throw new Error(x.error);
    return x ? x.result : null;
  });
}

function hashToList(flat) {
  const list = [];
  if (!Array.isArray(flat)) return list;
  for (let i = 1; i < flat.length; i += 2) {
    try {
      list.push(JSON.parse(flat[i]));
    } catch {}
  }
  return list;
}

function istMonths() {
  // Current and previous month in India time.
  const now = new Date(Date.now() + 5.5 * 3600 * 1000);
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const cur = `${y}-${String(m + 1).padStart(2, '0')}`;
  const prevD = new Date(Date.UTC(y, m - 1, 1));
  const prev = `${prevD.getUTCFullYear()}-${String(prevD.getUTCMonth() + 1).padStart(2, '0')}`;
  return [prev, cur];
}

function scrypt(password, salt) {
  return crypto.scryptSync(String(password), salt, 32).toString('hex');
}

async function ownerHash() {
  const [saved] = await store([['GET', `${P}owner`]]);
  if (saved) return saved;
  const salt = crypto.randomBytes(16).toString('hex');
  const value = `${salt}:${scrypt(DEFAULT_PASSWORD, salt)}`;
  await store([['SET', `${P}owner`, value, 'NX']]);
  const [now] = await store([['GET', `${P}owner`]]);
  return now;
}

async function passwordOk(password) {
  const [salt, hash] = String(await ownerHash()).split(':');
  const given = Buffer.from(scrypt(password, salt), 'hex');
  const want = Buffer.from(hash, 'hex');
  return given.length === want.length && crypto.timingSafeEqual(given, want);
}

async function isOwner(req) {
  const token = String(req.headers['x-owner-token'] || '');
  if (!/^[a-f0-9]{48}$/.test(token)) return false;
  const [hit] = await store([['GET', `${P}sess:${token}`]]);
  return hit === '1';
}

function clientIp(req) {
  return String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
}

// Returns true when this phone has sent too much in the last minute.
async function limited(req, bucket, max, windowSec = 60) {
  const key = `${P}rl:${bucket}:${clientIp(req)}:${Math.floor(Date.now() / 1000 / windowSec)}`;
  const [count] = await store([['INCR', key], ['EXPIRE', key, windowSec * 2]]);
  return Number(count) > max;
}

function text(v, max) {
  return typeof v === 'string' ? v.slice(0, max) : v == null ? '' : String(v).slice(0, max);
}

// Checks one item before it is saved. Returns the cleaned item, or null when it is not valid.
function clean(collection, item, owner) {
  if (!item || typeof item !== 'object' || JSON.stringify(item).length > 8000) return null;
  const id = Number(item.id);
  if (!Number.isFinite(id) || id <= 0) return null;
  if (collection === 'punches') {
    if (!Number.isFinite(Number(item.employee_id)) || !PUNCH_TYPES.has(item.type)) return null;
    if (!DATE_RE.test(String(item.date)) || Number.isNaN(Date.parse(item.timestamp))) return null;
    return { ...item, id, employee_id: Number(item.employee_id), notes: text(item.notes, 300) };
  }
  if (collection === 'leaveRequests') {
    if (!Number.isFinite(Number(item.employee_id))) return null;
    if (!DATE_RE.test(String(item.start_date)) || !DATE_RE.test(String(item.end_date))) return null;
    const status = owner && ['pending', 'approved', 'denied'].includes(item.status) ? item.status : 'pending';
    return { ...item, id, employee_id: Number(item.employee_id), reason: text(item.reason, 300), status };
  }
  if (collection === 'punchRequests') {
    if (!Number.isFinite(Number(item.employee_id)) || !PUNCH_TYPES.has(item.type)) return null;
    if (!DATE_RE.test(String(item.date)) || !TIME_RE.test(String(item.time))) return null;
    const status = owner && ['pending', 'approved', 'denied'].includes(item.status) ? item.status : 'pending';
    return { ...item, id, employee_id: Number(item.employee_id), reason: text(item.reason, 300), status };
  }
  if (collection === 'employees') {
    if (!text(item.name, 60).trim()) return null;
    return { ...item, id, name: text(item.name, 60) };
  }
  return null;
}

function stripPay(emp) {
  const out = { ...emp };
  PAY_FIELDS.forEach((f) => {
    if (f in out) out[f] = f === 'pin' ? '' : 0;
  });
  return out;
}

async function readAll(owner, months) {
  const cmds = [
    ['GET', `${P}ver`],
    ['HGETALL', `${P}employees`],
    ['GET', `${P}settings`],
    ['HGETALL', `${P}leaves`],
    ['HGETALL', `${P}punchreq`],
    ...months.map((m) => ['HGETALL', `${P}punches:${m}`])
  ];
  const [ver, emps, settings, leaves, preqs, ...punchMonths] = await store(cmds);
  let parsedSettings = null;
  try {
    parsedSettings = settings ? JSON.parse(settings) : null;
  } catch {}
  if (parsedSettings) delete parsedSettings.owner_password;
  const employees = hashToList(emps);
  return {
    version: Number(ver || 0),
    owner,
    months,
    employees: owner ? employees : employees.map(stripPay),
    settings: parsedSettings,
    leaveRequests: hashToList(leaves),
    punchRequests: hashToList(preqs),
    punches: punchMonths.flatMap(hashToList)
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'GET' && req.query && req.query.health === '1') {
    // Names only, never values: shows whether this deployment can see the store.
    let ping = null;
    if (STORE_URL && STORE_TOKEN) {
      try {
        ping = (await store([['PING']]))[0];
      } catch (e) {
        ping = 'error: ' + String(e.message || e).slice(0, 80);
      }
    }
    return res.json({
      store: Boolean(STORE_URL && STORE_TOKEN),
      urlVar: URL_ENV.key,
      tokenVar: TOKEN_ENV.key,
      ping,
      redisLikeVars: Object.keys(process.env).filter((k) => /KV|REDIS|UPSTASH/.test(k))
    });
  }
  if (!STORE_URL || !STORE_TOKEN) {
    return res.status(503).json({ error: 'Shared store not connected yet', setup: true });
  }

  try {
    if (req.method === 'GET') {
      if (await limited(req, 'read', 240)) return res.status(429).json({ error: 'Too many requests' });
      const owner = await isOwner(req);
      const asked = String(req.query.months || '')
        .split(',')
        .filter((m) => /^\d{4}-\d{2}$/.test(m))
        .slice(0, 12);

      if (req.query.backup === '1') {
        if (!owner) return res.status(401).json({ error: 'Owner login needed' });
        const [keys] = await store([['KEYS', `${P}punches:*`]]);
        const all = (keys || []).map((k) => k.slice(`${P}punches:`.length)).sort();
        return res.json({ exportedAt: new Date().toISOString(), ...(await readAll(true, all)) });
      }

      if (!asked.length && req.query.v !== undefined) {
        const [ver] = await store([['GET', `${P}ver`]]);
        if (String(Number(ver || 0)) === String(req.query.v)) {
          return res.json({ unchanged: true, version: Number(ver || 0), owner });
        }
      }
      return res.json(await readAll(owner, asked.length ? asked : istMonths()));
    }

    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
    const action = String(body.action || '');

    if (action === 'login') {
      if (await limited(req, 'login', 8, 600)) {
        return res.status(429).json({ error: 'Too many tries. Wait 10 minutes.' });
      }
      if (!(await passwordOk(text(body.password, 200)))) {
        return res.status(401).json({ error: 'Wrong password' });
      }
      const token = crypto.randomBytes(24).toString('hex');
      await store([['SET', `${P}sess:${token}`, '1', 'EX', SESSION_DAYS * 86400]]);
      return res.json({ authenticated: true, token });
    }

    if (await limited(req, 'write', 90)) return res.status(429).json({ error: 'Too many requests' });
    const owner = await isOwner(req);

    if (action === 'logout') {
      const token = String(req.headers['x-owner-token'] || '');
      if (/^[a-f0-9]{48}$/.test(token)) await store([['DEL', `${P}sess:${token}`]]);
      return res.json({ success: true });
    }

    if (action === 'changePassword') {
      if (!owner) return res.status(401).json({ error: 'Owner login needed' });
      const next = text(body.next, 200);
      if (next.length < 6) return res.status(400).json({ error: 'New password must be at least 6 characters' });
      if (!(await passwordOk(text(body.current, 200)))) {
        return res.status(401).json({ error: 'Current password is wrong' });
      }
      const salt = crypto.randomBytes(16).toString('hex');
      await store([['SET', `${P}owner`, `${salt}:${scrypt(next, salt)}`]]);
      return res.json({ success: true });
    }

    if (action === 'settings') {
      if (!owner) return res.status(401).json({ error: 'Owner login needed' });
      const settings = { ...(body.settings || {}) };
      delete settings.owner_password;
      if (JSON.stringify(settings).length > 8000) return res.status(400).json({ error: 'Too large' });
      const [ver] = await store([['SET', `${P}settings`, JSON.stringify(settings)], ['INCR', `${P}ver`]]).then((r) => [r[1]]);
      return res.json({ success: true, version: ver });
    }

    if (action === 'put') {
      const collection = String(body.collection || '');
      if (!STAFF_CAN_ADD.has(collection) && !HASH[collection]) {
        return res.status(400).json({ error: 'Unknown collection' });
      }
      if (!owner && !STAFF_CAN_ADD.has(collection)) {
        return res.status(401).json({ error: 'Owner login needed' });
      }
      const item = clean(collection, body.item, owner);
      if (!item) return res.status(400).json({ error: 'Invalid data' });
      const key = collection === 'punches' ? `${P}punches:${item.date.slice(0, 7)}` : `${P}${HASH[collection]}`;
      // Staff can only add new items; the owner can also change existing ones.
      const write = owner
        ? ['HSET', key, String(item.id), JSON.stringify(item)]
        : ['HSETNX', key, String(item.id), JSON.stringify(item)];
      const [, ver] = await store([write, ['INCR', `${P}ver`]]);
      return res.json({ success: true, version: ver });
    }

    return res.status(400).json({ error: 'Unknown action' });
  } catch (err) {
    return res.status(500).json({ error: 'Server error' });
  }
}
