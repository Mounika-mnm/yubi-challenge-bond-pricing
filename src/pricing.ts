import { compareDates, toEpochDays } from './calendar.ts';
import {
  discountFactorAt,
  shiftCurveKeyRate,
  shiftCurveParallel,
} from './curve.ts';
import { dayCountFraction } from './daycount.ts';
import { neumaierSum, solveRootHybrid } from './math.ts';
import {
  computeAccruedAndRemaining,
  generateCashFlowSchedule,
  makeCurveForwardProjector,
} from './schedule.ts';
import {
  type BondTermSheet,
  type BootstrappedCurve,
  type CashFlowItem,
  CouponType,
  type ISODate,
  type PricingResult,
  type RiskMetrics,
} from './types.ts';

const DEFAULT_KRD_TENORS = [1, 2, 5, 10, 30] as const;

interface FutureCashFlow {
  readonly cf: CashFlowItem;
  readonly tYears: number; // year fraction from settlementDate for curve discounting
  readonly periodsFromSettle: number; // fractional coupon periods for YTM compounding
}

function extractFutureCashFlows(
  bond: BondTermSheet,
  schedule: readonly CashFlowItem[],
  settlementDate: ISODate,
): FutureCashFlow[] {
  const settleEpoch = toEpochDays(settlementDate);
  const freq = bond.frequency === 0 ? 2 : bond.frequency; // Zero-coupon street convention uses semi-annual YTM compounding
  const result: FutureCashFlow[] = [];
  let cumulativePeriods = 0;

  for (const cf of schedule) {
    if (compareDates(cf.paymentDate, settlementDate) <= 0) continue;

    // Exact year fraction from settlementDate for zero-curve discounting
    const tYears = Math.max(1e-8, (toEpochDays(cf.paymentDate) - settleEpoch) / 365);

    // Street-convention compounding exponent: accumulate fractional period lengths across stubs & regular periods
    const effStart =
      compareDates(settlementDate, cf.accrualStart) > 0 ? settlementDate : cf.accrualStart;
    const periodAlpha = dayCountFraction(effStart, cf.accrualEnd, bond.dayCount, {
      frequency: freq,
      refPeriodStart: cf.refPeriodStart,
      refPeriodEnd: cf.refPeriodEnd,
    });
    cumulativePeriods += periodAlpha * freq;

    result.push({
      cf,
      tYears,
      periodsFromSettle: bond.couponType === CouponType.ZERO ? tYears * freq : cumulativePeriods,
    });
  }

  return result;
}

/**
 * Present value of future cash flows given a discrete periodic yield (street convention).
 */
export function dirtyPriceFromYield(
  futureFlows: readonly FutureCashFlow[],
  yieldRate: number,
  frequency: number,
): number {
  const freq = frequency === 0 ? 2 : frequency;
  const base = 1 + yieldRate / freq;
  if (base <= 0) return Infinity;

  const terms = new Float64Array(futureFlows.length);
  for (let i = 0; i < futureFlows.length; i++) {
    const item = futureFlows[i]!;
    terms[i] = item.cf.totalCashFlow / Math.pow(base, item.periodsFromSettle);
  }
  return neumaierSum(terms);
}

/**
 * First derivative dP/dy under street compounding for Newton-Raphson YTM solver.
 */
function dirtyPriceDerivativeYield(
  futureFlows: readonly FutureCashFlow[],
  yieldRate: number,
  frequency: number,
): number {
  const freq = frequency === 0 ? 2 : frequency;
  const base = 1 + yieldRate / freq;
  if (base <= 0) return NaN;

  const terms = new Float64Array(futureFlows.length);
  for (let i = 0; i < futureFlows.length; i++) {
    const item = futureFlows[i]!;
    const n = item.periodsFromSettle;
    terms[i] = -(n / freq) * item.cf.totalCashFlow / Math.pow(base, n + 1);
  }
  return neumaierSum(terms);
}

/**
 * Solve Yield-to-Maturity given target dirty market value.
 */
