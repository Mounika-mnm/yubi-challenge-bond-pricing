import { solveRootHybrid } from './math.ts';
import {
  type BenchmarkInstrument,
  type BootstrappedCurve,
  InterpolationMethod,
  type MarketDataSnapshot,
} from './types.ts';

/**
 * Deterministic Yield Curve Bootstrapping & Arbitrage-Free Interpolation Engine.
 * Supports:
 * - Zero-coupon and Par-bond sequential bootstrapping
 * - Log-linear interpolation on discount factors (piecewise constant forward rates)
 * - Fritsch-Carlson Monotone Cubic Hermite (PCHIP) interpolation on zero rates
 */

export function bootstrapYieldCurve(market: MarketDataSnapshot): BootstrappedCurve {
  if (market.instruments.length === 0) {
    throw new RangeError('MarketDataSnapshot must contain at least one benchmark instrument');
  }

  const sorted = [...market.instruments].sort((a, b) => a.tenorYears - b.tenorYears);
  for (let i = 0; i < sorted.length; i++) {
    const inst = sorted[i]!;
    if (!Number.isFinite(inst.tenorYears) || inst.tenorYears <= 0) {
      throw new RangeError(`Benchmark tenorYears must be > 0, got ${inst.tenorYears}`);
    }
    if (i > 0 && inst.tenorYears <= sorted[i - 1]!.tenorYears) {
      throw new RangeError(`Duplicate benchmark tenorYears: ${inst.tenorYears}`);
    }
  }

  const timesList: number[] = [0];
  const zeroList: number[] = [sorted[0]!.rate];
  const dfList: number[] = [1];

  const buildPartialCurve = (): BootstrappedCurve => ({
    valuationDate: market.valuationDate,
    interpolation: market.interpolation,
    times: Float64Array.from(timesList),
    zeroRates: Float64Array.from(zeroList),
    discountFactors: Float64Array.from(dfList),
  });

  for (const inst of sorted) {
    if (inst.kind === 'ZERO') {
      const df = Math.exp(-inst.rate * inst.tenorYears);
      timesList.push(inst.tenorYears);
      zeroList.push(inst.rate);
      dfList.push(df);
      continue;
    }

    // Sequential par-bond bootstrapping: solve z(T) such that par bond PV == 1.0
    const freq = inst.frequency ?? 2;
    const dt = 1 / freq;
    const couponPerPeriod = inst.rate / freq;

    const paymentTimes: number[] = [];
    let t = dt;
    while (t < inst.tenorYears - 1e-9) {
      paymentTimes.push(t);
      t += dt;
    }
    paymentTimes.push(inst.tenorYears);

    const prevCurve = buildPartialCurve();
    const lastKnownT = timesList[timesList.length - 1]!;

    const parResidual = (candidateZeroRate: number): number => {
      const trialTimes = Float64Array.from([...timesList, inst.tenorYears]);
      const trialZeros = Float64Array.from([...zeroList, candidateZeroRate]);
      const trialDfs = Float64Array.from([
        ...dfList,
        Math.exp(-candidateZeroRate * inst.tenorYears),
      ]);
      const trialCurve: BootstrappedCurve = {
        valuationDate: market.valuationDate,
        interpolation: market.interpolation,
        times: trialTimes,
        zeroRates: trialZeros,
        discountFactors: trialDfs,
      };

      let pv = 0;
      for (let i = 0; i < paymentTimes.length; i++) {
        const pt = paymentTimes[i]!;
        const isFinal = i === paymentTimes.length - 1;
        const cf = isFinal ? 1 + couponPerPeriod : couponPerPeriod;
        const df =
          pt <= lastKnownT
            ? discountFactorAt(prevCurve, pt)
            : discountFactorAt(trialCurve, pt);
        pv += cf * df;
      }
      return pv - 1.0;
    };

    const solvedZero = solveRootHybrid(parResidual, null, {
      initialGuess: inst.rate,
      lowerBound: -0.05,
      upperBound: 0.5,
      tolerance: 1e-13,
      maxIterations: 100,
    });

    timesList.push(inst.tenorYears);
    zeroList.push(solvedZero);
    dfList.push(Math.exp(-solvedZero * inst.tenorYears));
  }

  // Set t=0 zero rate smoothly equal to first node
  zeroList[0] = zeroList[1]!;

  const finalTimes = Float64Array.from(timesList);
  const finalZeros = Float64Array.from(zeroList);
  const finalDfs = Float64Array.from(dfList);

  // Global Gauss-Seidel refinement for non-local interpolators (e.g. PCHIP cubic Hermite)
  // so every par pillar re-prices to 1.000000000000 under the complete global curve.
  if (market.interpolation === InterpolationMethod.MONOTONE_CUBIC_ZERO) {
    const fullCurve: BootstrappedCurve = {
      valuationDate: market.valuationDate,
      interpolation: market.interpolation,
      times: finalTimes,
      zeroRates: finalZeros,
      discountFactors: finalDfs,
    };

    for (let sweep = 0; sweep < 8; sweep++) {
      let maxErr = 0;
      for (let idx = 0; idx < sorted.length; idx++) {
        const inst = sorted[idx]!;
        if (inst.kind !== 'PAR_BOND') continue;
        const nodeIdx = idx + 1;
        const freq = inst.frequency ?? 2;
        const dt = 1 / freq;
        const couponPerPeriod = inst.rate / freq;

        const paymentTimes: number[] = [];
        let t = dt;
        while (t < inst.tenorYears - 1e-9) {
          paymentTimes.push(t);
          t += dt;
        }
        paymentTimes.push(inst.tenorYears);

        const globalParResidual = (z: number): number => {
          finalZeros[nodeIdx] = z;
          finalDfs[nodeIdx] = Math.exp(-z * inst.tenorYears);
          if (nodeIdx === 1) finalZeros[0] = z;

          let pv = 0;
          for (let i = 0; i < paymentTimes.length; i++) {
            const pt = paymentTimes[i]!;
            const isFinal = i === paymentTimes.length - 1;
            const cf = isFinal ? 1 + couponPerPeriod : couponPerPeriod;
            pv += cf * discountFactorAt(fullCurve, pt);
          }
          return pv - 1.0;
        };

        const currentErr = Math.abs(globalParResidual(finalZeros[nodeIdx]!));
        maxErr = Math.max(maxErr, currentErr);

        const refined = solveRootHybrid(globalParResidual, null, {
          initialGuess: finalZeros[nodeIdx]!,
          lowerBound: -0.05,
          upperBound: 0.5,
          tolerance: 1e-13,
          maxIterations: 80,
        });
        finalZeros[nodeIdx] = refined;
        finalDfs[nodeIdx] = Math.exp(-refined * inst.tenorYears);
        if (nodeIdx === 1) finalZeros[0] = refined;
      }
      if (maxErr < 1e-12) break;
    }
  }

  return {
    valuationDate: market.valuationDate,
    interpolation: market.interpolation,
    times: finalTimes,
    zeroRates: finalZeros,
    discountFactors: finalDfs,
  };
}

