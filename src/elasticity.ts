import { clamp, solveRootHybrid } from './math.ts';
import type {
  DemandCurvePoint,
  DemandElasticityInput,
  DemandOrderBid,
  ElasticityResult,
} from './types.ts';

/**
 * Price Elasticity of Demand & Primary Issuance Market-Clearing Engine.
 *
 * Models both:
 * 1. Discrete institutional order-book demand (smoothly interpolated via kernel bandwidth for differentiability)
 * 2. Parametric constant-elasticity / logistic fixed-income demand curve:
 *      Q(P) = Q_ref * (P / P_base)^(-eps) * logistic_saturation(P)
 *
 * Outputs:
 * - Uniform Dutch-auction clearing price & yield for target issuance size
 * - Point Price Elasticity of Demand: eps_P = (dQ / dP) * (P / Q)
 * - Point Yield Elasticity of Demand: eps_y = (dQ / dy) * (y / Q)
 * - Arc Elasticity across clearing vs base price
 * - Price Impact (bps) & Regime classification
 */

function classifyElasticity(absElasticity: number): ElasticityResult['regime'] {
  if (absElasticity < 0.95) return 'INELASTIC';
  if (absElasticity <= 1.05) return 'UNIT_ELASTIC';
  if (absElasticity <= 2.5) return 'ELASTIC';
  return 'HIGHLY_ELASTIC';
}

function approxYieldFromPrice(
  basePrice: number,
  baseYield: number,
  modifiedDuration: number,
  targetPrice: number,
): number {
  const dur = Math.max(0.25, modifiedDuration);
  const relPriceChange = (targetPrice - basePrice) / basePrice;
  return baseYield - relPriceChange / dur;
}

/**
 * Evaluate smooth cumulative demand Q(P) from discrete bids using Gaussian-CDF kernel smoothing
 * (bandwidth h = 0.15 price points) so point derivatives dQ/dP remain finite and well-conditioned,
 * while preserving exact asymptotic total demand.
 */
function smoothOrderBookDemand(
  bids: readonly DemandOrderBid[],
  price: number,
  bandwidth = 0.15,
): { readonly demand: number; readonly dDemandDp: number } {
  let q = 0;
  let dq = 0;
  const invSqrt2Pi = 1 / Math.sqrt(2 * Math.PI);

  for (const bid of bids) {
    // A buyer with limitPrice >= P is willing to buy at price P.
    // Smooth indicator S((limitPrice - P) / h)
    const z = (bid.limitPricePer100 - price) / bandwidth;
    const prob = normalCdf(z);
    const pdf = invSqrt2Pi * Math.exp(-0.5 * z * z);
    q += bid.quantityNotional * prob;
    dq += (-bid.quantityNotional / bandwidth) * pdf;
  }
  return { demand: q, dDemandDp: dq };
}

function normalCdf(x: number): number {
  // Abramowitz & Stegun 7.1.26 rational approximation (max error < 1.5e-7)
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * ax);
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-ax * ax);
  return 0.5 * (1 + sign * y);
}

/**
 * Parametric downward-sloping demand model in price space:
 * Q(P) = Q_ref * (P / P_base)^(-epsParam) * 2 / (1 + exp(k * (P - P_base)))
 * Strictly decreasing in P, strictly positive, infinitely differentiable.
 */
function parametricDemand(
  input: DemandElasticityInput,
  price: number,
): { readonly demand: number; readonly dDemandDp: number } {
  const pBase = input.basePricePer100;
  const qRef = input.referenceDemandNotional ?? input.targetIssuanceNotional * 1.4;
  const eps = Math.max(0.1, input.elasticityParam ?? 1.85);
  const k = input.spreadSensitivityPerBps ?? 0.08;

  const pSafe = Math.max(1e-3, price);
  const ratio = pSafe / pBase;
  const powerTerm = Math.pow(ratio, -eps);
  const dPowerDp = (-eps / pSafe) * powerTerm;

  const expArg = clamp(k * (pSafe - pBase), -40, 40);
  const eTerm = Math.exp(expArg);
  const logistic = 2 / (1 + eTerm);
  const dLogisticDp = (-2 * k * eTerm) / ((1 + eTerm) * (1 + eTerm));

  const demand = qRef * powerTerm * logistic;
  const dDemandDp = qRef * (dPowerDp * logistic + powerTerm * dLogisticDp);
  return { demand, dDemandDp };
}

