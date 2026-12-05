import {
  Employee,
  Settings,
  CafeLocation,
  RosterResponse,
  DayRecord,
  DayState,
  Holiday,
  PayrollMonthResponse,
  LeaveRequest,
  PunchRequest,
  UnifiedInboxResponse,
  AuditLogEntry
} from './types';
import { DEFAULT_STAFF, DEFAULT_SETTINGS, DEFAULT_HOLIDAYS } from './data/defaultStaff';
import { shiftFor, breakFor } from './utils/staffSchedule';

import * as sync from './sync';

const API_BASE = '/api';
// The old Express server is not used: every phone works from its own copy and shares changes
// through the store on Vercel (see sync.ts). Calls to the old server go straight to the local path.
const fetch = (..._args: any[]): Promise<Response> => Promise.reject(new Error('Local mode'));
const PUNCHES_STORAGE_KEY = 'mp_punches_store';

// One-time switch from the trial version to production: clear trial punches and simulator
// choices left on this phone, so real records start clean. Runs once per phone.
const DATA_VERSION_KEY = 'mp_data_version';
const DATA_VERSION = 'production-1';
try {
  if (typeof localStorage !== 'undefined' && localStorage.getItem(DATA_VERSION_KEY) !== DATA_VERSION) {
    ['mp_punches_store', 'mp_geo_mode', 'mp_mock_ssid'].forEach((k) => localStorage.removeItem(k));
    localStorage.setItem(DATA_VERSION_KEY, DATA_VERSION);
  }
} catch {}

function getLocalPunches(): any[] {
  try {
    return JSON.parse(localStorage.getItem(PUNCHES_STORAGE_KEY) || '[]');
  } catch {
    return [];
  }
}

function saveLocalPunches(punches: any[]) {
  try {
    localStorage.setItem(PUNCHES_STORAGE_KEY, JSON.stringify(punches));
  } catch {}
}

// Staff list and settings saved on this device, so owner edits (wages, salaries, settings) stick.
const EMPLOYEES_STORAGE_KEY = 'mp_employees_store';
const SETTINGS_STORAGE_KEY = 'mp_settings_store';

// Removed staff stay in storage (their punches and pay history are kept) but are hidden from lists.
function getLocalEmployees(includeDeleted = false): Employee[] {
  let list: Employee[] = DEFAULT_STAFF;
  try {
    const saved = JSON.parse(localStorage.getItem(EMPLOYEES_STORAGE_KEY) || 'null');
    if (Array.isArray(saved) && saved.length > 0) list = saved;
  } catch {}
  return includeDeleted ? list : list.filter((e) => !e.is_deleted);
}

function saveLocalEmployees(list: Employee[]) {
  try {
    localStorage.setItem(EMPLOYEES_STORAGE_KEY, JSON.stringify(list));
  } catch {}
}

const LEAVES_STORAGE_KEY = 'mp_leaves_store';
const PUNCHREQ_STORAGE_KEY = 'mp_punchreq_store';

function readList(key: string): any[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
function writeList(key: string, list: any[]) {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch {}
}
function withNames(req: any) {
  const emp = getLocalEmployees(true).find((e) => e.id === req.employee_id);
  return { ...req, employee_name: emp?.name || 'Staff', employee_role: emp?.role || '', employee_phone: emp?.phone || '' };
}
function newId(): number {
  return Date.now() * 100 + Math.floor(Math.random() * 100);
}

function getLocalSettings(): Settings {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) || 'null');
    if (saved && typeof saved === 'object') return { ...DEFAULT_SETTINGS, ...saved };
  } catch {}
  return DEFAULT_SETTINGS;
}

function saveLocalSettings(settings: Settings) {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {}
}

function daysInMonthOf(month: string): number {
  const [y, m] = month.split('-').map(Number);
  return new Date(y, m, 0).getDate();
}

