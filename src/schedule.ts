import {
  addMonths,
  adjustBusinessDay,
  compareDates,
  getCalendar,
  toEpochDays,
} from './calendar.ts';
import { dayCountFraction } from './daycount.ts';
import { FIXED_SCALE, fromFixed8, mulFixed8, toFixed8 } from './math.ts';
import {
  type BondTermSheet,
  type BootstrappedCurve,
  type CashFlowItem,
  CouponType,
  type ISODate,
  StubConvention,
} from './types.ts';

interface RawPeriod {
  readonly accrualStart: ISODate;
  readonly accrualEnd: ISODate;
  readonly refStart: ISODate;
  readonly refEnd: ISODate;
  readonly isStub: boolean;
}

/**
 * Validate core term-sheet structural invariants before schedule construction.
 */
export function validateTermSheet(bond: BondTermSheet): void {
  if (!Number.isFinite(bond.faceValue) || bond.faceValue <= 0) {
    throw new RangeError(`Bond ${bond.id}: faceValue must be positive, got ${bond.faceValue}`);
  }
  if (compareDates(bond.issueDate, bond.maturityDate) >= 0) {
    throw new RangeError(
      `Bond ${bond.id}: issueDate (${bond.issueDate}) must precede maturityDate (${bond.maturityDate})`,
    );
  }
  if (bond.couponType === CouponType.ZERO && bond.frequency !== 0) {
    throw new RangeError(`Bond ${bond.id}: ZERO coupon bond must use frequency = 0`);
  }
  if (bond.couponType !== CouponType.ZERO && bond.frequency === 0) {
    throw new RangeError(`Bond ${bond.id}: coupon bond (${bond.couponType}) cannot have frequency = 0`);
  }
  if (bond.amortizationSchedule && bond.amortizationSchedule.length > 0) {
    let totalFrac = 0;
    for (const step of bond.amortizationSchedule) {
      if (step.principalFraction < 0 || step.principalFraction > 1) {
        throw new RangeError(
          `Bond ${bond.id}: amortization principalFraction must be in [0, 1], got ${step.principalFraction}`,
        );
      }
      totalFrac += step.principalFraction;
    }
    if (totalFrac > 1 + 1e-8) {
      throw new RangeError(
        `Bond ${bond.id}: amortization fractions sum to ${totalFrac} (> 1.0)`,
      );
    }
  }
}

/**
 * Build unadjusted accrual periods respecting stub conventions and End-of-Month rules.
 */
function buildRawPeriods(bond: BondTermSheet): RawPeriod[] {
  if (bond.couponType === CouponType.ZERO || bond.frequency === 0) {
    return [
      {
        accrualStart: bond.issueDate,
        accrualEnd: bond.maturityDate,
        refStart: bond.issueDate,
        refEnd: bond.maturityDate,
        isStub: false,
      },
    ];
  }

  const periodMonths = 12 / bond.frequency;
  const eom = bond.endOfMonth;
  const stub = bond.stubConvention;

  if (stub === StubConvention.SHORT_BACK || stub === StubConvention.LONG_BACK) {
    const dates: ISODate[] = [bond.issueDate];
    let stepIndex = 1;
    while (true) {
      const next = addMonths(bond.issueDate, stepIndex * periodMonths, eom);
      const cmp = compareDates(next, bond.maturityDate);
      if (cmp >= 0) break;
      dates.push(next);
      stepIndex++;
    }
    dates.push(bond.maturityDate);

    // Check whether final period is irregular
    const expectedLast = addMonths(dates[dates.length - 2]!, periodMonths, eom);
    const hasBackStub = compareDates(expectedLast, bond.maturityDate) !== 0;

    if (hasBackStub && stub === StubConvention.LONG_BACK && dates.length >= 3) {
      // Merge last two segments into a single long back stub
      dates.splice(dates.length - 2, 1);
    }

    const periods: RawPeriod[] = [];
    for (let i = 0; i < dates.length - 1; i++) {
      const start = dates[i]!;
      const end = dates[i + 1]!;
      const isLast = i === dates.length - 2;
      const regularEnd = addMonths(start, periodMonths, eom);
      const isStubPeriod = isLast && compareDates(regularEnd, end) !== 0;
      periods.push({
        accrualStart: start,
        accrualEnd: end,
        refStart: start,
        refEnd: isStubPeriod ? regularEnd : end,
        isStub: isStubPeriod,
      });
    }
    return periods;
  }

  // Backward generation from maturityDate (NONE, SHORT_FRONT, LONG_FRONT)
  const revDates: ISODate[] = [bond.maturityDate];
  let stepIndex = 1;
  while (true) {
    const prev = addMonths(bond.maturityDate, -stepIndex * periodMonths, eom);
    const cmp = compareDates(prev, bond.issueDate);
    if (cmp <= 0) break;
    revDates.push(prev);
    stepIndex++;
  }
  revDates.push(bond.issueDate);
  revDates.reverse();

  const expectedFirstStart = addMonths(revDates[1]!, -periodMonths, eom);
  const hasFrontStub = compareDates(expectedFirstStart, bond.issueDate) !== 0;

  if (hasFrontStub && stub === StubConvention.NONE) {
    // Even if NONE is specified on irregular dates, surface the true dates cleanly unless exact
    // regular grid; keeping front segment marked as stub preserves schedule conservation.
  }

  if (hasFrontStub && stub === StubConvention.LONG_FRONT && revDates.length >= 3) {
    revDates.splice(1, 1);
  }

  const periods: RawPeriod[] = [];
  for (let i = 0; i < revDates.length - 1; i++) {
    const start = revDates[i]!;
    const end = revDates[i + 1]!;
    const isFirst = i === 0;
    const regularStart = addMonths(end, -periodMonths, eom);
    const isStubPeriod = isFirst && compareDates(regularStart, start) !== 0;
    periods.push({
      accrualStart: start,
      accrualEnd: end,
      refStart: isStubPeriod ? regularStart : start,
      refEnd: end,
      isStub: isStubPeriod,
    });
  }
  return periods;
}

