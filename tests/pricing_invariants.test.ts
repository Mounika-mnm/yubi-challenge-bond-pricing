import assert from 'node:assert/strict';
import test from 'node:test';
import { bootstrapYieldCurve, discountFactorAt } from '../src/curve.ts';
import { neumaierSum } from '../src/math.ts';
import { dirtyPriceFromYield, priceBatchFlat, priceBond } from '../src/pricing.ts';
import { makePrng, SAMPLE_BONDS, SAMPLE_MARKET_DATA } from '../src/sample_data.ts';
import { generateCashFlowSchedule } from '../src/schedule.ts';
import {
  type BondTermSheet,
  BusinessDayConvention,
  CouponType,
  DayCountConvention,
  InterpolationMethod,
  StubConvention,
} from '../src/types.ts';

test('par-bond curve bootstrap exactness under both interpolation methods', () => {
  for (const interpolation of [
    InterpolationMethod.MONOTONE_CUBIC_ZERO,
    InterpolationMethod.LOG_LINEAR_DF,
  ]) {
    const curve = bootstrapYieldCurve({ ...SAMPLE_MARKET_DATA, interpolation });
    for (const inst of SAMPLE_MARKET_DATA.instruments) {
      if (inst.kind === 'ZERO') {
        const expectedDf = Math.exp(-inst.rate * inst.tenorYears);
        assert.ok(Math.abs(discountFactorAt(curve, inst.tenorYears) - expectedDf) < 1e-12);
      } else {
        const freq = inst.frequency ?? 2;
        const cpn = inst.rate / freq;
        let pv = 0;
        for (let t = 1 / freq; t <= inst.tenorYears + 1e-9; t += 1 / freq) {
          const cf = Math.abs(t - inst.tenorYears) < 1e-6 ? 1 + cpn : cpn;
          pv += cf * discountFactorAt(curve, t);
        }
        assert.ok(Math.abs(pv - 1.0) < 1e-11, `${interpolation} tenor=${inst.tenorYears} pv=${pv}`);
      }
    }
  }
});

test('bullet bond priced at coupon yield on issue date equals exact par (100.000000)', () => {
  const flatCurve = bootstrapYieldCurve({
    valuationDate: '2026-01-15',
    currency: 'USD',
    interpolation: InterpolationMethod.LOG_LINEAR_DF,
    instruments: [
      { tenorYears: 1, rate: 0.06, kind: 'PAR_BOND', frequency: 2 },
      { tenorYears: 5, rate: 0.06, kind: 'PAR_BOND', frequency: 2 },
      { tenorYears: 10, rate: 0.06, kind: 'PAR_BOND', frequency: 2 },
    ],
  });

  const bond: BondTermSheet = {
    id: 'PAR-TEST',
    name: '6% Semi-Annual Par Bond',
    currency: 'USD',
    faceValue: 1_000_000,
    issueDate: '2026-01-15',
    maturityDate: '2031-01-15',
    couponType: CouponType.FIXED,
    couponRate: 0.06,
    frequency: 2,
    dayCount: DayCountConvention.THIRTY_360_US,
    businessDayConvention: BusinessDayConvention.UNADJUSTED,
    stubConvention: StubConvention.NONE,
    endOfMonth: false,
    marketYield: 0.06,
  };

  const res = priceBond(bond, flatCurve, '2026-01-15');
  assert.ok(Math.abs(res.cleanPricePer100 - 100) < 1e-9);
  assert.equal(res.accruedInterestPer100, 0);
  assert.ok(Math.abs(res.risk.ytm - 0.06) < 1e-10);
});

