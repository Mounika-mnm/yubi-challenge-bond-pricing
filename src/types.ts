/**
 * Domain types and convention constants for the Yubi High-Precision Bond Pricing Engine.
 * Uses erasable TypeScript syntax (`as const` + union types) for direct Node.js 24 execution.
 */

export const DayCountConvention = {
  ACT_360: 'ACT/360',
  ACT_365F: 'ACT/365F',
  ACT_ACT_ISDA: 'ACT/ACT_ISDA',
  ACT_ACT_ICMA: 'ACT/ACT_ICMA',
  THIRTY_360_US: '30/360_US',
  THIRTY_E_360: '30E/360',
  THIRTY_E_360_ISDA: '30E/360_ISDA',
} as const;
export type DayCountConvention = (typeof DayCountConvention)[keyof typeof DayCountConvention];

export const BusinessDayConvention = {
  UNADJUSTED: 'UNADJUSTED',
  FOLLOWING: 'FOLLOWING',
  MODIFIED_FOLLOWING: 'MODIFIED_FOLLOWING',
  PRECEDING: 'PRECEDING',
  MODIFIED_PRECEDING: 'MODIFIED_PRECEDING',
} as const;
export type BusinessDayConvention =
  (typeof BusinessDayConvention)[keyof typeof BusinessDayConvention];

export const StubConvention = {
  NONE: 'NONE',
  SHORT_FRONT: 'SHORT_FRONT',
  LONG_FRONT: 'LONG_FRONT',
  SHORT_BACK: 'SHORT_BACK',
  LONG_BACK: 'LONG_BACK',
} as const;
export type StubConvention = (typeof StubConvention)[keyof typeof StubConvention];

export const CouponType = {
  FIXED: 'FIXED',
  ZERO: 'ZERO',
  STEP_UP: 'STEP_UP',
  FLOATING: 'FLOATING',
  AMORTIZING: 'AMORTIZING',
} as const;
export type CouponType = (typeof CouponType)[keyof typeof CouponType];

export const InterpolationMethod = {
  LOG_LINEAR_DF: 'LOG_LINEAR_DF',
  MONOTONE_CUBIC_ZERO: 'MONOTONE_CUBIC_ZERO',
} as const;
export type InterpolationMethod =
  (typeof InterpolationMethod)[keyof typeof InterpolationMethod];

export type ISODate = string; // YYYY-MM-DD

export interface HolidayCalendar {
  readonly id: string;
  readonly weekendDays: readonly number[]; // 0 = Sun, 6 = Sat
  readonly holidays: ReadonlySet<string>; // YYYY-MM-DD
}

export interface StepCoupon {
  readonly effectiveDate: ISODate;
  readonly annualRate: number; // decimal, e.g. 0.085 for 8.50%
}

export interface AmortizationStep {
  readonly date: ISODate;
  /** Fraction of original face repaid on this date (in [0, 1]). */
  readonly principalFraction: number;
}

export interface EmbeddedOption {
  readonly type: 'CALL' | 'PUT';
  readonly exerciseDate: ISODate;
  /** Strike price per 100 of remaining notional (clean). */
  readonly strikePrice: number;
}

export interface BondTermSheet {
  readonly id: string;
  readonly name: string;
  readonly currency: string;
  readonly faceValue: number;
  readonly issueDate: ISODate;
  readonly maturityDate: ISODate;
  readonly couponType: CouponType;
  /** Annual coupon rate as decimal (e.g. 0.075 = 7.50%). For FLOATING, acts as fallback/initial rate. */
  readonly couponRate: number;
  /** Payments per year: 0 (zero-coupon), 1, 2, 4, or 12. */
  readonly frequency: 0 | 1 | 2 | 4 | 12;
  readonly dayCount: DayCountConvention;
  readonly businessDayConvention: BusinessDayConvention;
  readonly stubConvention: StubConvention;
  readonly endOfMonth: boolean;
  readonly calendarId?: string;
  /** Credit spread over benchmark curve in basis points. */
  readonly creditSpreadBps?: number;
  /** Floating-rate note parameters. */
  readonly floatingSpreadBps?: number;
  readonly floatingCap?: number;
  readonly floatingFloor?: number;
  /** Step-up / Step-down rate overrides. */
  readonly stepSchedule?: readonly StepCoupon[];
  /** Custom amortization schedule; fractions should sum <= 1 (remainder paid at maturity). */
  readonly amortizationSchedule?: readonly AmortizationStep[];
  /** Embedded call/put schedule. */
  readonly embeddedOptions?: readonly EmbeddedOption[];
  /** Optional reference yield for street YTM comparison or quoting. */
  readonly marketYield?: number;
  /** Optional quoted clean price per 100 face for reverse YTM / Z-spread solving. */
  readonly quotedCleanPrice?: number;
}