/**
 * Determine coupon rate for a given period, supporting FIXED, STEP_UP, and FLOATING (with curve projection).
 */
function resolvePeriodAnnualRate(
  bond: BondTermSheet,
  period: RawPeriod,
  alpha: number,
  forwardRateFn?: (startDate: ISODate, endDate: ISODate, alpha: number) => number,
): number {
  if (bond.couponType === CouponType.ZERO) return 0;

  if (bond.couponType === CouponType.STEP_UP && bond.stepSchedule && bond.stepSchedule.length > 0) {
    let activeRate = bond.couponRate;
    let latestEffective = '';
    for (const step of bond.stepSchedule) {
      if (compareDates(step.effectiveDate, period.accrualStart) <= 0) {
        if (latestEffective === '' || compareDates(step.effectiveDate, latestEffective) >= 0) {
          latestEffective = step.effectiveDate;
          activeRate = step.annualRate;
        }
      }
    }
    return activeRate;
  }

  if (bond.couponType === CouponType.FLOATING) {
    const indexRate = forwardRateFn
      ? forwardRateFn(period.accrualStart, period.accrualEnd, alpha)
      : bond.couponRate;
    const spread = (bond.floatingSpreadBps ?? 0) / 10_000;
    let totalRate = indexRate + spread;
    if (bond.floatingFloor !== undefined) {
      totalRate = Math.max(totalRate, bond.floatingFloor);
    }
    if (bond.floatingCap !== undefined) {
      totalRate = Math.min(totalRate, bond.floatingCap);
    }
    return totalRate;
  }

  return bond.couponRate;
}

/**
 * Generate the complete deterministic cash-flow schedule using fixed-point BigInt notional conservation.
 */
export function generateCashFlowSchedule(
  bond: BondTermSheet,
  forwardRateFn?: (startDate: ISODate, endDate: ISODate, alpha: number) => number,
): CashFlowItem[] {
  validateTermSheet(bond);

  const calendar = getCalendar(bond.calendarId);
  const rawPeriods = buildRawPeriods(bond);
  const faceFixed = toFixed8(bond.faceValue);
  let remainingFixed = faceFixed;

  const amortSteps = [...(bond.amortizationSchedule ?? [])].sort((a, b) =>
    compareDates(a.date, b.date),
  );
  let amortCursor = 0;

  const items: CashFlowItem[] = [];

  for (let i = 0; i < rawPeriods.length; i++) {
    const p = rawPeriods[i]!;
    const isFinal = i === rawPeriods.length - 1;
    const paymentDate = adjustBusinessDay(p.accrualEnd, bond.businessDayConvention, calendar);

    const alpha = dayCountFraction(p.accrualStart, p.accrualEnd, bond.dayCount, {
      frequency: bond.frequency || 1,
      refPeriodStart: p.refStart,
      refPeriodEnd: p.refEnd,
    });

    const rate = resolvePeriodAnnualRate(bond, p, alpha, forwardRateFn);
    const notionalStart = fromFixed8(remainingFixed);

    let couponFixed = 0n;
    if (bond.couponType !== CouponType.ZERO) {
      const rateAlphaFixed = toFixed8(rate * alpha);
      couponFixed = mulFixed8(remainingFixed, rateAlphaFixed);
    }

    let principalFixed = 0n;
    if (isFinal) {
      principalFixed = remainingFixed;
      remainingFixed = 0n;
    } else if (amortSteps.length > 0) {
      while (
        amortCursor < amortSteps.length &&
        compareDates(amortSteps[amortCursor]!.date, p.accrualEnd) <= 0
      ) {
        const step = amortSteps[amortCursor]!;
        if (compareDates(step.date, p.accrualStart) > 0) {
          const stepFixed = mulFixed8(faceFixed, toFixed8(step.principalFraction));
          const capped = stepFixed > remainingFixed ? remainingFixed : stepFixed;
          principalFixed += capped;
          remainingFixed -= capped;
        }
        amortCursor++;
      }
    }

    const totalFixed = couponFixed + principalFixed;
    items.push({
      index: i,
      accrualStart: p.accrualStart,
      accrualEnd: p.accrualEnd,
      paymentDate,
      refPeriodStart: p.refStart,
      refPeriodEnd: p.refEnd,
      dayCountFraction: alpha,
      annualizedRate: rate,
      notionalStart,
      couponAmount: fromFixed8(couponFixed),
      principalAmount: fromFixed8(principalFixed),
      totalCashFlow: fromFixed8(totalFixed),
      isStub: p.isStub,
    });
  }

  return items;
}

