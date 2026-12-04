import assert from 'node:assert/strict';
import test from 'node:test';
import { bootstrapYieldCurve } from '../src/curve.ts';
import { analyzePriceElasticity } from '../src/elasticity.ts';
import { generateCashFlowSchedule } from '../src/schedule.ts';
import { handleWorkstationRequest } from '../src/server.ts';
import { SAMPLE_BONDS, SAMPLE_MARKET_DATA, SAMPLE_ORDER_BOOK_ELASTICITY } from '../src/sample_data.ts';
import {
  type BondTermSheet,
  BusinessDayConvention,
  CouponType,
  DayCountConvention,
  InterpolationMethod,
  StubConvention,
} from '../src/types.ts';

test('elasticity invariants: downward demand slope & issuance size monotonicity', () => {
  const lowIssuance = analyzePriceElasticity({
    ...SAMPLE_ORDER_BOOK_ELASTICITY,
    basePricePer100: 100.34,
    baseYield: 0.0825,
    modifiedDuration: 2.05,
    targetIssuanceNotional: 250_000_000,
  });
  const highIssuance = analyzePriceElasticity({
    ...SAMPLE_ORDER_BOOK_ELASTICITY,
    basePricePer100: 100.34,
    baseYield: 0.0825,
    modifiedDuration: 2.05,
    targetIssuanceNotional: 650_000_000,
  });

  // Clearing demand matches target issuance inside order book interior
  assert.ok(Math.abs(lowIssuance.clearingDemandNotional - 250_000_000) < 1);
  assert.ok(Math.abs(highIssuance.clearingDemandNotional - 650_000_000) < 1);

  // Higher issuance requires a lower clearing price & higher clearing yield
  assert.ok(highIssuance.clearingPricePer100 < lowIssuance.clearingPricePer100);
  assert.ok(highIssuance.clearingYield > lowIssuance.clearingYield);

  // Law of demand: price elasticity < 0 everywhere on curve
  for (const pt of lowIssuance.curve) {
    assert.ok(pt.pointPriceElasticity < 0);
  }
  for (let i = 1; i < lowIssuance.curve.length; i++) {
    assert.ok(lowIssuance.curve[i]!.demandNotional <= lowIssuance.curve[i - 1]!.demandNotional);
  }
});

test('adversarial term-sheet & market-data input validation rejects malformed specs', () => {
  const valid = SAMPLE_BONDS[0]!;
  assert.throws(() => generateCashFlowSchedule({ ...valid, faceValue: -100 }), RangeError);
  assert.throws(
    () => generateCashFlowSchedule({ ...valid, issueDate: '2035-01-01', maturityDate: '2030-01-01' }),
    RangeError,
  );
  assert.throws(
    () =>
      generateCashFlowSchedule({
        ...valid,
        couponType: CouponType.AMORTIZING,
        amortizationSchedule: [
          { date: '2027-01-01', principalFraction: 0.6 },
          { date: '2028-01-01', principalFraction: 0.5 },
        ],
      }),
    RangeError,
  );
  assert.throws(
    () =>
      bootstrapYieldCurve({
        valuationDate: '2026-12-04',
        currency: 'INR',
        interpolation: InterpolationMethod.LOG_LINEAR_DF,
        instruments: [
          { tenorYears: 2, rate: 0.07, kind: 'ZERO' },
          { tenorYears: 2, rate: 0.072, kind: 'ZERO' },
        ],
      }),
    RangeError,
  );
  const badCal: BondTermSheet = {
    id: 'BAD-CAL',
    name: 'Bad Calendar',
    currency: 'INR',
    faceValue: 1000,
    issueDate: '2026-01-01',
    maturityDate: '2028-01-01',
    couponType: CouponType.FIXED,
    couponRate: 0.05,
    frequency: 2,
    dayCount: DayCountConvention.ACT_365F,
    businessDayConvention: BusinessDayConvention.FOLLOWING,
    stubConvention: StubConvention.NONE,
    endOfMonth: false,
    calendarId: 'NON_EXISTENT',
  };
  assert.throws(() => generateCashFlowSchedule(badCal), /Unknown holiday calendar/);
});

test('workstation HTTP router serves dashboard, evaluation, pricing, elasticity, and 404/400', async () => {
  const htmlRes = await handleWorkstationRequest('GET', '/');
  assert.equal(htmlRes.status, 200);
  assert.ok(htmlRes.body.includes('Yubi High-Precision Bond Pricing'));

  const evalRes = await handleWorkstationRequest('GET', '/api/evaluate');
  assert.equal(evalRes.status, 200);
  const evalJson = JSON.parse(evalRes.body) as { portfolioResults: unknown[] };
  assert.equal(evalJson.portfolioResults.length, SAMPLE_BONDS.length);

  const curveRes = await handleWorkstationRequest('GET', '/api/curve');
  assert.equal(curveRes.status, 200);
  const curveJson = JSON.parse(curveRes.body) as { nodes: unknown[]; points: unknown[] };
  assert.ok(curveJson.nodes.length >= 10 && curveJson.points.length >= 50);

  const priceRes = await handleWorkstationRequest(
    'POST',
    '/api/price',
    JSON.stringify({ bond: SAMPLE_BONDS[0], settlementDate: SAMPLE_MARKET_DATA.valuationDate }),
  );
  assert.equal(priceRes.status, 200);
  const priced = JSON.parse(priceRes.body) as { bondId: string; dirtyPricePer100: number };
  assert.equal(priced.bondId, SAMPLE_BONDS[0]!.id);
  assert.ok(priced.dirtyPricePer100 > 0);

  const elRes = await handleWorkstationRequest(
    'POST',
    '/api/elasticity',
    JSON.stringify({ targetIssuanceNotional: 450_000_000 }),
  );
  assert.equal(elRes.status, 200);
  const el = JSON.parse(elRes.body) as { pointPriceElasticityAtClearing: number };
  assert.ok(el.pointPriceElasticityAtClearing < 0);

  const notFoundRes = await handleWorkstationRequest('GET', '/api/unknown');
  assert.equal(notFoundRes.status, 404);

  const badJsonRes = await handleWorkstationRequest('POST', '/api/price', '{invalid');
  assert.equal(badJsonRes.status, 400);
});
