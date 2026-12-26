/** Calendar dates are plain `YYYY-MM-DD` text, so time zones cannot shift them. */
export type CalendarDate = string;

const DATE_TEXT = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isCalendarDate(value: string): boolean {
  if (!DATE_TEXT.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** The year in which the April-March financial year starts: 2027-03-31 is 2026. */
export function financialYearOf(date: CalendarDate): number {
  if (!isCalendarDate(date)) throw new RangeError(`Not a date: "${date}"`);
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  return month >= 4 ? year : year - 1;
}

/** 2026 becomes "26-27". */
export function financialYearLabel(startYear: number): string {
  const two = (y: number) => String(y % 100).padStart(2, '0');
  return `${two(startYear)}-${two(startYear + 1)}`;
}

/** Today's date in India, whatever time zone the machine uses. */
export function todayInIndia(now: Date = new Date()): CalendarDate {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}