/**
 * Evaluate discount factor DF(t) on a bootstrapped curve using the curve's configured interpolator.
 */
export function discountFactorAt(curve: BootstrappedCurve, tYears: number): number {
  if (tYears <= 0) return 1.0;
  const zero = zeroRateAt(curve, tYears);
  return Math.exp(-zero * tYears);
}

/**
 * Evaluate continuously compounded zero rate r(t) at arbitrary tenor tYears >= 0.
 */
export function zeroRateAt(curve: BootstrappedCurve, tYears: number): number {
  const n = curve.times.length;
  if (n === 0) throw new Error('Empty yield curve');
  if (tYears <= curve.times[0]!) return curve.zeroRates[0]!;
  const maxT = curve.times[n - 1]!;
  if (tYears >= maxT) {
    // Flat forward extrapolation beyond final pillar preserves positive forward rates
    if (n >= 2) {
      const tPrev = curve.times[n - 2]!;
      const rPrev = curve.zeroRates[n - 2]!;
      const rLast = curve.zeroRates[n - 1]!;
      const fwdTail = (rLast * maxT - rPrev * tPrev) / (maxT - tPrev);
      return (rLast * maxT + fwdTail * (tYears - maxT)) / tYears;
    }
    return curve.zeroRates[n - 1]!;
  }

  // Binary search bracket [lo, lo + 1]
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (curve.times[mid]! <= tYears) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const t0 = curve.times[lo]!;
  const t1 = curve.times[lo + 1]!;

  if (curve.interpolation === InterpolationMethod.LOG_LINEAR_DF) {
    const lnDf0 = Math.log(curve.discountFactors[lo]!);
    const lnDf1 = Math.log(curve.discountFactors[lo + 1]!);
    const w = (tYears - t0) / (t1 - t0);
    const lnDf = lnDf0 + w * (lnDf1 - lnDf0);
    return -lnDf / tYears;
  }

  // Fritsch-Carlson Monotone Cubic Hermite (PCHIP) on zero rates
  return pchipEvaluate(curve.times, curve.zeroRates, lo, tYears);
}

/**
 * Instantaneous or finite-step forward rate f(t1, t2) under continuous compounding.
 */
