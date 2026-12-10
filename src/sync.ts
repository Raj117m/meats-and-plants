// Keeps every phone in step through the shared store on Vercel (/api/sync).
// Each phone still keeps a copy in its own browser, so the app works offline;
// anything saved offline waits in a queue and is sent once the phone is back online.

import { DEFAULT_STAFF, DEFAULT_SETTINGS } from './data/defaultStaff';

type Collection = 'punches' | 'employees' | 'leaveRequests' | 'punchRequests' | 'settings';

const STORE_KEYS: Record<Collection, string> = {
  punches: 'mp_punches_store',
  employees: 'mp_employees_store',
  leaveRequests: 'mp_leaves_store',
  punchRequests: 'mp_punchreq_store',
  settings: 'mp_settings_store'
};
const OUTBOX_KEY = 'mp_sync_outbox';
const VERSION_KEY = 'mp_sync_version';
const TOKEN_KEY = 'mp_owner_token';
const DEVICE_KEY = 'mp_device_id';
const DEVICES_KEY = 'mp_devices_store';
const ENDPOINT = '/api/sync';
const POLL_MS = 20000;
const STAFF_POLL_MS = 8000;

interface OutboxEntry {
  collection: Collection;
  item: any;
}

// null = not checked yet, true = shared store is live, false = this site has no shared store.
let available: boolean | null = null;
// Why sharing is off, for the owner's banner: 'no-store' (store not connected) or 'no-api' (site has no sync route).
let offReason: 'no-store' | 'no-api' | null = null;
export function syncState(): 'checking' | 'live' | 'no-store' | 'no-api' {
  if (available === true) return 'live';
  if (available === false) return offReason || 'no-api';
  return 'checking';
}
let pulling: Promise<void> | null = null;
let flushing = false;
let serverEmployeeIds: Set<string> | null = null;
let serverHasSettings = false;

function read<T>(key: string, fallback: T): T {
  try {
    const v = JSON.parse(localStorage.getItem(key) || 'null');
    return v == null ? fallback : v;
  } catch {
    return fallback;
  }
}
function write(key: string, value: any) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

export function ownerToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) || '';
  } catch {
    return '';
  }
}
export function setOwnerToken(token: string | null) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {}
}