export function analyzePriceElasticity(input: DemandElasticityInput): ElasticityResult {
  if (input.targetIssuanceNotional <= 0) {
    throw new RangeError('targetIssuanceNotional must be positive');
  }
  if (input.basePricePer100 <= 0) {
    throw new RangeError('basePricePer100 must be positive');
  }

  const useBook = input.bids !== undefined && input.bids.length > 0;
  const evalDemand = (price: number) =>
    useBook ? smoothOrderBookDemand(input.bids!, price) : parametricDemand(input, price);

  const minP = Math.max(1, input.basePricePer100 * 0.7);
  const maxP = input.basePricePer100 * 1.3;

  const baseEval = evalDemand(input.basePricePer100);
  const bidToCoverAtBase = baseEval.demand / input.targetIssuanceNotional;

  // Solve clearing price P* where Q(P*) = targetIssuanceNotional
  let clearingPrice: number;
  const minEval = evalDemand(minP).demand;
  const maxEval = evalDemand(maxP).demand;

  if (minEval <= input.targetIssuanceNotional) {
    clearingPrice = minP;
  } else if (maxEval >= input.targetIssuanceNotional) {
    clearingPrice = maxP;
  } else {
    clearingPrice = solveRootHybrid(
      (p) => evalDemand(p).demand - input.targetIssuanceNotional,
      (p) => evalDemand(p).dDemandDp,
      {
        initialGuess: input.basePricePer100,
        lowerBound: minP,
        upperBound: maxP,
        tolerance: 1e-8,
        maxIterations: 80,
      },
    );
  }

  const clearEval = evalDemand(clearingPrice);
  const clearingYield = approxYieldFromPrice(
    input.basePricePer100,
    input.baseYield,
    input.modifiedDuration,
    clearingPrice,
  );

  const pointPriceElasticity =
    clearEval.demand > 1e-9 ? (clearEval.dDemandDp * clearingPrice) / clearEval.demand : 0;

  // dy/dP ~= -1 / (P * D_mod) => dQ/dy = (dQ/dP) * (dP/dy) = -(dQ/dP) * P * D_mod
  const dur = Math.max(0.25, input.modifiedDuration);
  const dQdY = -clearEval.dDemandDp * clearingPrice * dur;
  const pointYieldElasticity =
    clearEval.demand > 1e-9 ? (dQdY * clearingYield) / clearEval.demand : 0;

  // Arc elasticity between basePrice and clearingPrice (or +-1% if clearing == base)
  const pA = input.basePricePer100;
  const pB =
    Math.abs(clearingPrice - pA) > 1e-4 ? clearingPrice : pA * 1.01;
  const qA = evalDemand(pA).demand;
  const qB = evalDemand(pB).demand;
  const arcPriceElasticity =
    qA + qB > 1e-9 && Math.abs(pB - pA) > 1e-9
      ? ((qB - qA) / ((qA + qB) / 2)) / ((pB - pA) / ((pA + pB) / 2))
      : pointPriceElasticity;

  const priceImpactBps = ((clearingPrice - input.basePricePer100) / input.basePricePer100) * 10_000;

  // Sample 11-point demand curve around basePrice (-3% to +3%)
  const curve: DemandCurvePoint[] = [];
  for (let i = -5; i <= 5; i++) {
    const p = input.basePricePer100 * (1 + i * 0.006);
    const ev = evalDemand(p);
    const y = approxYieldFromPrice(
      input.basePricePer100,
      input.baseYield,
      input.modifiedDuration,
      p,
    );
    const pe = ev.demand > 1e-9 ? (ev.dDemandDp * p) / ev.demand : 0;
    const ye = ev.demand > 1e-9 ? (-ev.dDemandDp * p * dur * y) / ev.demand : 0;
    curve.push({
      pricePer100: p,
      yieldRate: y,
      demandNotional: ev.demand,
      pointPriceElasticity: pe,
      pointYieldElasticity: ye,
      bidToCover: ev.demand / input.targetIssuanceNotional,
    });
  }

  return {
    bondId: input.bondId,
    clearingPricePer100: clearingPrice,
    clearingYield,
    clearingDemandNotional: clearEval.demand,
    targetIssuanceNotional: input.targetIssuanceNotional,
    bidToCoverAtBase,
    bidToCoverAtClearing: clearEval.demand / input.targetIssuanceNotional,
    priceImpactBps,
    pointPriceElasticityAtClearing: pointPriceElasticity,
    pointYieldElasticityAtClearing: pointYieldElasticity,
    arcPriceElasticity,
    regime: classifyElasticity(Math.abs(pointPriceElasticity)),
    curve,
  };
}
