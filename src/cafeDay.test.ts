import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';

// The café closes at midnight or later, so a shift's end often falls on the next calendar date.
const mem = new Map<string, string>();
let api: typeof import('./api').api;

// 6 December 2026 is the working day in these tests; hour 24+ means after midnight.
const at = (day: number, h: number, m = 0) => vi.setSystemTime(new Date(2026, 11, day, h, m));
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
    expect(new Date(state.shiftEnd!).getTime()).toBe(new Date(2026, 11, 7, 0, 30).getTime());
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
    expect(new Date(state.shiftEnd!).getTime()).toBe(new Date(2026, 11, 7, 0, 0).getTime());
  });

  it('counts a clock-in after midnight as very late, not early', async () => {
    at(7, 0, 30);
    await api.submitPunch({ employeeId: 1, action: 'startShift' });
    expect((await api.getTodayState(1)).isLate).toBe(true);
  });
});