export function solveYieldToMaturity(
  bond: BondTermSheet,
  futureFlows: readonly FutureCashFlow[],
  targetDirtyValue: number,
): number {
  if (futureFlows.length === 0 || targetDirtyValue <= 0) return 0;
  const freq = bond.frequency === 0 ? 2 : bond.frequency;

  return solveRootHybrid(
    (y) => dirtyPriceFromYield(futureFlows, y, freq) - targetDirtyValue,
    (y) => dirtyPriceDerivativeYield(futureFlows, y, freq),
    {
      initialGuess: Math.max(0.01, bond.couponRate || 0.06),
      lowerBound: -0.25,
      upperBound: 1.5,
      tolerance: 1e-12,
      maxIterations: 100,
    },
  );
}

/**
 * Discount future cash flows against benchmark curve + constant continuous spread (decimal).
 */
export function dirtyPriceOnCurve(
  futureFlows: readonly FutureCashFlow[],
  curve: BootstrappedCurve,
  spreadDecimal: number,
): number {
  const terms = new Float64Array(futureFlows.length);
  for (let i = 0; i < futureFlows.length; i++) {
    const item = futureFlows[i]!;
    const df = discountFactorAt(curve, item.tYears);
    terms[i] = item.cf.totalCashFlow * df * Math.exp(-spreadDecimal * item.tYears);
  }
  return neumaierSum(terms);
}

/**
 * Solve Z-Spread (in decimal) over benchmark curve to match target dirty value.
 */
export function solveZSpread(
  futureFlows: readonly FutureCashFlow[],
  curve: BootstrappedCurve,
  targetDirtyValue: number,
): number {
  if (futureFlows.length === 0 || targetDirtyValue <= 0) return 0;
  return solveRootHybrid(
    (z) => dirtyPriceOnCurve(futureFlows, curve, z) - targetDirtyValue,
    (z) => {
      const terms = new Float64Array(futureFlows.length);
      for (let i = 0; i < futureFlows.length; i++) {
        const item = futureFlows[i]!;
        const df = discountFactorAt(curve, item.tYears);
        terms[i] = -item.tYears * item.cf.totalCashFlow * df * Math.exp(-z * item.tYears);
      }
      return neumaierSum(terms);
    },
    {
      initialGuess: 0.01,
      lowerBound: -0.25,
      upperBound: 1.5,
      tolerance: 1e-12,
      maxIterations: 100,
    },
  );
}

/**
 * Calibrated Normal (Ho-Lee / Bachelier) Short-Rate Binomial Lattice for Callable/Puttable Bonds.
 * Matches benchmark zero curve exactly via step-by-step Arrow-Debreu forward induction.
 */
