// The café works past midnight, so its day runs until 5 am: a shift that ends after midnight
// stays on the date it started.
export const CAFE_DAY_STARTS_HOUR = 5;

// The café is in India. Every date and hour below is read in Indian time (UTC+5:30, no daylight saving),
// whatever timezone the phone or browser is set to, so staff and owner always see the same day.
export const CAFE_TZ = 'Asia/Kolkata';
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

const two = (n: number) => String(n).padStart(2, '0');

// Calendar parts of a moment as read on a clock in India.
export function istParts(at: Date = new Date()) {
  const d = new Date(at.getTime() + IST_OFFSET_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hours: d.getUTCHours(),
    minutes: d.getUTCMinutes()
  };
}

// The working date (YYYY-MM-DD) of a moment.
export function cafeDate(at: Date = new Date()): string {
  const p = istParts(new Date(at.getTime() - CAFE_DAY_STARTS_HOUR * 3600 * 1000));
  return `${p.year}-${two(p.month)}-${two(p.day)}`;
}

// The real moment of a clock time (in India) on a working date: times before 5 am fall on the next calendar date.
export function cafeTimestamp(date: string, hhmm: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  return new Date(Date.UTC(y, m - 1, hh < CAFE_DAY_STARTS_HOUR ? d + 1 : d, hh, mm) - IST_OFFSET_MS);
}

// Minutes since the working date's midnight, so 12:30 am counts as later than any evening time.
export function cafeMinutes(hours: number, minutes: number): number {
  return (hours < CAFE_DAY_STARTS_HOUR ? hours + 24 : hours) * 60 + minutes;
}

// A working date (YYYY-MM-DD) as a weekday and date, e.g. "Saturday, 26 Dec". Independent of the device timezone.
export function cafeDayLabel(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC'
  });
}

// True between midnight and 5 am in India, when the café's "today" is still yesterday's calendar date.
export function isAfterMidnightShift(at: Date = new Date()): boolean {
  return istParts(at).hours < CAFE_DAY_STARTS_HOUR;
}