/**
 * Compute remaining principal notional and accrued interest at settlementDate.
 * Guarantees exact clean + accrued = dirty parity.
 */
export function computeAccruedAndRemaining(
  bond: BondTermSheet,
  schedule: readonly CashFlowItem[],
  settlementDate: ISODate,
): {
  readonly accruedInterestTotal: number;
  readonly remainingNotional: number;
  readonly activePeriod: CashFlowItem | null;
} {
  if (compareDates(settlementDate, bond.issueDate) <= 0) {
    return {
      accruedInterestTotal: 0,
      remainingNotional: bond.faceValue,
      activePeriod: schedule[0] ?? null,
    };
  }
  if (compareDates(settlementDate, bond.maturityDate) >= 0) {
    return {
      accruedInterestTotal: 0,
      remainingNotional: 0,
      activePeriod: null,
    };
  }

  // Remaining notional is the notionalStart of the active or next unsettled period
  for (const cf of schedule) {
    const startCmp = compareDates(settlementDate, cf.accrualStart);
    const endCmp = compareDates(settlementDate, cf.accrualEnd);
    if (startCmp >= 0 && endCmp < 0) {
      if (bond.couponType === CouponType.ZERO) {
        return {
          accruedInterestTotal: 0,
          remainingNotional: cf.notionalStart,
          activePeriod: cf,
        };
      }
      const accruedAlpha = dayCountFraction(cf.accrualStart, settlementDate, bond.dayCount, {
        frequency: bond.frequency || 1,
        refPeriodStart: cf.refPeriodStart,
        refPeriodEnd: cf.refPeriodEnd,
      });
      const accruedFixed = mulFixed8(
        toFixed8(cf.notionalStart),
        toFixed8(cf.annualizedRate * accruedAlpha),
      );
      return {
        accruedInterestTotal: fromFixed8(accruedFixed),
        remainingNotional: cf.notionalStart,
        activePeriod: cf,
      };
    }
  }

  // Fallback if settlement falls between accrualEnd and adjusted paymentDate of last period
  const last = schedule[schedule.length - 1];
  if (last && compareDates(settlementDate, last.paymentDate) < 0) {
    return {
      accruedInterestTotal: last.couponAmount,
      remainingNotional: last.notionalStart,
      activePeriod: last,
    };
  }

  return {
    accruedInterestTotal: 0,
    remainingNotional: 0,
    activePeriod: null,
  };
}

/**
 * Helper to create a continuous forward-rate projector bound to a BootstrappedCurve.
 */
export function makeCurveForwardProjector(
  curve: BootstrappedCurve,
  valuationDate: ISODate,
  discountFn: (curve: BootstrappedCurve, tYears: number) => number,
): (startDate: ISODate, endDate: ISODate, alpha: number) => number {
  const valEpoch = toEpochDays(valuationDate);
  return (startDate: ISODate, endDate: ISODate, alpha: number): number => {
    if (alpha <= 0) return 0;
    const t1 = Math.max(0, (toEpochDays(startDate) - valEpoch) / 365);
    const t2 = Math.max(t1 + 1e-6, (toEpochDays(endDate) - valEpoch) / 365);
    const df1 = discountFn(curve, t1);
    const df2 = discountFn(curve, t2);
    return (df1 / df2 - 1) / alpha;
  };
}

export { FIXED_SCALE };