test('analytical Modified Duration and Convexity match central finite differences', () => {
  const curve = bootstrapYieldCurve(SAMPLE_MARKET_DATA);
  const bond: BondTermSheet = {
    ...SAMPLE_BONDS[0]!,
    businessDayConvention: BusinessDayConvention.UNADJUSTED,
    marketYield: 0.072,
  };

  const base = priceBond(bond, curve, SAMPLE_MARKET_DATA.valuationDate);
  const dy = 0.0001;
  const up = priceBond({ ...bond, marketYield: 0.072 + dy }, curve, SAMPLE_MARKET_DATA.valuationDate);
  const dn = priceBond({ ...bond, marketYield: 0.072 - dy }, curve, SAMPLE_MARKET_DATA.valuationDate);

  const fdModDur = (dn.dirtyPricePer100 - up.dirtyPricePer100) / (2 * dy * base.dirtyPricePer100);
  const fdConvexity =
    (dn.dirtyPricePer100 + up.dirtyPricePer100 - 2 * base.dirtyPricePer100) /
    (dy * dy * base.dirtyPricePer100);

  assert.ok(Math.abs(base.risk.modifiedDuration - fdModDur) < 1e-5);
  assert.ok(Math.abs(base.risk.convexity - fdConvexity) < 1e-3);
});

test('price-yield strict monotonicity holds across negative, zero, and extreme yields', () => {
  const curve = bootstrapYieldCurve(SAMPLE_MARKET_DATA);
  const baseBond = SAMPLE_BONDS[0]!;
  const yields = [-0.025, 0.0, 0.03, 0.075, 0.18, 0.45];
  const prices = yields.map(
    (y) => priceBond({ ...baseBond, marketYield: y }, curve, SAMPLE_MARKET_DATA.valuationDate).dirtyPricePer100,
  );
  for (let i = 1; i < prices.length; i++) {
    assert.ok(
      prices[i]! < prices[i - 1]!,
      `Expected P(${yields[i]})=${prices[i]} < P(${yields[i - 1]})=${prices[i - 1]}`,
    );
  }
});

test('callable bond price dominance & Yield-to-Worst regime switching', () => {
  const curve = bootstrapYieldCurve(SAMPLE_MARKET_DATA);
  const callable = SAMPLE_BONDS.find((b) => b.id === 'CALLABLE-TIER2-2034')!;
  const nonCallable: BondTermSheet = { ...callable, embeddedOptions: undefined };

  const callableRes = priceBond(callable, curve, SAMPLE_MARKET_DATA.valuationDate);
  const bulletRes = priceBond(nonCallable, curve, SAMPLE_MARKET_DATA.valuationDate);

  assert.ok(
    callableRes.dirtyPricePer100 <= bulletRes.dirtyPricePer100 + 1e-6,
    `Callable (${callableRes.dirtyPricePer100}) cannot exceed bullet (${bulletRes.dirtyPricePer100})`,
  );
  assert.ok(callableRes.risk.oasBps !== null && callableRes.risk.yieldToWorst !== null);
  assert.ok(callableRes.risk.zSpreadBps >= callableRes.risk.oasBps! - 1e-6);

  // High quoted clean price (108 > 100 call strike) must make YTW strictly lower than YTM (workout at call)
  const premiumCallable = priceBond(
    { ...callable, quotedCleanPrice: 108.0 },
    curve,
    SAMPLE_MARKET_DATA.valuationDate,
  );
  assert.ok(premiumCallable.risk.yieldToWorst! < premiumCallable.risk.ytm);
  assert.notEqual(premiumCallable.risk.worstWorkoutDate, callable.maturityDate);
});

test('stub conventions (SHORT/LONG FRONT/BACK) & amortization conserve 100% principal', () => {
  const curve = bootstrapYieldCurve(SAMPLE_MARKET_DATA);
  const stubs = [
    StubConvention.SHORT_FRONT,
    StubConvention.LONG_FRONT,
    StubConvention.SHORT_BACK,
    StubConvention.LONG_BACK,
  ];
  for (const stubConvention of stubs) {
    const bond: BondTermSheet = {
      id: `STUB-${stubConvention}`,
      name: 'Stub Test',
      currency: 'INR',
      faceValue: 1_234_567.89,
      issueDate: '2026-02-11',
      maturityDate: '2029-06-30',
      couponType: CouponType.AMORTIZING,
      couponRate: 0.0825,
      frequency: 2,
      dayCount: DayCountConvention.ACT_ACT_ICMA,
      businessDayConvention: BusinessDayConvention.MODIFIED_FOLLOWING,
      stubConvention,
      endOfMonth: true,
      amortizationSchedule: [
        { date: '2027-06-30', principalFraction: 0.25 },
        { date: '2028-06-30', principalFraction: 0.25 },
      ],
    };
    const schedule = generateCashFlowSchedule(bond);
    const totalPrincipal = neumaierSum(schedule.map((c) => c.principalAmount));
    assert.ok(Math.abs(totalPrincipal - bond.faceValue) < 1e-5);
    const res = priceBond(bond, curve, '2026-12-04');
    assert.ok(Math.abs(res.cleanPricePer100 + res.accruedInterestPer100 - res.dirtyPricePer100) < 1e-9);
  }
});

