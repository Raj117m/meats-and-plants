import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';

// The café closes at midnight or later, so a shift's end often falls on the next calendar date.
const mem = new Map<string, string>();
let api: typeof import('./api').api;

// 6 December 2026 is the working day in these tests; hour 24+ means after midnight.
// Times are Indian time, whatever timezone the machine running the tests is in.
const ist = (day: number, h: number, m = 0) => new Date(Date.UTC(2026, 11, day, h, m) - 330 * 60 * 1000);
const at = (day: number, h: number, m = 0) => vi.setSystemTime(ist(day, h, m));
const types = () => JSON.parse(mem.get('mp_punches_store') || '[]').map((p: any) => `${p.type}@${p.date}`);

beforeAll(async () => {
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k)
  });
  vi.stubGlobal('window', { dispatchEvent: () => true, addEventListener: () => {} });
  vi.stubGlobal('fetch', async () => {
    throw new Error('offline');
  });
  vi.useFakeTimers({ toFake: ['Date'] });
  ({ api } = await import('./api'));
});

beforeEach(() => mem.clear());

describe('a shift that ends after midnight', () => {
  it('can still be ended at 12:10 am, and the next day starts clean', async () => {
    at(6, 12);
    await api.submitPunch({ employeeId: 1, action: 'startShift' });
    at(7, 0, 10);
    expect((await api.getTodayState(1)).status).toBe('ON_SHIFT');
    await api.submitPunch({ employeeId: 1, action: 'endShift' });
    expect(types()).toEqual(['check_in@2026-12-06', 'check_out@2026-12-06']);
    expect((await api.getTodayState(1)).status).toBe('ENDED');
    at(7, 12);
    expect((await api.getTodayState(1)).status).toBe('NOT_STARTED');
  });

  it('changes day at 5 am', async () => {
    const { getTodayDateStr } = await import('./api');
    at(7, 4, 59);
    expect(getTodayDateStr()).toBe('2026-12-06');
    at(7, 5, 0);
    expect(getTodayDateStr()).toBe('2026-12-07');
  });

  it('puts an owner manual punch at 12:30 am at the end of the chosen day', async () => {
    at(6, 12);
    await api.submitPunch({ employeeId: 1, action: 'startShift' });
    at(7, 11);
    await api.submitManualPunch({ employee_id: 1, type: 'check_out', date: '2026-12-06', time: '00:30' });
    const state = await api.getTodayState(1, '2026-12-06');
    expect(new Date(state.shiftEnd!).getTime()).toBe(ist(7, 0, 30).getTime());
    expect(state.workedSeconds).toBeGreaterThan(8 * 3600);
  });

  it('does the same for an approved punch fix request', async () => {
    at(6, 12);
    await api.submitPunch({ employeeId: 1, action: 'startShift' });
    at(7, 11);
    const { requestId } = await api.submitPunchRequest({
      employee_id: 1,
      type: 'check_out',
      date: '2026-12-06',
      time: '00:00',
      reason: 'forgot'
    });
    await api.reviewPunchRequest(requestId, 'approved');
    const state = await api.getTodayState(1, '2026-12-06');
    expect(new Date(state.shiftEnd!).getTime()).toBe(ist(7, 0, 0).getTime());
  });

  it('names the right weekday in Indian time, even just after midnight and before 5 am', async () => {
    const { cafeDate, cafeDayLabel } = await import('./utils/cafeDay');
    const { formatDateReadable } = await import('./utils/time');
    // Saturday 26 Dec 2026, 12:30 am in India: still the café's Friday (the day ends at 5 am)
    expect(cafeDate(ist(26, 0, 30))).toBe('2026-12-25');
    expect(cafeDayLabel(cafeDate(ist(26, 0, 30)))).toMatch(/^Friday/);
    // Saturday 26 Dec 2026, 5:00 am and midday: Saturday
    expect(cafeDayLabel(cafeDate(ist(26, 5, 0)))).toMatch(/^Saturday/);
    expect(cafeDayLabel(cafeDate(ist(26, 12, 0)))).toMatch(/^Saturday/);
    // A plain date is a calendar date: it keeps its weekday on any device
    expect(formatDateReadable('2026-12-26')).toMatch(/^Sat/);
  });

  it('counts a clock-in after midnight as very late, not early', async () => {
    at(7, 0, 30);
    await api.submitPunch({ employeeId: 1, action: 'startShift' });
    expect((await api.getTodayState(1)).isLate).toBe(true);
  });
});
