import {
  type BondTermSheet,
  BusinessDayConvention,
  CouponType,
  DayCountConvention,
  type DemandElasticityInput,
  InterpolationMethod,
  type MarketDataSnapshot,
  StubConvention,
} from './types.ts';

/**
 * Realistic Indian & global fixed-income evaluation snapshot (Sovereign + Corporate Debt).
 */
export const SAMPLE_MARKET_DATA: MarketDataSnapshot = {
  valuationDate: '2026-12-04',
  currency: 'INR',
  interpolation: InterpolationMethod.MONOTONE_CUBIC_ZERO,
  shortRateVolBps: 85,
  instruments: [
    { tenorYears: 0.25, rate: 0.0645, kind: 'ZERO' },
    { tenorYears: 0.5, rate: 0.0658, kind: 'ZERO' },
    { tenorYears: 1.0, rate: 0.0672, kind: 'PAR_BOND', frequency: 2 },
    { tenorYears: 2.0, rate: 0.0685, kind: 'PAR_BOND', frequency: 2 },
    { tenorYears: 3.0, rate: 0.0694, kind: 'PAR_BOND', frequency: 2 },
    { tenorYears: 5.0, rate: 0.0708, kind: 'PAR_BOND', frequency: 2 },
    { tenorYears: 7.0, rate: 0.0716, kind: 'PAR_BOND', frequency: 2 },
    { tenorYears: 10.0, rate: 0.0724, kind: 'PAR_BOND', frequency: 2 },
    { tenorYears: 15.0, rate: 0.0731, kind: 'PAR_BOND', frequency: 2 },
    { tenorYears: 30.0, rate: 0.0738, kind: 'PAR_BOND', frequency: 2 },
  ],
};

