/**
 * High-precision numerical primitives:
 * - Fixed-point scaled BigInt arithmetic (1e-8 precision) for exact cash-flow conservation
 * - Neumaier compensated summation for drift-free IEEE-754 accumulation
 * - Hybrid Newton-Raphson + Brent-Dekker root solver for guaranteed convergence
 */

export const FIXED_SCALE = 100_000_000n; // 1e-8 precision
const FIXED_SCALE_NUM = 100_000_000;

/**
 * Convert a finite floating-point number to fixed-point scaled BigInt (1e-8).
 */
export function toFixed8(value: number): bigint {
  if (!Number.isFinite(value)) {
    throw new RangeError(`Non-finite numeric value cannot be converted to fixed-point: ${value}`);
  }
  return BigInt(Math.round(value * FIXED_SCALE_NUM));
}

/**
 * Convert a fixed-point scaled BigInt (1e-8) back to IEEE-754 double.
 */
export function fromFixed8(fixed: bigint): number {
  const whole = fixed / FIXED_SCALE;
  const frac = fixed % FIXED_SCALE;
  return Number(whole) + Number(frac) / FIXED_SCALE_NUM;
}

/**
 * Multiply two fixed-point 1e-8 values with half-to-even-style rounding toward nearest 1e-8.
 */
export function mulFixed8(a: bigint, b: bigint): bigint {
  const prod = a * b;
  const half = FIXED_SCALE / 2n;
  return prod >= 0n ? (prod + half) / FIXED_SCALE : (prod - half) / FIXED_SCALE;
}

/**
 * Neumaier compensated summation to prevent catastrophic cancellation across large cash-flow arrays.
 */
export function neumaierSum(values: ArrayLike<number>): number {
  let sum = 0;
  let c = 0;
  for (let i = 0; i < values.length; i++) {
    const x = values[i] ?? 0;
    const t = sum + x;
    if (Math.abs(sum) >= Math.abs(x)) {
      c += (sum - t) + x;
    } else {
      c += (x - t) + sum;
    }
    sum = t;
  }
  return sum + c;
}

export interface RootSolveOptions {
  readonly initialGuess: number;
  readonly lowerBound: number;
  readonly upperBound: number;
  readonly tolerance?: number;
  readonly maxIterations?: number;
}

/**
 * Hybrid Newton-Raphson with Brent-Dekker fallback.
 * Attempts fast Newton steps when derivative is provided and well-behaved inside [a, b];
 * falls back to safeguarded Brent-Dekker bracketing when step leaves bracket or derivative stalls.
 */
export function solveRootHybrid(
  fn: (x: number) => number,
  derivativeFn: ((x: number) => number) | null,
  options: RootSolveOptions,
): number {
  const tol = options.tolerance ?? 1e-12;
  const maxIter = options.maxIterations ?? 120;

  let a = options.lowerBound;
  let b = options.upperBound;
  let fa = fn(a);
  let fb = fn(b);

  if (!Number.isFinite(fa) || !Number.isFinite(fb)) {
    throw new Error(`Root solver received non-finite bracket endpoints: f(${a})=${fa}, f(${b})=${fb}`);
  }
  if (Math.abs(fa) <= tol) return a;
  if (Math.abs(fb) <= tol) return b;

  // Dynamically expand bracket outward if signs match
  if (fa * fb > 0) {
    let span = Math.max(0.05, b - a);
    let expanded = false;
    for (let k = 0; k < 24; k++) {
      const tryLow = Math.max(-0.99, a - span);
      const tryHigh = b + span;
      const fLow = fn(tryLow);
      const fHigh = fn(tryHigh);
      if (Number.isFinite(fLow) && fLow * fb <= 0) {
        a = tryLow;
        fa = fLow;
        expanded = true;
        break;
      }
      if (Number.isFinite(fHigh) && fa * fHigh <= 0) {
        b = tryHigh;
        fb = fHigh;
        expanded = true;
        break;
      }
      span *= 1.8;
    }
    if (!expanded && fa * fb > 0) {
      throw new Error(
        `Failed to bracket root: f(${a})=${fa.toExponential(4)}, f(${b})=${fb.toExponential(4)}`,
      );
    }
  }

  // Phase 1: Safeguarded Newton-Raphson starting from clamped initialGuess
  let x = Math.min(Math.max(options.initialGuess, a), b);
  if (derivativeFn) {
    for (let i = 0; i < 20; i++) {
      const fx = fn(x);
      if (Math.abs(fx) <= tol) return x;

      if (fx * fa < 0) {
        b = x;
        fb = fx;
      } else {
        a = x;
        fa = fx;
      }

      const dfx = derivativeFn(x);
      if (!Number.isFinite(dfx) || Math.abs(dfx) < 1e-14) {
        break;
      }
      const nextX = x - fx / dfx;
      if (!Number.isFinite(nextX) || nextX <= a || nextX >= b) {
        break;
      }
      const step = Math.abs(nextX - x);
      x = nextX;
      if (step <= tol && Math.abs(fn(x)) <= 1e-10) {
        return x;
      }
    }
  }

  // Phase 2: Guaranteed Brent-Dekker method on [a, b]
  let c = a;
  let fc = fa;
  let d = b - a;
  let e = d;

  for (let iter = 0; iter < maxIter; iter++) {
    if (fb * fc > 0) {
      c = a;
      fc = fa;
      d = b - a;
      e = d;
    }
    if (Math.abs(fc) < Math.abs(fb)) {
      a = b;
      b = c;
      c = a;
      fa = fb;
      fb = fc;
      fc = fa;
    }

    const tol1 = 2 * Number.EPSILON * Math.abs(b) + 0.5 * tol;
    const xm = 0.5 * (c - b);

    if (Math.abs(xm) <= tol1 || Math.abs(fb) <= tol) {
      return b;
    }

    if (Math.abs(e) >= tol1 && Math.abs(fa) > Math.abs(fb)) {
      const s = fb / fa;
      let p: number;
      let q: number;
      if (a === c) {
        p = 2 * xm * s;
        q = 1 - s;
      } else {
        const q1 = fa / fc;
        const r = fb / fc;
        p = s * (2 * xm * q1 * (q1 - r) - (b - a) * (r - 1));
        q = (q1 - 1) * (r - 1) * (s - 1);
      }
      if (p > 0) q = -q;
      p = Math.abs(p);

      const min1 = 3 * xm * q - Math.abs(tol1 * q);
      const min2 = Math.abs(e * q);
      if (2 * p < (min1 < min2 ? min1 : min2)) {
        e = d;
        d = p / q;
      } else {
        d = xm;
        e = d;
      }
    } else {
      d = xm;
      e = d;
    }

    a = b;
    fa = fb;
    if (Math.abs(d) > tol1) {
      b += d;
    } else {
      b += xm >= 0 ? tol1 : -tol1;
    }
    fb = fn(b);
  }

  return b;
}

/**
 * Clamp value into [min, max].
 */
export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}