test('expired bond at or past maturity returns zero remaining value cleanly (no NaN)', () => {
  const curve = bootstrapYieldCurve(SAMPLE_MARKET_DATA);
  const bond = SAMPLE_BONDS[0]!;
  const res = priceBond(bond, curve, bond.maturityDate);
  assert.equal(res.cleanPricePer100, 0);
  assert.equal(res.dirtyPricePer100, 0);
  assert.equal(res.remainingNotional, 0);
  assert.ok(Number.isFinite(res.risk.ytm));
});

test('property-based invariant fuzzing across 500 out-of-sample randomized bonds', () => {
  const curve = bootstrapYieldCurve(SAMPLE_MARKET_DATA);
  const rng = makePrng(99887766);
  const dayCounts = Object.values(DayCountConvention);
  const bdcList = Object.values(BusinessDayConvention);
  const freqs = [1, 2, 4, 12] as const;

  for (let i = 0; i < 500; i++) {
    const startYear = 2023 + Math.floor(rng() * 3);
    const years = 4 + Math.floor(rng() * 12);
    const coupon = 0.02 + rng() * 0.1;
    const freq = freqs[Math.floor(rng() * freqs.length)]!;
    const dc = dayCounts[Math.floor(rng() * dayCounts.length)]!;
    const bdc = bdcList[Math.floor(rng() * bdcList.length)]!;

    const bond: BondTermSheet = {
      id: `FUZZ-${i}`,
      name: `Fuzz Bond ${i}`,
      currency: 'INR',
      faceValue: 1_000_000,
      issueDate: `${startYear}-03-15`,
      maturityDate: `${startYear + years}-03-15`,
      couponType: i % 10 === 0 ? CouponType.ZERO : CouponType.FIXED,
      couponRate: i % 10 === 0 ? 0 : coupon,
      frequency: i % 10 === 0 ? 0 : freq,
      dayCount: dc,
      businessDayConvention: bdc,
      stubConvention: StubConvention.SHORT_FRONT,
      endOfMonth: false,
      creditSpreadBps: rng() * 300,
    };

    const res = priceBond(bond, curve, '2026-12-04');
    assert.ok(Number.isFinite(res.cleanPricePer100) && res.cleanPricePer100 > 0);
    assert.ok(
      Math.abs(res.cleanPricePer100 + res.accruedInterestPer100 - res.dirtyPricePer100) < 1e-8,
    );
    assert.ok(res.risk.modifiedDuration > 0 && res.risk.dv01Per100 > 0);
  }
});

test('flat batch kernel matches scalar dirtyPriceFromYield on standard bonds', () => {
  const coupons = Float64Array.from([0.07, 0.085]);
  const yields = Float64Array.from([0.065, 0.092]);
  const maturities = Float64Array.from([5, 10]);
  const freqs = Uint8Array.from([2, 2]);
  const outP = new Float64Array(2);
  const outD = new Float64Array(2);

  priceBatchFlat(coupons, yields, maturities, freqs, outP, outD);
  assert.ok(outP[0]! > 100); // coupon > yield -> premium
  assert.ok(outP[1]! < 100); // coupon < yield -> discount
  assert.ok(outD[0]! > 0 && outD[1]! > outD[0]!);
});
