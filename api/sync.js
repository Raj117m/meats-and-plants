// Shared data for Meats & Plants on Vercel. Every phone reads and writes here, so what staff do
// (punches, leave requests, punch-fix requests) reaches the owner's dashboard.
// Storage: Upstash Redis from the Vercel Marketplace (free tier). Vercel adds its address and key
// as environment variables when the store is connected to this project; nothing is typed by hand.
import crypto from 'node:crypto';

// How this deployment reaches the store. Vercel names the variables differently depending on which
// store was connected and whether a prefix was chosen, so every common form is accepted:
//  1. an Upstash REST address and key (KV_REST_API_URL / UPSTASH_REDIS_REST_URL, any prefix)
//  2. an Upstash REDIS_URL, turned into its REST address
//  3. any other REDIS_URL (for example Vercel's "Redis" store), reached with the redis client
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
const REDIS_ENV = findEnv(['REDIS_URL', 'KV_URL']);
let STORE_URL = URL_ENV.value;
let STORE_TOKEN = TOKEN_ENV.value;
let MODE = STORE_URL && STORE_TOKEN ? 'rest' : null;
if (!MODE && REDIS_ENV.value) {
  try {
    const u = new URL(REDIS_ENV.value);
    if (u.hostname.endsWith('.upstash.io') && u.password) {
      STORE_URL = `https://${u.hostname}`;
      STORE_TOKEN = decodeURIComponent(u.password);
      MODE = 'rest';
    } else {
      MODE = 'tcp';
    }
  } catch {}
}

let tcpClient = null;
async function tcp() {
  if (tcpClient && tcpClient.isOpen) return tcpClient;
  const { createClient } = await import('redis');
  tcpClient = createClient({ url: REDIS_ENV.value, socket: { connectTimeout: 5000 } });
  tcpClient.on('error', () => {});
  await tcpClient.connect();
  return tcpClient;
}

export const P = 'mp:';
const DEFAULT_PASSWORD = process.env.OWNER_PASSWORD || 'meats2026';
const SESSION_DAYS = 30;

// What each collection holds and who may write it. Staff may only add new items to these.
const HASH = { employees: 'employees', leaveRequests: 'leaves', punchRequests: 'punchreq' };
const STAFF_CAN_ADD = new Set(['punches', 'leaveRequests', 'punchRequests']);
const PAY_FIELDS = ['daily_wage', 'monthly_salary', 'pin'];

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;
const PUNCH_TYPES = new Set(['check_in', 'start_break', 'end_break', 'check_out']);

// Changing this value signs every phone out once, the next time the server is deployed: all phone ties
// are cleared, and each person taps their own name on their own phone to tie it again.
const DEVICE_EPOCH = '2026-12-10-clean-start';
let epochChecked = false;
async function ensureDeviceEpoch() {
  if (epochChecked) return;
  // GETSET is atomic, so even if several servers start at once only one of them clears the ties.
  const [before] = await store([['GETSET', `${P}devepoch`, DEVICE_EPOCH]]);
  if (before !== DEVICE_EPOCH) {
    await store([['DEL', `${P}devices`], ['DEL', `${P}devowner`], ['INCR', `${P}ver`]]);
  }
  epochChecked = true;
}

// One-time, on the first request after this deploy: the owner asked for Narayan to have no location lock.
// Only done if exactly one active staff member is called Narayan; the owner can switch it back on in the staff editor.
let narayanChecked = false;
async function ensureNarayanNoGeoLock() {
  if (narayanChecked) return;
  const [first] = await store([['SETNX', `${P}mig:narayan-geo-2026-12-26`, '1']]);
  if (Number(first) === 1) {
    const [rows] = await store([['HGETALL', `${P}employees`]]);
    const list = hashToList(rows);
    const matches = list.filter((e) => !e.is_deleted && String(e.name || '').trim().toLowerCase() === 'narayan');
    if (matches.length === 1 && !matches[0].skip_geo_lock) {
      const updated = { ...matches[0], skip_geo_lock: 1 };
      await store([['HSET', `${P}employees`, String(updated.id), JSON.stringify(updated)], ['INCR', `${P}ver`]]);
    }
  }
  narayanChecked = true;
}

export async function store(commands) {
  if (MODE === 'tcp') {
    const c = await tcp();
    return Promise.all(commands.map((cmd) => c.sendCommand(cmd.map((x) => String(x)))));
  }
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
    ['HGETALL', `${P}devices`],
    ...months.map((m) => ['HGETALL', `${P}punches:${m}`])
  ];
  const [ver, emps, settings, leaves, preqs, devs, ...punchMonths] = await store(cmds);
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
    // Which staff have a phone set up (owner only; the phone ids themselves are never sent).
    devices: owner ? hashToList(devs).map((d) => ({ employee_id: d.employee_id, at: d.at, label: d.label || '' })) : undefined,
    punches: punchMonths.flatMap(hashToList)
  };
}