export const SAMPLE_BONDS: readonly BondTermSheet[] = [
  {
    id: 'IN-GSEC-2034',
    name: '7.26% Sovereign G-Sec 2034 (30/360 Semi-Annual)',
    currency: 'INR',
    faceValue: 1_000_000,
    issueDate: '2024-02-06',
    maturityDate: '2034-02-06',
    couponType: CouponType.FIXED,
    couponRate: 0.0726,
    frequency: 2,
    dayCount: DayCountConvention.THIRTY_360_US,
    businessDayConvention: BusinessDayConvention.MODIFIED_FOLLOWING,
    stubConvention: StubConvention.NONE,
    endOfMonth: false,
    calendarId: 'IN_MUMBAI',
    creditSpreadBps: 0,
  },
  {
    id: 'YUBI-AAA-2029',
    name: '8.45% AAA Corporate Bullet 2029 (ACT/365F Annual)',
    currency: 'INR',
    faceValue: 5_000_000,
    issueDate: '2025-05-15',
    maturityDate: '2029-05-15',
    couponType: CouponType.FIXED,
    couponRate: 0.0845,
    frequency: 1,
    dayCount: DayCountConvention.ACT_365F,
    businessDayConvention: BusinessDayConvention.FOLLOWING,
    stubConvention: StubConvention.NONE,
    endOfMonth: false,
    calendarId: 'IN_MUMBAI',
    creditSpreadBps: 115,
  },
  {
    id: 'ZERO-STRIP-2031',
    name: 'Zero-Coupon Sovereign Strip 2031 (ACT/ACT ISDA)',
    currency: 'INR',
    faceValue: 2_000_000,
    issueDate: '2026-01-15',
    maturityDate: '2031-01-15',
    couponType: CouponType.ZERO,
    couponRate: 0,
    frequency: 0,
    dayCount: DayCountConvention.ACT_ACT_ISDA,
    businessDayConvention: BusinessDayConvention.MODIFIED_FOLLOWING,
    stubConvention: StubConvention.NONE,
    endOfMonth: false,
    calendarId: 'IN_MUMBAI',
    creditSpreadBps: 25,
  },
  {
    id: 'NBFC-STEP-2030',
    name: 'NBFC Step-Up Senior Secured 2030 (Short Front Stub)',
    currency: 'INR',
    faceValue: 3_000_000,
    issueDate: '2026-02-10',
    maturityDate: '2030-06-30',
    couponType: CouponType.STEP_UP,
    couponRate: 0.0875,
    frequency: 2,
    dayCount: DayCountConvention.ACT_ACT_ICMA,
    businessDayConvention: BusinessDayConvention.MODIFIED_FOLLOWING,
    stubConvention: StubConvention.SHORT_FRONT,
    endOfMonth: true,
    calendarId: 'IN_MUMBAI',
    creditSpreadBps: 195,
    stepSchedule: [
      { effectiveDate: '2026-02-10', annualRate: 0.0875 },
      { effectiveDate: '2028-06-30', annualRate: 0.095 },
      { effectiveDate: '2029-06-30', annualRate: 0.1025 },
    ],
  },
  {
    id: 'INFRA-AMORT-2031',
    name: 'Toll-Road Amortizing Infra Bond 2031 (Quarterly)',
    currency: 'INR',
    faceValue: 4_000_000,
    issueDate: '2025-03-31',
    maturityDate: '2031-03-31',
    couponType: CouponType.AMORTIZING,
    couponRate: 0.091,
    frequency: 4,
    dayCount: DayCountConvention.ACT_365F,
    businessDayConvention: BusinessDayConvention.MODIFIED_FOLLOWING,
    stubConvention: StubConvention.NONE,
    endOfMonth: true,
    calendarId: 'IN_MUMBAI',
    creditSpreadBps: 165,
    amortizationSchedule: [
      { date: '2027-03-31', principalFraction: 0.2 },
      { date: '2028-03-31', principalFraction: 0.2 },
      { date: '2029-03-31', principalFraction: 0.2 },
      { date: '2030-03-31', principalFraction: 0.2 },
    ],
  },
  {
    id: 'PSU-FRN-2029',
    name: 'Collared Floating-Rate Note +140bps 2029 (ACT/360)',
    currency: 'INR',
    faceValue: 2_500_000,
    issueDate: '2026-06-01',
    maturityDate: '2029-06-01',
    couponType: CouponType.FLOATING,
    couponRate: 0.079,
    frequency: 4,
    dayCount: DayCountConvention.ACT_360,
    businessDayConvention: BusinessDayConvention.MODIFIED_FOLLOWING,
    stubConvention: StubConvention.NONE,
    endOfMonth: false,
    calendarId: 'IN_MUMBAI',
    creditSpreadBps: 120,
    floatingSpreadBps: 140,
    floatingFloor: 0.0725,
    floatingCap: 0.098,
  },
  {
    id: 'CALLABLE-TIER2-2034',
    name: '9.35% Callable Bank Tier-2 2034 (Call 2030 @ Par)',
    currency: 'INR',
    faceValue: 5_000_000,
    issueDate: '2024-09-15',
    maturityDate: '2034-09-15',
    couponType: CouponType.FIXED,
    couponRate: 0.0935,
    frequency: 2,
    dayCount: DayCountConvention.ACT_ACT_ISDA,
    businessDayConvention: BusinessDayConvention.MODIFIED_FOLLOWING,
    stubConvention: StubConvention.NONE,
    endOfMonth: false,
    calendarId: 'IN_MUMBAI',
    creditSpreadBps: 185,
    embeddedOptions: [
      { type: 'CALL', exerciseDate: '2030-09-15', strikePrice: 100 },
      { type: 'CALL', exerciseDate: '2032-09-15', strikePrice: 100 },
    ],
  },
];

export const SAMPLE_ORDER_BOOK_ELASTICITY: Omit<
  DemandElasticityInput,
  'basePricePer100' | 'baseYield' | 'modifiedDuration'
> = {
  bondId: 'YUBI-AAA-2029',
  targetIssuanceNotional: 500_000_000,
  bids: [
    { bidderId: 'MUTUAL-FUND-A', limitPricePer100: 102.6, quantityNotional: 120_000_000 },
    { bidderId: 'INSURANCE-CO-B', limitPricePer100: 101.9, quantityNotional: 160_000_000 },
    { bidderId: 'PENSION-TRUST-C', limitPricePer100: 101.35, quantityNotional: 140_000_000 },
    { bidderId: 'BANK-TREASURY-D', limitPricePer100: 100.85, quantityNotional: 150_000_000 },
    { bidderId: 'WEALTH-DESK-E', limitPricePer100: 100.2, quantityNotional: 130_000_000 },
    { bidderId: 'HEDGE-FUND-F', limitPricePer100: 99.4, quantityNotional: 180_000_000 },
  ],
};

/**
 * Deterministic Xorshift32 PRNG for reproducible out-of-sample batch & stress tests.
 */
export function makePrng(seed = 20261204): () => number {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}