export function forwardRate(curve: BootstrappedCurve, t1: number, t2: number): number {
  if (t2 <= t1) throw new RangeError(`t2 (${t2}) must exceed t1 (${t1})`);
  const df1 = discountFactorAt(curve, t1);
  const df2 = discountFactorAt(curve, t2);
  return Math.log(df1 / df2) / (t2 - t1);
}

/**
 * Create a parallel-shifted curve (deltaRate in decimal, e.g. 0.0001 for +1 bps).
 */
export function shiftCurveParallel(
  curve: BootstrappedCurve,
  deltaRate: number,
): BootstrappedCurve {
  const n = curve.times.length;
  const zeroRates = new Float64Array(n);
  const discountFactors = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = curve.times[i]!;
    const z = curve.zeroRates[i]! + deltaRate;
    zeroRates[i] = z;
    discountFactors[i] = t === 0 ? 1.0 : Math.exp(-z * t);
  }
  return {
    valuationDate: curve.valuationDate,
    interpolation: curve.interpolation,
    times: curve.times,
    zeroRates,
    discountFactors,
  };
}

/**
 * Create a key-rate triangular-tent bumped curve centered at targetTenorYears.
 */
export function shiftCurveKeyRate(
  curve: BootstrappedCurve,
  targetTenorYears: number,
  allKeyTenors: readonly number[],
  bumpDecimal: number,
): BootstrappedCurve {
  const sortedKeys = [...allKeyTenors].sort((a, b) => a - b);
  const idx = sortedKeys.indexOf(targetTenorYears);
  if (idx === -1) {
    throw new Error(`Key tenor ${targetTenorYears} not in key tenor grid`);
  }
  const leftKey = idx > 0 ? sortedKeys[idx - 1]! : 0;
  const rightKey = idx < sortedKeys.length - 1 ? sortedKeys[idx + 1]! : Infinity;

  const weightAt = (t: number): number => {
    if (t <= 0) return 0;
    if (t === targetTenorYears) return 1;
    if (idx === 0 && t < targetTenorYears) return 1;
    if (idx === sortedKeys.length - 1 && t > targetTenorYears) return 1;
    if (t > leftKey && t < targetTenorYears) {
      return (t - leftKey) / (targetTenorYears - leftKey);
    }
    if (t > targetTenorYears && t < rightKey) {
      return (rightKey - t) / (rightKey - targetTenorYears);
    }
    return 0;
  };

  const n = curve.times.length;
  const zeroRates = new Float64Array(n);
  const discountFactors = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = curve.times[i]!;
    const z = curve.zeroRates[i]! + bumpDecimal * weightAt(t);
    zeroRates[i] = z;
    discountFactors[i] = t === 0 ? 1.0 : Math.exp(-z * t);
  }
  return {
    valuationDate: curve.valuationDate,
    interpolation: curve.interpolation,
    times: curve.times,
    zeroRates,
    discountFactors,
  };
}

function pchipEvaluate(
  xs: Float64Array,
  ys: Float64Array,
  segIndex: number,
  x: number,
): number {
  const n = xs.length;
  const slopes = new Float64Array(n);
  const secants = new Float64Array(n - 1);

  for (let i = 0; i < n - 1; i++) {
    secants[i] = (ys[i + 1]! - ys[i]!) / (xs[i + 1]! - xs[i]!);
  }

  for (let i = 1; i < n - 1; i++) {
    const d0 = secants[i - 1]!;
    const d1 = secants[i]!;
    if (d0 * d1 <= 0) {
      slopes[i] = 0;
    } else {
      const h0 = xs[i]! - xs[i - 1]!;
      const h1 = xs[i + 1]! - xs[i]!;
      const w1 = 2 * h1 + h0;
      const w2 = h1 + 2 * h0;
      slopes[i] = (w1 + w2) / (w1 / d0 + w2 / d1);
    }
  }
  slopes[0] = secants[0] ?? 0;
  slopes[n - 1] = secants[n - 2] ?? 0;

  const h = xs[segIndex + 1]! - xs[segIndex]!;
  const s = (x - xs[segIndex]!) / h;
  const s2 = s * s;
  const s3 = s2 * s;

  const h00 = 2 * s3 - 3 * s2 + 1;
  const h10 = s3 - 2 * s2 + s;
  const h01 = -2 * s3 + 3 * s2;
  const h11 = s3 - s2;

  return (
    h00 * ys[segIndex]! +
    h10 * h * slopes[segIndex]! +
    h01 * ys[segIndex + 1]! +
    h11 * h * slopes[segIndex + 1]!
  );
}

export type { BenchmarkInstrument };