function priceOptionEmbeddedOnLattice(
  bond: BondTermSheet,
  schedule: readonly CashFlowItem[],
  curve: BootstrappedCurve,
  settlementDate: ISODate,
  oasDecimal: number,
  shortRateVolBps: number,
  stepsPerYear = 12,
): number {
  const settleEpoch = toEpochDays(settlementDate);
  const matEpoch = toEpochDays(bond.maturityDate);
  const totalYears = Math.max(1 / 365, (matEpoch - settleEpoch) / 365);
  const N = Math.max(4, Math.min(240, Math.round(totalYears * stepsPerYear)));
  const dt = totalYears / N;
  const sigma = Math.max(0.0001, shortRateVolBps / 10_000);
  const sqrtDt = Math.sqrt(dt);

  // Calibrate step drift theta[k] using Arrow-Debreu state prices Q[k][j]
  const drifts = new Float64Array(N);
  let statePrices = new Float64Array(1);
  statePrices[0] = 1.0;

  for (let k = 0; k < N; k++) {
    const tNext = (k + 1) * dt;
    const targetDf = discountFactorAt(curve, tNext);
    const numStates = k + 1;

    // Solve drift theta[k] such that sum_j Q[j] * exp(-(theta + (2j - k)*sigma*sqrt(dt)) * dt) == targetDf
    let theta = k === 0 ? -Math.log(targetDf) / dt : drifts[k - 1]!;
    for (let it = 0; it < 12; it++) {
      let sum = 0;
      let dSum = 0;
      for (let j = 0; j < numStates; j++) {
        const r = theta + (2 * j - k) * sigma * sqrtDt;
        const disc = statePrices[j]! * Math.exp(-r * dt);
        sum += disc;
        dSum -= dt * disc;
      }
      const err = sum - targetDf;
      if (Math.abs(err) < 1e-13) break;
      theta -= err / dSum;
    }
    drifts[k] = theta;

    const nextQ = new Float64Array(numStates + 1);
    for (let j = 0; j < numStates; j++) {
      const r = theta + (2 * j - k) * sigma * sqrtDt;
      const stepDf = 0.5 * statePrices[j]! * Math.exp(-r * dt);
      nextQ[j] = (nextQ[j] ?? 0) + stepDf;
      nextQ[j + 1] = (nextQ[j + 1] ?? 0) + stepDf;
    }
    statePrices = nextQ;
  }

  // Map cash flows and embedded options onto nearest lattice time steps k in 1..N
  const cfAtStep = new Float64Array(N + 1);
  const notionalAtStep = new Float64Array(N + 1);
  notionalAtStep.fill(bond.faceValue);

  for (const cf of schedule) {
    if (compareDates(cf.paymentDate, settlementDate) <= 0) continue;
    const t = (toEpochDays(cf.paymentDate) - settleEpoch) / 365;
    const step = Math.min(N, Math.max(1, Math.round(t / dt)));
    cfAtStep[step] = (cfAtStep[step] ?? 0) + cf.totalCashFlow;
    notionalAtStep[step] = cf.notionalStart;
  }

  const callStrikeAtStep = new Float64Array(N + 1);
  const putStrikeAtStep = new Float64Array(N + 1);
  callStrikeAtStep.fill(Infinity);
  putStrikeAtStep.fill(-Infinity);

  for (const opt of bond.embeddedOptions ?? []) {
    if (compareDates(opt.exerciseDate, settlementDate) <= 0) continue;
    const t = (toEpochDays(opt.exerciseDate) - settleEpoch) / 365;
    const step = Math.min(N, Math.max(1, Math.round(t / dt)));
    const strikeValue = (opt.strikePrice / 100) * (notionalAtStep[step] ?? bond.faceValue);
    if (opt.type === 'CALL') {
      callStrikeAtStep[step] = Math.min(callStrikeAtStep[step]!, strikeValue);
    } else {
      putStrikeAtStep[step] = Math.max(putStrikeAtStep[step]!, strikeValue);
    }
  }

  // Backward induction with OAS spread
  let values = new Float64Array(N + 1);
  values.fill(cfAtStep[N]!);

  for (let k = N - 1; k >= 0; k--) {
    const nextValues = new Float64Array(k + 1);
    const theta = drifts[k]!;
    const callStrike = callStrikeAtStep[k]!;
    const putStrike = putStrikeAtStep[k]!;
    const stepCf = cfAtStep[k]!;

    for (let j = 0; j <= k; j++) {
      const r = theta + (2 * j - k) * sigma * sqrtDt + oasDecimal;
      const continuation = 0.5 * (values[j]! + values[j + 1]!) * Math.exp(-r * dt);
      let exValue = continuation;
      if (k > 0) {
        if (callStrike < Infinity) exValue = Math.min(exValue, callStrike);
        if (putStrike > -Infinity) exValue = Math.max(exValue, putStrike);
      }
      nextValues[j] = exValue + stepCf;
    }
    values = nextValues;
  }

  return values[0]!;
}

/**
 * Compute Yield-to-Worst across maturity and every embedded call exercise date.
 */