// A random id for this phone, made once and kept. The server ties each staff member to one phone.
export function deviceId(): string {
  try {
    let id = localStorage.getItem(DEVICE_KEY) || '';
    if (!/^[a-f0-9]{32}$/.test(id)) {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      id = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch {
    return '';
  }
}

export function isShared(): boolean {
  return available === true;
}

// A short description of this phone's browser, so the owner can see which phone a name is tied to.
export function deviceLabel(): string {
  try {
    const ua = navigator.userAgent || '';
    const os = /iPhone|iPad|iPod/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows PC' : /Mac/.test(ua) ? 'Mac' : 'Phone';
    const app = /Instagram|FBAN|FBAV/.test(ua)
      ? 'Instagram/Facebook app'
      : /EdgA|EdgiOS|Edg\//.test(ua)
        ? 'Edge'
        : /SamsungBrowser/.test(ua)
          ? 'Samsung Internet'
          : /CriOS|Chrome/.test(ua)
            ? 'Chrome'
            : /FxiOS|Firefox/.test(ua)
              ? 'Firefox'
              : /Safari/.test(ua)
                ? 'Safari'
                : 'Browser';
    const standalone = window.matchMedia && window.matchMedia('(display-mode: standalone)').matches;
    return `${os} - ${app}${standalone ? ' (home screen)' : / wv\)/.test(ua) ? ' (in-app)' : ''}`;
  } catch {
    return '';
  }
}

function headers(): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  const t = ownerToken();
  if (t) h['x-owner-token'] = t;
  const d = deviceId();
  if (d) h['x-device-id'] = d;
  const l = deviceLabel();
  if (l) h['x-device-label'] = l;
  return h;
}

async function call(method: 'GET' | 'POST', query: string, body?: any): Promise<any> {
  const res = await fetch(`${ENDPOINT}${query}`, {
    method,
    headers: headers(),
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store'
  });
  const type = res.headers.get('content-type') || '';
  if (!type.includes('application/json')) {
    // A plain page came back: this copy of the app has no shared store (for example GitHub Pages).
    available = false;
    offReason = 'no-api';
    window.dispatchEvent(new Event('mp-sync-state'));
    throw new Error('No shared store here');
  }
  const data = await res.json();
  if (res.status === 503 && data && data.setup) {
    available = false;
    offReason = 'no-store';
    window.dispatchEvent(new Event('mp-sync-state'));
    throw new Error('Shared store not connected yet');
  }
  if (!res.ok) {
    const err: any = new Error(data?.error || `Error ${res.status}`);
    err.status = res.status;
    err.locked = Boolean(data?.locked);
    throw err;
  }
  if (available !== true) {
    available = true;
    offReason = null;
    window.dispatchEvent(new Event('mp-sync-state'));
  }
  return data;
}

const idOf = (x: any) => String(x?.id);

function mergeById(serverList: any[], collection: Collection): any[] {
  const pending = read<OutboxEntry[]>(OUTBOX_KEY, []).filter((e) => e.collection === collection);
  const map = new Map<string, any>();
  serverList.forEach((x) => map.set(idOf(x), x));
  pending.forEach((e) => map.set(idOf(e.item), e.item));
  return Array.from(map.values());
}

function applyServerData(data: any) {
  if (Array.isArray(data.employees)) {
    serverEmployeeIds = new Set(data.employees.map(idOf));
    // Staff are never hard-deleted, so the server copy is laid over the list this phone has.
    const local = read<any[]>(STORE_KEYS.employees, []);
    const map = new Map<string, any>();
    local.forEach((l) => map.set(idOf(l), l));
    mergeById(data.employees, 'employees').forEach((e) => {
      const mine = map.get(idOf(e));
      // Pay is only sent to the owner's phone; keep what this phone already knows otherwise.
      map.set(
        idOf(e),
        data.owner || !mine ? e : { ...e, daily_wage: mine.daily_wage, monthly_salary: mine.monthly_salary, pin: mine.pin }
      );
    });
    if (map.size > 0) write(STORE_KEYS.employees, Array.from(map.values()).sort((a, b) => Number(a.id) - Number(b.id)));
  }
  serverHasSettings = Boolean(data.settings);
  if (data.settings && typeof data.settings === 'object') {
    const local = read<any>(STORE_KEYS.settings, {});
    const pendingSettings = read<OutboxEntry[]>(OUTBOX_KEY, []).filter((e) => e.collection === 'settings').pop();
    write(STORE_KEYS.settings, { ...local, ...data.settings, ...(pendingSettings ? pendingSettings.item : {}) });
  }
  if (Array.isArray(data.leaveRequests)) {
    write(STORE_KEYS.leaveRequests, mergeById(data.leaveRequests, 'leaveRequests'));
  }
  if (Array.isArray(data.punchRequests)) {
    write(STORE_KEYS.punchRequests, mergeById(data.punchRequests, 'punchRequests'));
  }
  if (Array.isArray(data.punches) && Array.isArray(data.months)) {
    // Replace the months the server sent; keep older months this phone already has.
    const months = new Set<string>(data.months);
    const local = read<any[]>(STORE_KEYS.punches, []);
    const kept = local.filter((p) => !(typeof p.date === 'string' && months.has(p.date.slice(0, 7))));
    const fresh = mergeById(data.punches, 'punches').filter(
      (p) => !kept.some((k) => idOf(k) === idOf(p))
    );
    write(STORE_KEYS.punches, [...kept, ...fresh]);
  }
  if (Array.isArray(data.devices)) write(DEVICES_KEY, data.devices);
  if (data.version !== undefined) write(VERSION_KEY, data.version);
}

// Fetch what other phones saved. Pass months (YYYY-MM) to load older history.
export async function pull(months?: string[]): Promise<void> {
  if (available === false && offReason === 'no-api') return;
  if (pulling && !months) return pulling;
  const run = (async () => {
    try {
      const q = months && months.length
        ? `?months=${months.join(',')}`
        : `?v=${encodeURIComponent(String(read(VERSION_KEY, '')))}`;
      const data = await call('GET', q);
      if (data.owner === false && ownerToken()) setOwnerToken(null);
      if (!data.unchanged) {
        applyServerData(data);
        window.dispatchEvent(new Event('mp-sync'));
      }
    } catch {}
  })();
  if (!months) pulling = run.finally(() => (pulling = null));
  return run;
}

// Send queued changes. Items that the server refuses as invalid are dropped so the queue cannot jam.
export async function flush(): Promise<void> {
  if ((available === false && offReason === 'no-api') || flushing) return;
  flushing = true;
  try {
    let outbox = read<OutboxEntry[]>(OUTBOX_KEY, []);
    while (outbox.length) {
      const entry = outbox[0];
      try {
        if (entry.collection === 'settings') {
          await call('POST', '', { action: 'settings', settings: entry.item });
        } else {
          await call('POST', '', { action: 'put', collection: entry.collection, item: entry.item });
        }
      } catch (err: any) {
        if (err?.status === 409) {
          // This phone is not the one set up for that staff member: the server will not take it.
          window.dispatchEvent(new CustomEvent('mp-locked', { detail: err.message }));
        } else if (!(err?.status === 400 || err?.status === 401)) break; // offline or busy: try later
      }
      outbox = read<OutboxEntry[]>(OUTBOX_KEY, []);
      const i = outbox.findIndex((e) => e.collection === entry.collection && idOf(e.item) === idOf(entry.item));
      if (i >= 0 && JSON.stringify(outbox[i].item) === JSON.stringify(entry.item)) outbox.splice(i, 1);
      else if (i >= 0) continue; // changed while sending: send the newer copy
      write(OUTBOX_KEY, outbox);
    }
  } finally {
    flushing = false;
  }
}

// Save a change for every phone: it goes in the queue first, then is sent.
export function share(collection: Collection, item: any) {
  const outbox = read<OutboxEntry[]>(OUTBOX_KEY, []);
  const i = outbox.findIndex(
    (e) => e.collection === collection && (collection === 'settings' || idOf(e.item) === idOf(item))
  );
  if (i >= 0) outbox[i] = { collection, item };
  else outbox.push({ collection, item });
  write(OUTBOX_KEY, outbox);
  flush();
}

export async function ownerLogin(password: string): Promise<{ ok: boolean; shared: boolean; error?: string }> {
  try {
    const data = await call('POST', '', { action: 'login', password });
    setOwnerToken(data.token);
    write(VERSION_KEY, ''); // fetch everything again, now with pay figures
    await pull();
    seedFromThisPhone();
    return { ok: true, shared: true };
  } catch (err: any) {
    if (available === false) return { ok: false, shared: false };
    return { ok: false, shared: true, error: err?.message };
  }
}

// First owner login on a new store: send this phone's staff list and settings so every phone starts the same.
function seedFromThisPhone() {
  const saved = read<any[]>(STORE_KEYS.employees, []);
  const staff = saved.length ? saved : DEFAULT_STAFF;
  staff.forEach((e) => {
    if (!serverEmployeeIds || !serverEmployeeIds.has(idOf(e))) share('employees', e);
  });
  if (!serverHasSettings) {
    share('settings', { ...DEFAULT_SETTINGS, ...read<any>(STORE_KEYS.settings, {}) });
  }
}

// Ties this phone to a staff member. ok is false only when the server says another phone has them
// (or this phone belongs to someone else). With no connection the phone is let in; the server checks
// again when the punches are sent.
// remembered = the phone is already signed in: only check it, do not tie it again.
export async function claimDevice(employeeId: number, remembered = false): Promise<{ ok: boolean; message?: string }> {
  if (available === false && offReason === 'no-api') return { ok: true };
  try {
    await call('POST', '', { action: 'claim', employee_id: employeeId, remembered });
    return { ok: true };
  } catch (err: any) {
    if (err?.status === 409) return { ok: false, message: err.message };
    return { ok: true };
  }
}

export async function resetDevice(employeeId: number) {
  await call('POST', '', { action: 'resetDevice', employee_id: employeeId });
  write(VERSION_KEY, '');
  await pull();
}

// Owner only: sign every staff phone out at once. Each person then taps their own name to tie their phone again.
export async function resetAllDevices() {
  await call('POST', '', { action: 'resetAllDevices' });
  write(VERSION_KEY, '');
  await pull();
}

// Owner only: staff who have a phone set up, with when it was set up.
export function deviceList(): { employee_id: number; at: string; label?: string }[] {
  return read<any[]>(DEVICES_KEY, []);
}

export async function ownerLogout() {
  try {
    if (available) await call('POST', '', { action: 'logout' });
  } catch {}
  setOwnerToken(null);
}

export async function changePassword(current: string, next: string) {
  return call('POST', '', { action: 'changePassword', current, next });
}

export async function downloadBackup() {
  const data = await call('GET', '?backup=1');
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `meats-and-plants-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// Wait for the first check, so the app knows whether it is shared before the owner logs in.
export async function ready(timeoutMs = 4000): Promise<void> {
  await Promise.race([pull(), new Promise((r) => setTimeout(r, timeoutMs))]);
}

let started = false;
export function startSync() {
  if (started || typeof window === 'undefined') return;
  started = true;
  pull().then(() => flush());
  const tick = () => {
    setTimeout(tick, ownerToken() ? POLL_MS : STAFF_POLL_MS);
    if (document.visibilityState === 'visible') {
      flush();
      pull();
    }
  };
  setTimeout(tick, STAFF_POLL_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      flush();
      pull();
    }
  });
  window.addEventListener('online', () => {
    flush();
    pull();
  });
}
