// The café works past midnight, so its day runs until 5 am: a shift that ends after midnight
// stays on the date it started.
export const CAFE_DAY_STARTS_HOUR = 5;

const two = (n: number) => String(n).padStart(2, '0');

// The working date (YYYY-MM-DD) of a moment.
export function cafeDate(at: Date = new Date()): string {
  const d = new Date(at.getTime() - CAFE_DAY_STARTS_HOUR * 3600 * 1000);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

// The real moment of a clock time on a working date: times before 5 am fall on the next calendar date.
export function cafeTimestamp(date: string, hhmm: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  return new Date(y, m - 1, hh < CAFE_DAY_STARTS_HOUR ? d + 1 : d, hh, mm);
}

// Minutes since the working date's midnight, so 12:30 am counts as later than any evening time.
export function cafeMinutes(hours: number, minutes: number): number {
  return (hours < CAFE_DAY_STARTS_HOUR ? hours + 24 : hours) * 60 + minutes;
}
