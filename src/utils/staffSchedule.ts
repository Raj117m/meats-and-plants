import { Employee, Settings } from '../types';

type EmpLike = Partial<Employee> | null | undefined;
type SettingsLike = Partial<Settings> | null | undefined;

// Each person's own shift time, set by the owner. Empty falls back to the shop default.
export function shiftFor(emp: EmpLike, settings: SettingsLike): { start: string; end: string } {
  return {
    start: (emp && emp.shift_start) || (settings && settings.shift_start) || '12:00',
    end: (emp && emp.shift_end) || (settings && settings.shift_end) || '00:00'
  };
}

// Whether this person gets a break, and how long it is.
export function breakFor(emp: EmpLike, settings: SettingsLike): { allowed: boolean; minutes: number; start: string } {
  const allowed = !(emp && emp.has_break !== undefined && emp.has_break !== null && Number(emp.has_break) === 0);
  const own = emp && Number(emp.break_minutes) > 0 ? Number(emp.break_minutes) : 0;
  const minutes = own || (settings && settings.break_length_minutes) || 180;
  return { allowed, minutes: allowed ? minutes : 0, start: (allowed && emp && emp.break_start) || '' };
}

export function hhmmToMinutes(hhmm: string): number {
  const [h, m] = (hhmm || '00:00').split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

// Shift length in minutes; a shift that ends at or after midnight wraps to the next day.
export function shiftLengthMinutes(start: string, end: string): number {
  let diff = hhmmToMinutes(end) - hhmmToMinutes(start);
  if (diff <= 0) diff += 24 * 60;
  return diff;
}

// "3 PM", "12:30 PM"
export function hhmmTo12(hhmm: string): string {
  const total = hhmmToMinutes(hhmm);
  const h = Math.floor(total / 60) % 24;
  const m = total % 60;
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m ? `${h12}:${String(m).padStart(2, '0')} ${suffix}` : `${h12} ${suffix}`;
}

// "3-hour", "45-min", "1 hr 30 min"
export function breakLabel(minutes: number): string {
  if (minutes % 60 === 0) return `${minutes / 60}-hour`;
  if (minutes < 60) return `${minutes}-min`;
  return `${Math.floor(minutes / 60)} hr ${minutes % 60} min`;
}
