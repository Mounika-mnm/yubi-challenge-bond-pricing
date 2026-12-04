import { BusinessDayConvention, type HolidayCalendar, type ISODate } from './types.ts';

/**
 * Timezone-free integer epoch-day calendar engine.
 * Converts YYYY-MM-DD <-> integer days since 1970-01-01 using Howard Hinnant's O(1) civil calendar formulas.
 * Eliminates JS Date DST/timezone drift across global server deployments.
 */

const MONTH_LENGTHS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

export interface ParsedDate {
  readonly year: number;
  readonly month: number; // 1..12
  readonly day: number; // 1..31
}

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  if (month === 2 && isLeapYear(year)) return 29;
  const len = MONTH_LENGTHS[month - 1];
  if (len === undefined) {
    throw new RangeError(`Invalid month: ${month}`);
  }
  return len;
}

export function parseISODate(dateStr: ISODate): ParsedDate {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) {
    throw new Error(`Invalid ISO date format (expected YYYY-MM-DD): "${dateStr}"`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12) {
    throw new RangeError(`Invalid month in ISO date "${dateStr}"`);
  }
  const maxDay = daysInMonth(year, month);
  if (day < 1 || day > maxDay) {
    throw new RangeError(`Invalid day in ISO date "${dateStr}" (max ${maxDay})`);
  }
  return { year, month, day };
}

export function formatISODate(year: number, month: number, day: number): ISODate {
  const y = String(year).padStart(4, '0');
  const m = String(month).padStart(2, '0');
  const d = String(day).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Convert YYYY-MM-DD to integer days since 1970-01-01.
 */
export function toEpochDays(dateStr: ISODate): number {
  const { year, month, day } = parseISODate(dateStr);
  return civilToDays(year, month, day);
}

export function civilToDays(year: number, month: number, day: number): number {
  const y = year - (month <= 2 ? 1 : 0);
  const era = y >= 0 ? Math.floor(y / 400) : Math.floor((y - 399) / 400);
  const yoe = y - era * 400; // [0, 399]
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1; // [0, 365]
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy; // [0, 146096]
  return era * 146097 + doe - 719468;
}

export function daysToCivil(z: number): ParsedDate {
  const shifted = z + 719468;
  const era = shifted >= 0 ? Math.floor(shifted / 146097) : Math.floor((shifted - 146096) / 146097);
  const doe = shifted - era * 146097; // [0, 146096]
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365,
  );
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp + (mp < 10 ? 3 : -9);
  return {
    year: y + (m <= 2 ? 1 : 0),
    month: m,
    day: d,
  };
}

export function fromEpochDays(days: number): ISODate {
  const { year, month, day } = daysToCivil(days);
  return formatISODate(year, month, day);
}

/**
 * Day of week: 0 = Sunday, 1 = Monday, ..., 6 = Saturday.
 * 1970-01-01 was a Thursday (4).
 */
export function dayOfWeekFromEpochDays(days: number): number {
  return (((days + 4) % 7) + 7) % 7;
}

export function addDays(dateStr: ISODate, deltaDays: number): ISODate {
  return fromEpochDays(toEpochDays(dateStr) + deltaDays);
}

/**
 * Add calendar months with optional End-Of-Month preservation.
 */
export function addMonths(dateStr: ISODate, deltaMonths: number, endOfMonth = false): ISODate {
  const { year, month, day } = parseISODate(dateStr);
  const wasEom = day === daysInMonth(year, month);
  const totalMonths = year * 12 + (month - 1) + deltaMonths;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = (((totalMonths % 12) + 12) % 12) + 1;
  const targetMaxDay = daysInMonth(targetYear, targetMonth);
  const targetDay = endOfMonth && wasEom ? targetMaxDay : Math.min(day, targetMaxDay);
  return formatISODate(targetYear, targetMonth, targetDay);
}

export function isEndOfMonth(dateStr: ISODate): boolean {
  const { year, month, day } = parseISODate(dateStr);
  return day === daysInMonth(year, month);
}

export function compareDates(a: ISODate, b: ISODate): number {
  return toEpochDays(a) - toEpochDays(b);
}

export function diffDays(start: ISODate, end: ISODate): number {
  return toEpochDays(end) - toEpochDays(start);
}