// ---- One phone per staff member ----
// Each phone makes a random id the first time and sends it with every request. A staff member is
// tied to the first phone that uses their name; another phone is refused until the owner resets it.
// A phone is also tied to one staff member, so one phone cannot punch for several people.
const DEVICE_RE = /^[a-f0-9]{32}$/;
function deviceOf(req) {
  const d = String(req.headers['x-device-id'] || '');
  return DEVICE_RE.test(d) ? d : '';
}
// A short plain description of the phone and browser ("Android - Chrome"), so the owner can tell phones apart.
function labelOf(req) {
  return String(req.headers['x-device-label'] || '').replace(/[^A-Za-z0-9 ()._\/-]/g, '').slice(0, 40);
}
async function employeeName(id) {
  const [raw] = await store([['HGET', `${P}employees`, String(id)]]);
  try {
    return JSON.parse(raw).name || 'another staff member';
  } catch {
    return 'another staff member';
  }
}
// Returns null when this phone may act for the staff member (binding it if this is the first time),
// or a message saying why not.
async function claimFor(employeeId, device, label = '') {
  if (!device) return 'This phone could not be identified. Reload the page and try again.';
  const empKey = String(employeeId);
  const [mine, holder] = await store([
    ['HGET', `${P}devices`, empKey],
    ['HGET', `${P}devowner`, device]
  ]);
  let rec = null;
  try {
    rec = mine ? JSON.parse(mine) : null;
  } catch {}
  if (rec && rec.device === device) return null;
  if (rec && rec.device !== device) {
    return 'Your account is already set up on another phone. Ask the owner to reset your phone in Staff.';
  }
  if (holder && holder !== empKey) {
    // Only counts while that staff member is still tied to this phone.
    const [theirs] = await store([['HGET', `${P}devices`, holder]]);
    let t = null;
    try {
      t = theirs ? JSON.parse(theirs) : null;
    } catch {}
    if (t && t.device === device) {
      return `This phone is already set up for ${await employeeName(holder)}. Ask the owner to reset it in Staff.`;
    }
  }
  const value = JSON.stringify({ employee_id: Number(employeeId), device, label, at: new Date().toISOString() });
  const [set] = await store([['HSETNX', `${P}devices`, empKey, value]]);
  if (Number(set) !== 1) return claimFor(employeeId, device, label); // another phone won the race; check again
  await store([['HSET', `${P}devowner`, device, empKey], ['INCR', `${P}ver`]]);
  return null;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'GET' && req.query && req.query.health === '1') {
    // Names only, never values: shows whether this deployment can see the store.
    let ping = null;
    if (MODE) {
      try {
        ping = (await store([['PING']]))[0];
      } catch (e) {
        ping = 'error: ' + String(e.message || e).slice(0, 80);
      }
    }
    return res.json({
      store: Boolean(MODE),
      mode: MODE,
      urlVar: URL_ENV.key || REDIS_ENV.key,
      tokenVar: TOKEN_ENV.key,
      ping,
      redisLikeVars: Object.keys(process.env).filter((k) => /KV|REDIS|UPSTASH/.test(k))
    });
  }
  if (!MODE) {
    return res.status(503).json({ error: 'Shared store not connected yet', setup: true });
  }

  try {
    await ensureDeviceEpoch();
    await ensureNarayanNoGeoLock();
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

    if (action === 'claim') {
      // The owner's own browser may open any staff screen (for checks) without tying anyone to it.
      if (owner) return res.json({ success: true, owner: true });
      const id = Number(body.employee_id);
      if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: 'Invalid staff' });
      // A phone that was already signed in only gets checked, never tied again: after the owner
      // resets it, it has to be signed out instead of quietly taking the name back.
      if (body.remembered) {
        const [raw] = await store([['HGET', `${P}devices`, String(id)]]);
        let rec = null;
        try {
          rec = raw ? JSON.parse(raw) : null;
        } catch {}
        if (rec && rec.device === deviceOf(req)) return res.json({ success: true });
        return res.status(409).json({ error: 'This phone was signed out by the owner. Pick your own name again.', locked: true });
      }
      const why = await claimFor(id, deviceOf(req), labelOf(req));
      if (why) return res.status(409).json({ error: why, locked: true });
      return res.json({ success: true });
    }

    if (action === 'resetDevice') {
      if (!owner) return res.status(401).json({ error: 'Owner login needed' });
      const id = String(Number(body.employee_id));
      const [raw] = await store([['HGET', `${P}devices`, id]]);
      let rec = null;
      try {
        rec = raw ? JSON.parse(raw) : null;
      } catch {}
      const cmds = [['HDEL', `${P}devices`, id], ['INCR', `${P}ver`]];
      if (rec && rec.device) cmds.push(['HDEL', `${P}devowner`, rec.device]);
      await store(cmds);
      return res.json({ success: true });
    }

    if (action === 'resetAllDevices') {
      if (!owner) return res.status(401).json({ error: 'Owner login needed' });
      await store([['DEL', `${P}devices`], ['DEL', `${P}devowner`], ['INCR', `${P}ver`]]);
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
      if (!owner) {
        const why = await claimFor(item.employee_id, deviceOf(req), labelOf(req));
        if (why) return res.status(409).json({ error: why, locked: true });
      }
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