function minutesOfDay(hhmm: string): number {
  const [h, m] = (hhmm || '00:00').split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

// Builds the owner's month grid from the punches saved with their dates, so past days stay on record.
function computeLocalMonthDayMap(month: string): Record<string, DayRecord> {
  const monthPunches = getLocalPunches().filter((p) => typeof p.date === 'string' && p.date.startsWith(month));
  const keys = Array.from(new Set(monthPunches.map((p) => `${p.employee_id}_${p.date}`)));
  const dayMap: Record<string, DayRecord> = {};

  keys.forEach((key, idx) => {
    const [empIdStr, date] = key.split('_');
    const employeeId = Number(empIdStr);
    const state = computeLocalDayState(employeeId, date);
    if (!state.shiftStart) return;

    const lateBy = state.isLate ? state.lateMinutes : 0;
    const isLate = state.isLate;

    let breakMinutes = 0;
    if (state.breakStart) {
      const endMs = state.breakEnd ? new Date(state.breakEnd).getTime() : Date.now();
      breakMinutes = Math.max(0, Math.round((endMs - new Date(state.breakStart).getTime()) / 60000));
    }

    dayMap[key] = {
      id: idx + 1,
      employee_id: employeeId,
      date,
      status: isLate ? 'late' : 'present',
      deduction: 'none',
      is_late: isLate ? 1 : 0,
      late_minutes: isLate ? lateBy : 0,
      break_taken_minutes: breakMinutes,
      break_skipped: state.breakSkipped ? 1 : 0,
      manual_override: 0,
      notes: null,
      punches: state.punches as any
    };
  });

  return dayMap;
}

export const getCurrentMonthStr = (): string => getTodayDateStr().slice(0, 7);

// The shared store sends this month and last month by default; older months are fetched when opened.
const loadedMonths = new Set<string>();
async function loadMonthIfOld(month: string) {
  const cur = getCurrentMonthStr();
  const [y, m] = cur.split('-').map(Number);
  const prev = new Date(y, m - 2, 1);
  const prevStr = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}`;
  if (month === cur || month === prevStr || loadedMonths.has(month) || !sync.isShared()) return;
  loadedMonths.add(month);
  await sync.pull([month]);
}

export const getTodayDateStr = (): string => {
  const d = new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

function computeLocalDayState(employeeId: number, date: string = getTodayDateStr()): DayState {
  const punches = getLocalPunches().filter((p) => p.employee_id === employeeId && p.date === date);
  const checkIn = punches.find((p) => p.type === 'check_in');
  const checkOut = punches.find((p) => p.type === 'check_out');
  const breakStart = [...punches].reverse().find((p) => p.type === 'start_break');
  const breakEnd = [...punches].reverse().find((p) => p.type === 'end_break');

  const nowMs = Date.now();
  const emp = getLocalEmployees(true).find((e) => e.id === employeeId);
  const settings = getLocalSettings();
  const shift = shiftFor(emp, settings);
  const brk = breakFor(emp, settings);
  let status: 'NOT_STARTED' | 'ON_SHIFT' | 'ON_BREAK' | 'ENDED' = 'NOT_STARTED';
  let shiftStart = checkIn?.timestamp || null;
  let shiftEnd = checkOut?.timestamp || null;
  let bStart = breakStart?.timestamp || null;
  let bEnd = breakEnd?.timestamp || null;
  let breakUsed = Boolean(bStart);
  let workedSeconds = 0;
  let breakRemainingSeconds = 0;
  const maxBreakSec = (brk.minutes || 0) * 60; // this person's own break length

  if (checkOut) {
    status = 'ENDED';
  } else if (bStart) {
    const bStartMs = new Date(bStart).getTime();
    if (bEnd) {
      status = 'ON_SHIFT';
    } else {
      const elapsedBreakSec = Math.max(0, Math.floor((nowMs - bStartMs) / 1000));
      if (elapsedBreakSec >= maxBreakSec) {
        status = 'ON_SHIFT';
        bEnd = new Date(bStartMs + maxBreakSec * 1000).toISOString();
        breakRemainingSeconds = 0;
      } else {
        status = 'ON_BREAK';
        breakRemainingSeconds = maxBreakSec - elapsedBreakSec;
      }
    }
  } else if (checkIn) {
    status = 'ON_SHIFT';
  } else {
    status = 'NOT_STARTED';
  }

  if (shiftStart) {
    const startMs = new Date(shiftStart).getTime();
    const endMs = shiftEnd ? new Date(shiftEnd).getTime() : nowMs;
    let breakDurationMs = 0;
    if (bStart) {
      const bStartMs = new Date(bStart).getTime();
      const bEndMs = bEnd ? new Date(bEnd).getTime() : Math.min(nowMs, bStartMs + maxBreakSec * 1000);
      breakDurationMs = Math.max(0, bEndMs - bStartMs);
    }
    if (status === 'ON_BREAK') {
      const bStartMs = new Date(bStart).getTime();
      workedSeconds = Math.max(0, Math.floor((bStartMs - startMs) / 1000));
    } else {
      workedSeconds = Math.max(0, Math.floor((endMs - startMs - breakDurationMs) / 1000));
    }
  }

  // Late is judged against this person's own shift start, plus the grace minutes.
  let isLate = false;
  let lateMinutes = 0;
  if (shiftStart) {
    const ci = new Date(shiftStart);
    const lateBy = ci.getHours() * 60 + ci.getMinutes() - minutesOfDay(shift.start) - (settings.grace_minutes || 0);
    if (lateBy > 0) {
      isLate = true;
      lateMinutes = lateBy;
    }
  }

  return {
    status,
    shiftStart,
    breakStart: bStart,
    breakEnd: bEnd,
    breakUsed,
    shiftEnd,
    workedSeconds,
    breakRemainingSeconds,
    date,
    isLate,
    lateMinutes,
    isHalfDay: false,
    deduction: 'none',
    breakSkipped: Boolean(checkOut && !bStart && brk.allowed),
    breakAllowed: brk.allowed,
    breakMinutes: brk.minutes,
    scheduledBreakStart: brk.start,
    scheduledStart: shift.start,
    scheduledEnd: shift.end,
    employee: emp,
    punches
  };
}

function computeLocalRoster(date: string = getTodayDateStr()): RosterResponse {
  let onFloor = 0;
  let onBreak = 0;
  let notInYet = 0;
  let onLeave = 0;

  const activeStaff = getLocalEmployees().filter((e) => e.is_active !== 0);
  const roster = activeStaff.map((emp) => {
    const state = computeLocalDayState(emp.id, date);

    let mappedStatus: 'not_in_yet' | 'on_floor' | 'on_break' | 'checked_out' | 'on_leave' = 'not_in_yet';
    if (state.status === 'ENDED') {
      mappedStatus = 'checked_out';
    } else if (state.status === 'ON_BREAK') {
      mappedStatus = 'on_break';
      onBreak++;
    } else if (state.status === 'ON_SHIFT') {
      mappedStatus = 'on_floor';
      onFloor++;
    } else {
      mappedStatus = 'not_in_yet';
      notInYet++;
    }

    return {
      id: emp.id,
      name: emp.name,
      phone: emp.phone,
      role: emp.role,
      avatarColor: emp.avatar_color,
      payType: emp.pay_type,
      dailyWage: emp.daily_wage,
      monthlySalary: emp.monthly_salary,
      bonusPreference: emp.bonus_preference,
      status: mappedStatus,
      dayStateStatus: state.status,
      shiftStart: state.shiftStart,
      shiftEnd: state.shiftEnd,
      breakStart: state.breakStart,
      breakEnd: state.breakEnd,
      breakUsed: state.breakUsed,
      checkInTime: state.shiftStart,
      checkInSource: 'app' as const,
      checkOutTime: state.shiftEnd,
      checkOutSource: 'app' as const,
      breakStartTime: state.breakStart,
      breakSecondsLeft: state.breakRemainingSeconds,
      workedSeconds: state.workedSeconds,
      isLate: state.isLate,
      lateMinutes: state.lateMinutes,
      isHalfDay: state.isHalfDay,
      breakSkipped: state.breakSkipped,
      dayRecord: null,
      punches: state.punches
    };
  });

  return {
    date,
    summary: {
      onFloor,
      onBreak,
      notInYet,
      onLeave,
      total: activeStaff.length
    },
    roster
  };
}

async function handleResponse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(errorData.error || `HTTP error ${res.status}`);
  }
  return res.json();
}

export const api = {
  // Settings
  async getSettings(): Promise<Settings> {
    try {
      const res = await fetch(`${API_BASE}/settings`);
      return await handleResponse<Settings>(res);
    } catch {
      return getLocalSettings();
    }
  },

  async updateSettings(data: Partial<Settings>): Promise<Settings> {
    try {
      const res = await fetch(`${API_BASE}/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
      });
      return await handleResponse<Settings>(res);
    } catch {
      const next = { ...getLocalSettings(), ...data } as Settings;
      saveLocalSettings(next);
      sync.share('settings', next);
      return next;
    }
  },

  // Branch Locations
  async getLocations(): Promise<CafeLocation[]> {
    try {
      const res = await fetch(`${API_BASE}/locations`);
      return await handleResponse<CafeLocation[]>(res);
    } catch {
      return [
        {
          id: 1,
          name: 'Sparta Building (Main Branch)',
          lat: getLocalSettings().store_lat,
          lng: getLocalSettings().store_lng,
          radius: getLocalSettings().geofence_radius,
          is_primary: 1
        }
      ];
    }
  },

  async createLocation(payload: Partial<CafeLocation>): Promise<CafeLocation> {
    const res = await fetch(`${API_BASE}/locations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    return handleResponse<CafeLocation>(res);
  },

  async updateLocation(id: number, payload: Partial<CafeLocation>): Promise<CafeLocation> {
    const res = await fetch(`${API_BASE}/locations/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    return handleResponse<CafeLocation>(res);
  },

  async deleteLocation(id: number): Promise<{ success: boolean }> {
    const res = await fetch(`${API_BASE}/locations/${id}`, {
      method: 'DELETE'
    });
    return handleResponse(res);
  },

  // Holidays (Section 4)
  async getHolidays(year?: string, month?: string): Promise<Holiday[]> {
    try {
      const params = new URLSearchParams();
      if (year) params.set('year', year);
      if (month) params.set('month', month);
      const res = await fetch(`${API_BASE}/holidays?${params.toString()}`);
      return await handleResponse<Holiday[]>(res);
    } catch {
      return DEFAULT_HOLIDAYS;
    }
  },

  async createHoliday(payload: Partial<Holiday>): Promise<Holiday> {
    const res = await fetch(`${API_BASE}/holidays`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    return handleResponse<Holiday>(res);
  },

  async updateHoliday(id: number, payload: Partial<Holiday>): Promise<Holiday> {
    const res = await fetch(`${API_BASE}/holidays/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    return handleResponse<Holiday>(res);
  },

  async deleteHoliday(id: number): Promise<{ success: boolean }> {
    const res = await fetch(`${API_BASE}/holidays/${id}`, {
      method: 'DELETE'
    });
    return handleResponse(res);
  },

  // Owner Auth
  async changeOwnerPassword(currentPassword: string, newPassword: string): Promise<{ success: boolean }> {
    if (sync.isShared()) {
      await sync.changePassword(currentPassword, newPassword);
      return { success: true };
    }
    const settings = getLocalSettings();
    if (currentPassword !== settings.owner_password) throw new Error('Current password is wrong');
    saveLocalSettings({ ...settings, owner_password: newPassword });
    return { success: true };
  },

  async ownerLogin(password: string): Promise<{ authenticated: boolean; user: any }> {
    // With the shared store the password is checked on the server, never on the phone.
    const remote = await sync.ownerLogin(password);
    if (remote.shared) {
      return remote.ok
        ? { authenticated: true, user: { role: 'owner', name: getLocalSettings().owner_name } }
        : { authenticated: false, user: null };
    }
    try {
      const res = await fetch(`${API_BASE}/auth/owner-login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password })
      });
      return await handleResponse(res);
    } catch {
      const settings = getLocalSettings();
      if (password === settings.owner_password) {
        return {
          authenticated: true,
          user: { role: 'owner', name: settings.owner_name }
        };
      }
      return { authenticated: false, user: null };
    }
  },

  // Employees
  async getEmployees(): Promise<Employee[]> {
    const leaves = readList(LEAVES_STORAGE_KEY).filter((l) => l.status === 'pending');
    return getLocalEmployees().map((e) => ({
      ...e,
      pendingLeaves: leaves
        .filter((l) => l.employee_id === e.id)
        .sort((a, b) => String(a.start_date).localeCompare(String(b.start_date)))
    }));
  },

  async createEmployee(data: Partial<Employee>): Promise<Employee> {
    try {
      const res = await fetch(`${API_BASE}/employees`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
      });
      return await handleResponse<Employee>(res);
    } catch {
      const list = getLocalEmployees(true);
      const nextId = list.reduce((max, e) => Math.max(max, e.id), 0) + 1;
      const created = {
        ...DEFAULT_STAFF[0],
        phone: '',
        pin: '',
        daily_wage: 0,
        monthly_salary: 0,
        ...data,
        id: nextId,
        is_active: 1,
        break_bank_skipped: 0,
        bonus_holidays_earned: 0,
        bonus_holidays_used: 0,
        breakBank: { totalSkipped: 0, totalRedeemed: 0, available: 0, needed: 4, canRedeem: false },
        pendingLeaves: []
      } as Employee;
      saveLocalEmployees([...list, created]);
      sync.share('employees', created);
      return created;
    }
  },

  async updateEmployee(id: number, data: Partial<Employee>): Promise<Employee> {
    try {
      const res = await fetch(`${API_BASE}/employees/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
      });
      return await handleResponse<Employee>(res);
    } catch {
      const list = getLocalEmployees(true);
      const current = list.find((e) => e.id === id);
      if (!current) throw new Error('Staff member not found');
      const updated = { ...current, ...data, id } as Employee;
      saveLocalEmployees(list.map((e) => (e.id === id ? updated : e)));
      sync.share('employees', updated);
      return updated;
    }
  },

  // Owner removes a staff member. Past punches and pay history are kept.
  async deleteEmployee(id: number): Promise<{ success: boolean }> {
    try {
      const res = await fetch(`${API_BASE}/employees/${id}`, { method: 'DELETE' });
      return await handleResponse<{ success: boolean }>(res);
    } catch {
      const list = getLocalEmployees(true);
      if (!list.some((e) => e.id === id)) throw new Error('Staff member not found');
      const removed = { ...list.find((e) => e.id === id)!, is_deleted: 1, is_active: 0 };
      saveLocalEmployees(list.map((e) => (e.id === id ? removed : e)));
      sync.share('employees', removed);
      return { success: true };
    }
  },

  // Roster & Today State (Section 1)
  async getTodayRoster(date: string = getTodayDateStr()): Promise<RosterResponse> {
    try {
      const res = await fetch(`${API_BASE}/roster/today?date=${date}`);
      return await handleResponse<RosterResponse>(res);
    } catch {
      return computeLocalRoster(date);
    }
  },

  async getTodayState(employeeId: number, date: string = getTodayDateStr()): Promise<DayState> {
    try {
      const res = await fetch(`${API_BASE}/today/${employeeId}?date=${date}`);
      return await handleResponse<DayState>(res);
    } catch {
      return computeLocalDayState(employeeId, date);
    }
  },

  // Section 1: Unified Punch Submission
  async submitPunch(payload: {
    employeeId?: number;
    employee_id?: number;
    action?: string;
    type?: string;
    lat?: number;
    lng?: number;
    accuracy?: number;
    source?: 'app' | 'manual';
    notes?: string;
    reason?: string;
    time?: string;
    custom_time?: string;
    date?: string;
  }): Promise<DayState & { success: boolean; punch?: any }> {
    const empId = payload.employeeId || payload.employee_id!;
    const action = payload.action || payload.type!;
    const body = {
      employeeId: empId,
      action,
      source: payload.source || 'app',
      lat: payload.lat,
      lng: payload.lng,
      accuracy: payload.accuracy,
      notes: payload.notes,
      reason: payload.reason,
      time: payload.time || payload.custom_time,
      date: payload.date || getTodayDateStr()
    };

    try {
      const res = await fetch(`${API_BASE}/punch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      return await handleResponse<DayState & { success: boolean; punch?: any }>(res);
    } catch (err: any) {
      // Local fallback simulation
      const punches = getLocalPunches();
      const timestamp = body.time || new Date().toISOString();
      // Live punches use the phone's local date (IST), manual punches use the date the owner picked.
      const date = body.time ? body.time.slice(0, 10) : body.date;

      const normAction = action.toLowerCase().replace(/_/g, '');
      let punchType = 'check_in';
      if (normAction === 'startshift' || normAction === 'checkin') punchType = 'check_in';
      else if (normAction === 'startbreak') punchType = 'start_break';
      else if (normAction === 'endbreak') punchType = 'end_break';
      else if (normAction === 'endshift' || normAction === 'checkout') punchType = 'check_out';

      if (punchType === 'start_break') {
        const who = getLocalEmployees(true).find((e) => e.id === empId);
        if (!breakFor(who, getLocalSettings()).allowed) throw new Error('No break is set for you. Ask the owner.');
      }

      const newPunch = {
        id: newId(),
        employee_id: empId,
        type: punchType,
        timestamp,
        date,
        lat: payload.lat,
        lng: payload.lng,
        accuracy: payload.accuracy,
        notes: payload.notes || payload.reason || 'Local Punch'
      };

      punches.push(newPunch);
      saveLocalPunches(punches);
      sync.share('punches', newPunch);

      const state = computeLocalDayState(empId, date);
      return {
        success: true,
        ...state,
        punch: newPunch
      };
    }
  },

  async submitManualPunch(payload: {
    employee_id: number;
    type: 'check_in' | 'start_break' | 'end_break' | 'check_out';
    date: string;
    time: string;
    reason?: string;
  }): Promise<{ success: boolean; message: string }> {
    return this.submitPunch({
      employeeId: payload.employee_id,
      action: payload.type,
      source: 'manual',
      time: `${payload.date}T${payload.time.length === 5 ? payload.time + ':00' : payload.time}`,
      reason: payload.reason
    }).then(() => ({ success: true, message: 'Punch recorded' }));
  },

  // Punch Fix Requests
  async submitPunchRequest(payload: {
    employee_id: number;
    type: 'check_in' | 'start_break' | 'end_break' | 'check_out';
    date: string;
    time: string;
    reason: string;
  }): Promise<{ success: boolean; requestId: number }> {
    const request = {
      id: newId(),
      employee_id: payload.employee_id,
      type: payload.type,
      date: payload.date,
      time: payload.time,
      reason: payload.reason || '',
      status: 'pending',
      created_at: new Date().toISOString()
    };
    writeList(PUNCHREQ_STORAGE_KEY, [...readList(PUNCHREQ_STORAGE_KEY), request]);
    sync.share('punchRequests', request);
    return { success: true, requestId: request.id };
  },

  async reviewPunchRequest(id: number, status: 'approved' | 'denied'): Promise<{ success: boolean }> {
    const list = readList(PUNCHREQ_STORAGE_KEY);
    const req = list.find((r) => r.id === id);
    if (!req) throw new Error('Request not found');
    const updated = { ...req, status, reviewed_by: 'Owner', reviewed_at: new Date().toISOString() };
    writeList(PUNCHREQ_STORAGE_KEY, list.map((r) => (r.id === id ? updated : r)));
    sync.share('punchRequests', updated);
    if (status === 'approved') {
      // Add the punch the staff member asked for, at the date and time they gave.
      const [y, m, d] = String(req.date).split('-').map(Number);
      const [hh, mm] = String(req.time).split(':').map(Number);
      const punch = {
        id: newId(),
        employee_id: req.employee_id,
        type: req.type,
        timestamp: new Date(y, m - 1, d, hh, mm).toISOString(),
        date: req.date,
        source: 'manual',
        notes: `Approved fix request: ${req.reason || ''}`.slice(0, 300)
      };
      saveLocalPunches([...getLocalPunches(), punch]);
      sync.share('punches', punch);
    }
    return { success: true };
  },

  // Unified Inbox
  async getInbox(): Promise<UnifiedInboxResponse> {
    try {
      const res = await fetch(`${API_BASE}/inbox`);
      return await handleResponse<UnifiedInboxResponse>(res);
    } catch {
      const leaveRequests = readList(LEAVES_STORAGE_KEY).filter((l) => l.status === 'pending').map(withNames);
      const punchRequests = readList(PUNCHREQ_STORAGE_KEY).filter((r) => r.status === 'pending').map(withNames);
      return {
        totalCount: leaveRequests.length + punchRequests.length,
        leaveRequests,
        punchRequests,
        autoCheckouts: []
      };
    }
  },

  async reviewAutoCheckout(id: number): Promise<{ success: boolean }> {
    const res = await fetch(`${API_BASE}/inbox/auto-checkout/${id}`, {
      method: 'PUT'
    });
    return handleResponse(res);
  },

  // Attendance Month & Day
  async getMonthAttendance(month: string = getCurrentMonthStr()): Promise<{
    month: string;
    employees: Employee[];
    dayMap: Record<string, DayRecord>;
    pendingLeaves?: LeaveRequest[];
    holidays?: Holiday[];
  }> {
    await loadMonthIfOld(month);
    try {
      const res = await fetch(`${API_BASE}/attendance/month?month=${month}`);
      return await handleResponse(res);
    } catch {
      return {
        month,
        employees: (() => {
          const dayMap = computeLocalMonthDayMap(month);
          const worked = new Set(Object.values(dayMap).map((d) => d.employee_id));
          return getLocalEmployees(true).filter((e) => !e.is_deleted || worked.has(e.id));
        })(),
        dayMap: computeLocalMonthDayMap(month),
        pendingLeaves: [],
        holidays: DEFAULT_HOLIDAYS
      };
    }
  },

  async updateAttendanceDay(payload: {
    employee_id: number;
    date: string;
    status: string;
    deduction: string;
    is_late: boolean;
    break_skipped?: boolean;
    notes?: string;
    check_in_time?: string;
    check_out_time?: string;
  }): Promise<{ success: boolean; day: DayRecord }> {
    const res = await fetch(`${API_BASE}/attendance/day`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    return handleResponse(res);
  },

  // Payroll (Section 8 Accounting Statement)
  async getMonthPayroll(month: string = getCurrentMonthStr()): Promise<PayrollMonthResponse> {
    await loadMonthIfOld(month);
    try {
      const res = await fetch(`${API_BASE}/payroll/month?month=${month}`);
      return await handleResponse<PayrollMonthResponse>(res);
    } catch {
      // Real figures from this month's saved punches. Amounts stay 0 until the owner sets each wage or salary.
      const daysInMonth = daysInMonthOf(month);
      const dayMap = computeLocalMonthDayMap(month);
      const monthHolidays = DEFAULT_HOLIDAYS.filter((h) => h.date.startsWith(month));
      const quota = getLocalSettings().paid_leaves_per_month || 3;
      // Current staff, plus anyone removed or inactive who still has days on record this month.
      const workedIds = new Set(Object.values(dayMap).map((d) => d.employee_id));
      const records = getLocalEmployees(true)
        .filter((e) => (e.is_active !== 0 && !e.is_deleted) || workedIds.has(e.id))
        .map((emp) => {
          const presentDays = Object.values(dayMap).filter((d) => d.employee_id === emp.id).length;
          const dailyRate = emp.pay_type === 'daily'
            ? emp.daily_wage || 0
            : Math.round((emp.monthly_salary || 0) / daysInMonth);
          const gross = emp.pay_type === 'daily' ? presentDays * dailyRate : emp.monthly_salary || 0;
          return {
            employeeId: emp.id,
            employeeName: emp.name,
            role: emp.role,
            payType: emp.pay_type,
            baseSalary: emp.monthly_salary || 0,
            dailyWage: emp.daily_wage || 0,
            dailyRate,
            halfDayRate: Math.round(dailyRate / 2),
            workingDays: daysInMonth,
            presentDays,
            paidLeavesUsed: 0,
            paidLeavesLeft: emp.paid_leaves_quota ?? quota,
            totalPaidLeavesQuota: emp.paid_leaves_quota ?? quota,
            availableBonusHolidays: emp.bonus_holidays_earned || 0,
            holidayDaysCount: monthHolidays.length,
            unpaidDaysCount: 0,
            halfDaysCount: 0,
            grossSalary: gross,
            unpaidDaysDeductionAmount: 0,
            halfDaysDeductionAmount: 0,
            totalDeductions: 0,
            netSalary: gross,
            breaksBanked: emp.break_bank_skipped || 0,
            breakBankRemainder: (emp.break_bank_skipped || 0) % 4
          };
        });

      const totalGross = records.reduce((s, r) => s + r.grossSalary, 0);
      const totalNet = records.reduce((s, r) => s + r.netSalary, 0);

      return {
        month,
        daysInMonth,
        isFinalized: false,
        finalizedAt: null,
        summary: {
          totalGross,
          totalDeductions: 0,
          totalBonus: 0,
          totalNetPayable: totalNet
        },
        totals: {
          totalGross,
          totalDeductions: 0,
          totalBonus: 0,
          totalNetPayable: totalNet,
          totalBase: totalGross,
          totalNet
        },
        holidays: DEFAULT_HOLIDAYS,
        records,
        employees: records
      };
    }
  },

  async finalizePayroll(month: string): Promise<{ success: boolean; month: string; isFinalized: boolean }> {
    const res = await fetch(`${API_BASE}/payroll/finalize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ month })
    });
    return handleResponse(res);
  },

  // Leaves
  async getLeaveRequests(employeeId?: number): Promise<LeaveRequest[]> {
    return readList(LEAVES_STORAGE_KEY)
      .filter((l) => !employeeId || l.employee_id === employeeId)
      .map(withNames)
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  },

  async submitLeaveRequest(payload: {
    employee_id: number;
    start_date: string;
    end_date: string;
    reason?: string;
    is_paid?: boolean;
  }): Promise<{ success: boolean; requestId: number; isPaid: number; daysCount: number }> {
    const start = new Date(`${payload.start_date}T00:00:00`);
    const end = new Date(`${payload.end_date}T00:00:00`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) {
      throw new Error('Please pick a valid start and end date');
    }
    const daysCount = Math.round((end.getTime() - start.getTime()) / 86400000) + 1;
    const isPaid = payload.is_paid === false ? 0 : 1;
    const request = {
      id: newId(),
      employee_id: payload.employee_id,
      start_date: payload.start_date,
      end_date: payload.end_date,
      days_count: daysCount,
      reason: payload.reason || '',
      is_paid: isPaid,
      status: 'pending',
      created_at: new Date().toISOString()
    };
    writeList(LEAVES_STORAGE_KEY, [...readList(LEAVES_STORAGE_KEY), request]);
    sync.share('leaveRequests', request);
    return { success: true, requestId: request.id, isPaid, daysCount };
  },

  async reviewLeaveRequest(id: number, status: 'approved' | 'denied'): Promise<{ success: boolean }> {
    const list = readList(LEAVES_STORAGE_KEY);
    const req = list.find((r) => r.id === id);
    if (!req) throw new Error('Leave request not found');
    const updated = { ...req, status, reviewed_by: 'Owner', reviewed_at: new Date().toISOString() };
    writeList(LEAVES_STORAGE_KEY, list.map((r) => (r.id === id ? updated : r)));
    sync.share('leaveRequests', updated);
    return { success: true };
  },

  // Audit Log
  async getAuditLog(): Promise<AuditLogEntry[]> {
    const res = await fetch(`${API_BASE}/audit-log`);
    return handleResponse<AuditLogEntry[]>(res);
  },

  // CSV Attendance Export
  getAttendanceCsvUrl(date?: string, month?: string): string {
    const params = new URLSearchParams();
    if (date) params.set('date', date);
    if (month) params.set('month', month);
    return `${API_BASE}/attendance/export-csv?${params.toString()}`;
  },

  async downloadAttendanceCsv(date?: string, month?: string): Promise<void> {
    try {
      const url = this.getAttendanceCsvUrl(date, month);
      const res = await fetch(url);
      if (!res.ok) throw new Error('Failed to download CSV from backend');
      const blob = await res.blob();
      const downloadUrl = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = downloadUrl;
      a.download = date ? `Meats_and_Plants_Attendance_${date}.csv` : `Meats_and_Plants_Attendance_${month || getCurrentMonthStr()}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(downloadUrl);
    } catch {
      const roster = computeLocalRoster(date || getTodayDateStr());
      const headers = ['Employee Name', 'Role', 'Status', 'Check In', 'Check Out', 'Worked Hours', 'Date'];
      const rows = roster.roster.map((r) => [
        `"${r.name}"`,
        `"${r.role}"`,
        `"${r.status}"`,
        `"${r.checkInTime || '-'}"`,
        `"${r.checkOutTime || '-'}"`,
        `"${(r.workedSeconds / 3600).toFixed(2)}"`,
        `"${roster.date}"`
      ]);
      const csvContent = [headers.join(','), ...rows.map((e) => e.join(','))].join('\n');
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const downloadUrl = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = downloadUrl;
      a.download = date ? `Meats_and_Plants_Attendance_${date}.csv` : `Meats_and_Plants_Attendance_${month || getCurrentMonthStr()}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(downloadUrl);
    }
  }
};