/** Built-in holiday calendars including Mumbai (NSE/FIMMDA fixed-income) and Weekend-only. */
const DEFAULT_CALENDARS: Readonly<Record<string, HolidayCalendar>> = {
  WEEKEND_ONLY: {
    id: 'WEEKEND_ONLY',
    weekendDays: [0, 6],
    holidays: new Set<string>(),
  },
  IN_MUMBAI: {
    id: 'IN_MUMBAI',
    weekendDays: [0, 6],
    holidays: new Set<string>([
      // Major recurring / observed Indian market holidays across 2024-2030
      '2024-01-26', '2024-03-25', '2024-03-29', '2024-04-11', '2024-05-01',
      '2024-08-15', '2024-10-02', '2024-11-01', '2024-11-15', '2024-12-25',
      '2025-01-26', '2025-02-26', '2025-03-14', '2025-03-31', '2025-04-10',
      '2025-04-18', '2025-05-01', '2025-08-15', '2025-08-27', '2025-10-02',
      '2025-10-21', '2025-11-05', '2025-12-25',
      '2026-01-26', '2026-03-04', '2026-03-20', '2026-04-03', '2026-05-01',
      '2026-08-15', '2026-10-02', '2026-11-08', '2026-12-25',
      '2027-01-26', '2027-03-26', '2027-05-01', '2027-08-15', '2027-10-02', '2027-12-25',
      '2028-01-26', '2028-04-14', '2028-05-01', '2028-08-15', '2028-10-02', '2028-12-25',
      '2029-01-26', '2029-05-01', '2029-08-15', '2029-10-02', '2029-12-25',
      '2030-01-26', '2030-05-01', '2030-08-15', '2030-10-02', '2030-12-25',
    ]),
  },
  US_NY: {
    id: 'US_NY',
    weekendDays: [0, 6],
    holidays: new Set<string>([
      '2025-01-01', '2025-01-20', '2025-02-17', '2025-05-26', '2025-06-19',
      '2025-07-04', '2025-09-01', '2025-11-27', '2025-12-25',
      '2026-01-01', '2026-01-19', '2026-02-16', '2026-05-25', '2026-06-19',
      '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
      '2027-01-01', '2027-01-18', '2027-02-15', '2027-05-31', '2027-07-05',
      '2027-09-06', '2027-11-25', '2027-12-24',
    ]),
  },
};

export function getCalendar(calendarId?: string): HolidayCalendar {
  if (!calendarId) return DEFAULT_CALENDARS.WEEKEND_ONLY!;
  const found = DEFAULT_CALENDARS[calendarId];
  if (!found) {
    throw new Error(`Unknown holiday calendar "${calendarId}"`);
  }
  return found;
}

export function isBusinessDay(dateStr: ISODate, calendar: HolidayCalendar): boolean {
  const days = toEpochDays(dateStr);
  const dow = dayOfWeekFromEpochDays(days);
  if (calendar.weekendDays.includes(dow)) return false;
  return !calendar.holidays.has(dateStr);
}

/**
 * Adjust a date according to standard ISDA business-day roll conventions.
 */
export function adjustBusinessDay(
  dateStr: ISODate,
  convention: BusinessDayConvention,
  calendar: HolidayCalendar,
): ISODate {
  if (convention === BusinessDayConvention.UNADJUSTED || isBusinessDay(dateStr, calendar)) {
    return dateStr;
  }

  const origin = parseISODate(dateStr);
  const originDays = civilToDays(origin.year, origin.month, origin.day);

  const stepSearch = (direction: 1 | -1): ISODate => {
    let cursor = originDays;
    for (let guard = 0; guard < 31; guard++) {
      cursor += direction;
      const iso = fromEpochDays(cursor);
      if (isBusinessDay(iso, calendar)) return iso;
    }
    throw new Error(`No business day found within 31 days of ${dateStr}`);
  };

  switch (convention) {
    case BusinessDayConvention.FOLLOWING:
      return stepSearch(1);
    case BusinessDayConvention.PRECEDING:
      return stepSearch(-1);
    case BusinessDayConvention.MODIFIED_FOLLOWING: {
      const forward = stepSearch(1);
      const fwdParsed = parseISODate(forward);
      return fwdParsed.month === origin.month ? forward : stepSearch(-1);
    }
    case BusinessDayConvention.MODIFIED_PRECEDING: {
      const backward = stepSearch(-1);
      const bwdParsed = parseISODate(backward);
      return bwdParsed.month === origin.month ? backward : stepSearch(1);
    }
  }
}