function computeYieldToWorst(
  bond: BondTermSheet,
  schedule: readonly CashFlowItem[],
  settlementDate: ISODate,
  targetDirtyValue: number,
): { readonly ytw: number; readonly workoutDate: ISODate } {
  let worstYield = solveYieldToMaturity(
    bond,
    extractFutureCashFlows(bond, schedule, settlementDate),
    targetDirtyValue,
  );
  let worstDate = bond.maturityDate;

  const calls = (bond.embeddedOptions ?? []).filter(
    (o) => o.type === 'CALL' && compareDates(o.exerciseDate, settlementDate) > 0,
  );

  for (const callOpt of calls) {
    // Truncate cash flows at call date, prorating coupon if call occurs mid-period
    const truncated: CashFlowItem[] = [];
    for (const cf of schedule) {
      if (compareDates(cf.paymentDate, callOpt.exerciseDate) < 0) {
        truncated.push(cf);
      } else {
        const callRedemption = (callOpt.strikePrice / 100) * cf.notionalStart;
        const isPartial = compareDates(callOpt.exerciseDate, cf.accrualEnd) < 0;
        const partialAlpha =
          isPartial && compareDates(callOpt.exerciseDate, cf.accrualStart) > 0
            ? dayCountFraction(cf.accrualStart, callOpt.exerciseDate, bond.dayCount, {
                frequency: bond.frequency || 1,
                refPeriodStart: cf.refPeriodStart,
                refPeriodEnd: cf.refPeriodEnd,
              })
            : cf.dayCountFraction;
        const partialCoupon = isPartial
          ? cf.notionalStart * cf.annualizedRate * partialAlpha
          : cf.couponAmount;
        truncated.push({
          ...cf,
          accrualEnd: isPartial ? callOpt.exerciseDate : cf.accrualEnd,
          paymentDate: callOpt.exerciseDate,
          dayCountFraction: partialAlpha,
          couponAmount: partialCoupon,
          principalAmount: callRedemption,
          totalCashFlow: partialCoupon + callRedemption,
        });
        break;
      }
    }
    const callFlows = extractFutureCashFlows(bond, truncated, settlementDate);
    if (callFlows.length > 0) {
      const ytc = solveYieldToMaturity(bond, callFlows, targetDirtyValue);
      if (ytc < worstYield) {
        worstYield = ytc;
        worstDate = callOpt.exerciseDate;
      }
    }
  }

  return { ytw: worstYield, workoutDate: worstDate };
}

/**
 * Price a single bond completely against a bootstrapped curve and market snapshot.
 */
