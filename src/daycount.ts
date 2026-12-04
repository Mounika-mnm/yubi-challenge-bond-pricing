import {
  diffDays,
  formatISODate,
  isEndOfMonth,
  isLeapYear,
  parseISODate,
  toEpochDays,
} from './calendar.ts';
import { DayCountConvention, type ISODate } from './types.ts';

export interface DayCountContext {
  readonly frequency?: number;
  readonly refPeriodStart?: ISODate;
  readonly refPeriodEnd?: ISODate;
}

/**
 * Compute exact year-fraction (alpha) between startDate and endDate under standard ISDA/ICMA conventions.
 */
export function dayCountFraction(
  startDate: ISODate,
  endDate: ISODate,
  convention: DayCountConvention,
  context: DayCountContext = {},
): number {
  const cmp = toEpochDays(endDate) - toEpochDays(startDate);
  if (cmp === 0) return 0;
  if (cmp < 0) {
    throw new RangeError(`DayCount startDate (${startDate}) must be <= endDate (${endDate})`);
  }

  switch (convention) {
    case DayCountConvention.ACT_360:
      return cmp / 360;

    case DayCountConvention.ACT_365F:
      return cmp / 365;

    case DayCountConvention.ACT_ACT_ISDA:
      return actActIsda(startDate, endDate);

    case DayCountConvention.ACT_ACT_ICMA:
      return actActIcma(startDate, endDate, context);

    case DayCountConvention.THIRTY_360_US:
      return thirty360US(startDate, endDate);

    case DayCountConvention.THIRTY_E_360:
      return thirtyE360(startDate, endDate);

    case DayCountConvention.THIRTY_E_360_ISDA:
      return thirtyE360Isda(startDate, endDate, context.refPeriodEnd);
  }
}

/**
 * ACT/ACT (ISDA): Splits the interval across year boundaries;
 * each sub-interval is divided by 365 (non-leap year) or 366 (leap year).
 */
function actActIsda(startDate: ISODate, endDate: ISODate): number {
  const start = parseISODate(startDate);
  const end = parseISODate(endDate);

  if (start.year === end.year) {
    const basis = isLeapYear(start.year) ? 366 : 365;
    return diffDays(startDate, endDate) / basis;
  }

  let total = 0;
  const firstYearEnd = formatISODate(start.year + 1, 1, 1);
  total += diffDays(startDate, firstYearEnd) / (isLeapYear(start.year) ? 366 : 365);

  for (let y = start.year + 1; y < end.year; y++) {
    total += 1;
  }

  const lastYearStart = formatISODate(end.year, 1, 1);
  total += diffDays(lastYearStart, endDate) / (isLeapYear(end.year) ? 366 : 365);
  return total;
}

/**
 * ACT/ACT (ICMA): Uses actual days over (frequency * actual days in notional reference period).
 * Handles stub periods and multi-period intervals cleanly.
 */
function actActIcma(
  startDate: ISODate,
  endDate: ISODate,
  context: DayCountContext,
): number {
  const freq = context.frequency && context.frequency > 0 ? context.frequency : 1;
  const refStart = context.refPeriodStart ?? startDate;
  const refEnd = context.refPeriodEnd ?? endDate;
  const refDays = diffDays(refStart, refEnd);
  if (refDays <= 0) {
    throw new RangeError(`Invalid ICMA reference period: ${refStart} .. ${refEnd}`);
  }
  return diffDays(startDate, endDate) / (freq * refDays);
}

/**
 * 30/360 (US / Bond Basis / NASD).
 */
function thirty360US(startDate: ISODate, endDate: ISODate): number {
  const s = parseISODate(startDate);
  const e = parseISODate(endDate);

  let d1 = s.day;
  let d2 = e.day;

  const sLastFeb = s.month === 2 && isEndOfMonth(startDate);
  const eLastFeb = e.month === 2 && isEndOfMonth(endDate);

  if (sLastFeb && eLastFeb) {
    d2 = 30;
  }
  if (sLastFeb || d1 === 31) {
    d1 = 30;
  }
  if (d2 === 31 && d1 === 30) {
    d2 = 30;
  }

  const numerator = 360 * (e.year - s.year) + 30 * (e.month - s.month) + (d2 - d1);
  return numerator / 360;
}

/**
 * 30E/360 (Eurobond Basis).
 */
function thirtyE360(startDate: ISODate, endDate: ISODate): number {
  const s = parseISODate(startDate);
  const e = parseISODate(endDate);

  const d1 = s.day === 31 ? 30 : s.day;
  const d2 = e.day === 31 ? 30 : e.day;

  const numerator = 360 * (e.year - s.year) + 30 * (e.month - s.month) + (d2 - d1);
  return numerator / 360;
}

/**
 * 30E/360 (ISDA).
 */
function thirtyE360Isda(startDate: ISODate, endDate: ISODate, maturityDate?: ISODate): number {
  const s = parseISODate(startDate);
  const e = parseISODate(endDate);

  let d1 = s.day;
  let d2 = e.day;

  if (d1 === 31 || (s.month === 2 && isEndOfMonth(startDate))) {
    d1 = 30;
  }
  const isMaturityEnd = maturityDate !== undefined && endDate === maturityDate;
  if (d2 === 31 || (e.month === 2 && isEndOfMonth(endDate) && !isMaturityEnd)) {
    d2 = 30;
  }

  const numerator = 360 * (e.year - s.year) + 30 * (e.month - s.month) + (d2 - d1);
  return numerator / 360;
}
