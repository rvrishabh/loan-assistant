/** Calendar dates are ISO 'YYYY-MM-DD' strings, handled in UTC. */
export type IsoDate = string;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function parseIso(d: IsoDate): { y: number; m: number; day: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  if (!match) throw new Error(`bad date ${d}`);
  return { y: Number(match[1]), m: Number(match[2]), day: Number(match[3]) };
}

export function toIso(y: number, m: number, day: number): IsoDate {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Add months, clamping the day to the end of the target month. */
export function addMonths(d: IsoDate, n: number): IsoDate {
  const { y, m, day } = parseIso(d);
  const idx = y * 12 + (m - 1) + n;
  const ny = Math.floor(idx / 12);
  const nm = (idx % 12) + 1;
  return toIso(ny, nm, Math.min(day, daysInMonth(ny, nm)));
}

export function addDays(d: IsoDate, n: number): IsoDate {
  const { y, m, day } = parseIso(d);
  const t = new Date(Date.UTC(y, m - 1, day + n));
  return toIso(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

export function daysBetween(from: IsoDate, to: IsoDate): number {
  const a = parseIso(from);
  const b = parseIso(to);
  return Math.round((Date.UTC(b.y, b.m - 1, b.day) - Date.UTC(a.y, a.m - 1, a.day)) / 86_400_000);
}

export function compareIso(a: IsoDate, b: IsoDate): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** 'Jan 1, 2027' */
export function formatDate(d: IsoDate): string {
  const { y, m, day } = parseIso(d);
  return `${MONTHS[m - 1]} ${day}, ${y}`;
}

/** 'January 1, 2027' — used in speech-friendly wording. */
export function formatDateLong(d: IsoDate): string {
  const { y, m, day } = parseIso(d);
  return `${MONTHS_LONG[m - 1]} ${day}, ${y}`;
}

export function todayIso(override?: string): IsoDate {
  if (override && /^\d{4}-\d{2}-\d{2}$/.test(override)) return override;
  return new Date().toISOString().slice(0, 10);
}

/** Resolve a user phrase like "January 15" to the next such date on or after `today`. */
export function nextOccurrence(month: number, day: number, today: IsoDate): IsoDate {
  const { y } = parseIso(today);
  const cand = toIso(y, month, Math.min(day, daysInMonth(y, month)));
  return cand >= today ? cand : toIso(y + 1, month, Math.min(day, daysInMonth(y + 1, month)));
}