export function priceBond(
  bond: BondTermSheet,
  curve: BootstrappedCurve,
  settlementDate: ISODate = curve.valuationDate,
  shortRateVolBps = 85,
): PricingResult {
  const forwardProjector =
    bond.couponType === CouponType.FLOATING
      ? makeCurveForwardProjector(curve, curve.valuationDate, discountFactorAt)
      : undefined;

  const schedule = generateCashFlowSchedule(bond, forwardProjector);
  const { accruedInterestTotal, remainingNotional } = computeAccruedAndRemaining(
    bond,
    schedule,
    settlementDate,
  );

  if (remainingNotional <= 0 || compareDates(settlementDate, bond.maturityDate) >= 0) {
    return {
      bondId: bond.id,
      settlementDate,
      cleanPricePer100: 0,
      dirtyPricePer100: 0,
      accruedInterestPer100: 0,
      cleanMarketValue: 0,
      dirtyMarketValue: 0,
      accruedMarketValue: 0,
      remainingNotional: 0,
      cashFlows: schedule,
      risk: {
        ytm: 0,
        zSpreadBps: 0,
        oasBps: null,
        yieldToWorst: null,
        worstWorkoutDate: null,
        macaulayDuration: 0,
        modifiedDuration: 0,
        effectiveDuration: 0,
        dv01Per100: 0,
        dv01Total: 0,
        convexity: 0,
        keyRateDurations: Object.fromEntries(DEFAULT_KRD_TENORS.map((t) => [`${t}Y`, 0])),
      },
    };
  }

  const futureFlows = extractFutureCashFlows(bond, schedule, settlementDate);
  const freq = bond.frequency === 0 ? 2 : bond.frequency;
  const creditSpreadDec = (bond.creditSpreadBps ?? 0) / 10_000;
  const hasOptions = (bond.embeddedOptions?.length ?? 0) > 0;

  let dirtyMarketValue: number;
  let ytm: number;
  let zSpreadDec: number;
  let oasBps: number | null = null;

  if (bond.quotedCleanPrice !== undefined) {
    const cleanMv = (bond.quotedCleanPrice / 100) * remainingNotional;
    dirtyMarketValue = cleanMv + accruedInterestTotal;
    ytm = solveYieldToMaturity(bond, futureFlows, dirtyMarketValue);
    zSpreadDec = solveZSpread(futureFlows, curve, dirtyMarketValue);
    if (hasOptions) {
      const oasDec = solveRootHybrid(
        (oas) =>
          priceOptionEmbeddedOnLattice(
            bond,
            schedule,
            curve,
            settlementDate,
            oas,
            shortRateVolBps,
          ) - dirtyMarketValue,
        null,
        {
          initialGuess: zSpreadDec,
          lowerBound: -0.25,
          upperBound: 1.5,
          tolerance: 1e-9,
          maxIterations: 80,
        },
      );
      oasBps = oasDec * 10_000;
    }
  } else if (bond.marketYield !== undefined) {
    ytm = bond.marketYield;
    dirtyMarketValue = dirtyPriceFromYield(futureFlows, ytm, freq);
    zSpreadDec = solveZSpread(futureFlows, curve, dirtyMarketValue);
    if (hasOptions) {
      const oasDec = solveRootHybrid(
        (oas) =>
          priceOptionEmbeddedOnLattice(
            bond,
            schedule,
            curve,
            settlementDate,
            oas,
            shortRateVolBps,
          ) - dirtyMarketValue,
        null,
        {
          initialGuess: zSpreadDec,
          lowerBound: -0.25,
          upperBound: 1.5,
          tolerance: 1e-9,
          maxIterations: 80,
        },
      );
      oasBps = oasDec * 10_000;
    }
  } else if (hasOptions) {
    oasBps = creditSpreadDec * 10_000;
    dirtyMarketValue = priceOptionEmbeddedOnLattice(
      bond,
      schedule,
      curve,
      settlementDate,
      creditSpreadDec,
      shortRateVolBps,
    );
    ytm = solveYieldToMaturity(bond, futureFlows, dirtyMarketValue);
    zSpreadDec = solveZSpread(futureFlows, curve, dirtyMarketValue);
  } else {
    zSpreadDec = creditSpreadDec;
    dirtyMarketValue = dirtyPriceOnCurve(futureFlows, curve, zSpreadDec);
    ytm = solveYieldToMaturity(bond, futureFlows, dirtyMarketValue);
  }

  const cleanMarketValue = dirtyMarketValue - accruedInterestTotal;
  const scaleTo100 = 100 / remainingNotional;
  const dirtyPricePer100 = dirtyMarketValue * scaleTo100;
  const accruedInterestPer100 = accruedInterestTotal * scaleTo100;
  const cleanPricePer100 = cleanMarketValue * scaleTo100;

  // Analytical Macaulay & Modified Duration and Convexity at YTM
  const base = 1 + ytm / freq;
  let macTerms = new Float64Array(futureFlows.length);
  let convTerms = new Float64Array(futureFlows.length);
  for (let i = 0; i < futureFlows.length; i++) {
    const item = futureFlows[i]!;
    const pv = item.cf.totalCashFlow / Math.pow(base, item.periodsFromSettle);
    const t = item.periodsFromSettle / freq;
    macTerms[i] = t * pv;
    convTerms[i] = (item.periodsFromSettle * (item.periodsFromSettle + 1) * pv) / (freq * freq * base * base);
  }
  const macaulayDuration = dirtyMarketValue > 0 ? neumaierSum(macTerms) / dirtyMarketValue : 0;
  const modifiedDuration = macaulayDuration / base;
  const convexity = dirtyMarketValue > 0 ? neumaierSum(convTerms) / dirtyMarketValue : 0;

  // Effective Duration & KRD via central finite difference (+- 1bp curve shift)
  const bp = 0.0001;
  const curveUp = shiftCurveParallel(curve, bp);
  const curveDn = shiftCurveParallel(curve, -bp);
  const spreadForShock = hasOptions ? (oasBps ?? 0) / 10_000 : zSpreadDec;

  const pUp = hasOptions
    ? priceOptionEmbeddedOnLattice(
        bond,
        schedule,
        curveUp,
        settlementDate,
        spreadForShock,
        shortRateVolBps,
      )
    : dirtyPriceOnCurve(futureFlows, curveUp, spreadForShock);
  const pDn = hasOptions
    ? priceOptionEmbeddedOnLattice(
        bond,
        schedule,
        curveDn,
        settlementDate,
        spreadForShock,
        shortRateVolBps,
      )
    : dirtyPriceOnCurve(futureFlows, curveDn, spreadForShock);

  const effectiveDuration =
    dirtyMarketValue > 0 ? (pDn - pUp) / (2 * bp * dirtyMarketValue) : 0;
  const dv01Total = (pDn - pUp) / 2;
  const dv01Per100 = dv01Total * scaleTo100;

  // Key Rate Durations
  const keyRateDurations: Record<string, number> = {};
  for (const tenor of DEFAULT_KRD_TENORS) {
    const kUp = shiftCurveKeyRate(curve, tenor, DEFAULT_KRD_TENORS, bp);
    const kDn = shiftCurveKeyRate(curve, tenor, DEFAULT_KRD_TENORS, -bp);
    const pkUp = hasOptions
      ? priceOptionEmbeddedOnLattice(
          bond,
          schedule,
          kUp,
          settlementDate,
          spreadForShock,
          shortRateVolBps,
        )
      : dirtyPriceOnCurve(futureFlows, kUp, spreadForShock);
    const pkDn = hasOptions
      ? priceOptionEmbeddedOnLattice(
          bond,
          schedule,
          kDn,
          settlementDate,
          spreadForShock,
          shortRateVolBps,
        )
      : dirtyPriceOnCurve(futureFlows, kDn, spreadForShock);
    keyRateDurations[`${tenor}Y`] =
      dirtyMarketValue > 0 ? (pkDn - pkUp) / (2 * bp * dirtyMarketValue) : 0;
  }

  let yieldToWorst: number | null = null;
  let worstWorkoutDate: ISODate | null = null;
  if (hasOptions) {
    const ytwRes = computeYieldToWorst(bond, schedule, settlementDate, dirtyMarketValue);
    yieldToWorst = ytwRes.ytw;
    worstWorkoutDate = ytwRes.workoutDate;
  }

  const risk: RiskMetrics = {
    ytm,
    zSpreadBps: zSpreadDec * 10_000,
    oasBps,
    yieldToWorst,
    worstWorkoutDate,
    macaulayDuration,
    modifiedDuration,
    effectiveDuration,
    dv01Per100,
    dv01Total,
    convexity,
    keyRateDurations,
  };

  return {
    bondId: bond.id,
    settlementDate,
    cleanPricePer100,
    dirtyPricePer100,
    accruedInterestPer100,
    cleanMarketValue,
    dirtyMarketValue,
    accruedMarketValue: accruedInterestTotal,
    remainingNotional,
    cashFlows: schedule,
    risk,
  };
}