export interface CashFlowItem {
  readonly index: number;
  readonly accrualStart: ISODate;
  readonly accrualEnd: ISODate;
  readonly paymentDate: ISODate;
  readonly refPeriodStart: ISODate;
  readonly refPeriodEnd: ISODate;
  readonly dayCountFraction: number;
  readonly annualizedRate: number;
  readonly notionalStart: number;
  readonly couponAmount: number;
  readonly principalAmount: number;
  readonly totalCashFlow: number;
  readonly isStub: boolean;
}

export interface BenchmarkInstrument {
  readonly tenorYears: number;
  readonly rate: number; // par yield or zero rate as decimal
  readonly kind: 'ZERO' | 'PAR_BOND';
  readonly frequency?: 1 | 2 | 4;
}

export interface MarketDataSnapshot {
  readonly valuationDate: ISODate;
  readonly currency: string;
  readonly interpolation: InterpolationMethod;
  readonly instruments: readonly BenchmarkInstrument[];
  /** Annualized short-rate volatility for lattice OAS pricing (e.g. 0.12 = 12% lognormal or 0.0085 normal). */
  readonly shortRateVolBps?: number;
}

export interface BootstrappedCurve {
  readonly valuationDate: ISODate;
  readonly interpolation: InterpolationMethod;
  readonly times: Float64Array;
  readonly zeroRates: Float64Array; // continuously compounded zero rates
  readonly discountFactors: Float64Array;
}

export interface RiskMetrics {
  readonly ytm: number;
  readonly zSpreadBps: number;
  readonly oasBps: number | null;
  readonly yieldToWorst: number | null;
  readonly worstWorkoutDate: ISODate | null;
  readonly macaulayDuration: number;
  readonly modifiedDuration: number;
  readonly effectiveDuration: number;
  readonly dv01Per100: number;
  readonly dv01Total: number;
  readonly convexity: number;
  readonly keyRateDurations: Readonly<Record<string, number>>;
}

export interface PricingResult {
  readonly bondId: string;
  readonly settlementDate: ISODate;
  readonly cleanPricePer100: number;
  readonly dirtyPricePer100: number;
  readonly accruedInterestPer100: number;
  readonly cleanMarketValue: number;
  readonly dirtyMarketValue: number;
  readonly accruedMarketValue: number;
  readonly remainingNotional: number;
  readonly cashFlows: readonly CashFlowItem[];
  readonly risk: RiskMetrics;
}

export interface DemandOrderBid {
  readonly bidderId: string;
  readonly maxYield?: number;
  readonly limitPricePer100: number;
  readonly quantityNotional: number;
}

export interface DemandElasticityInput {
  readonly bondId: string;
  readonly basePricePer100: number;
  readonly baseYield: number;
  readonly modifiedDuration: number;
  readonly targetIssuanceNotional: number;
  /** Explicit order book bids (optional; if omitted, uses parametric demand model). */
  readonly bids?: readonly DemandOrderBid[];
  /** Parametric demand curve parameters when continuous demand curve is evaluated. */
  readonly referenceDemandNotional?: number;
  /** Magnitude of price elasticity parameter (> 0; e.g., 1.8 means 1% price rise drops demand ~1.8%). */
  readonly elasticityParam?: number;
  /** Logistic saturation steepness in yield-bps space. */
  readonly spreadSensitivityPerBps?: number;
}

export interface DemandCurvePoint {
  readonly pricePer100: number;
  readonly yieldRate: number;
  readonly demandNotional: number;
  readonly pointPriceElasticity: number;
  readonly pointYieldElasticity: number;
  readonly bidToCover: number;
}

export interface ElasticityResult {
  readonly bondId: string;
  readonly clearingPricePer100: number;
  readonly clearingYield: number;
  readonly clearingDemandNotional: number;
  readonly targetIssuanceNotional: number;
  readonly bidToCoverAtBase: number;
  readonly bidToCoverAtClearing: number;
  readonly priceImpactBps: number;
  readonly pointPriceElasticityAtClearing: number;
  readonly pointYieldElasticityAtClearing: number;
  readonly arcPriceElasticity: number;
  readonly regime: 'INELASTIC' | 'UNIT_ELASTIC' | 'ELASTIC' | 'HIGHLY_ELASTIC';
  readonly curve: readonly DemandCurvePoint[];
}