/**
 * Flat Typed-Array Kernel for ultra-high-throughput batch bond valuation & stress-shock evaluation.
 * Prices `count` regular semi-annual/annual bonds per invocation with zero object allocations in the hot loop.
 */
export function priceBatchFlat(
  coupons: Float64Array,
  yields: Float64Array,
  maturitiesYears: Float64Array,
  frequencies: Uint8Array,
  outDirtyPrices: Float64Array,
  outModifiedDurations: Float64Array,
): void {
  const n = coupons.length;
  for (let i = 0; i < n; i++) {
    const c = coupons[i]!;
    const y = yields[i]!;
    const T = maturitiesYears[i]!;
    const freq = frequencies[i] || 2;
    const periods = Math.max(1, Math.round(T * freq));
    const couponPerPeriod = (100 * c) / freq;
    const r = y / freq;
    const onePlusR = 1 + r;

    let pv = 0;
    let weightedPv = 0;
    let invPow = 1 / onePlusR;

    for (let k = 1; k <= periods; k++) {
      const cf = k === periods ? couponPerPeriod + 100 : couponPerPeriod;
      const discounted = cf * invPow;
      pv += discounted;
      weightedPv += (k / freq) * discounted;
      invPow /= onePlusR;
    }

    outDirtyPrices[i] = pv;
    outModifiedDurations[i] = pv > 0 ? weightedPv / (pv * onePlusR) : 0;
  }
}
