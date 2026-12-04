import { mkdirSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { resolve } from 'node:path';
import { bootstrapYieldCurve, discountFactorAt } from './curve.ts';
import { analyzePriceElasticity } from './elasticity.ts';
import { neumaierSum } from './math.ts';
import { priceBatchFlat, priceBond } from './pricing.ts';
import {
  SAMPLE_BONDS,
  SAMPLE_MARKET_DATA,
  SAMPLE_ORDER_BOOK_ELASTICITY,
  makePrng,
} from './sample_data.ts';
import type { ElasticityResult, PricingResult } from './types.ts';

function percentile(sorted: Float64Array, p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)));
  return sorted[idx]!;
}

function formatPct(val: number): string {
  return `${(val * 100).toFixed(4)}%`;
}

function formatNum(val: number, decimals = 4): string {
  return val.toFixed(decimals);
}

export interface EvaluationSummary {
  readonly generatedAt: string;
  readonly valuationDate: string;
  readonly parBootstrapMaxResidual: number;
  readonly portfolioResults: readonly PricingResult[];
  readonly elasticityOrderBook: ElasticityResult;
  readonly elasticityParametric: ElasticityResult;
  readonly benchmarks: {
    readonly singleBondIterations: number;
    readonly singleBondMeanUs: number;
    readonly singleBondP50Us: number;
    readonly singleBondP95Us: number;
    readonly singleBondP99Us: number;
    readonly singleBondThroughputPerSec: number;
    readonly flatBatch10kMs: number;
    readonly flatBatch10kThroughputPerSec: number;
    readonly flatBatch100kMs: number;
    readonly flatBatch100kThroughputPerSec: number;
  };
  readonly invariantsVerified: readonly string[];
}

export function runEndToEndEvaluation(quiet = false): EvaluationSummary {
  const curve = bootstrapYieldCurve(SAMPLE_MARKET_DATA);

  // 1. Verify exact par-bond bootstrapping residual across all PAR_BOND pillars
  let maxBootstrapErr = 0;
  for (const inst of SAMPLE_MARKET_DATA.instruments) {
    if (inst.kind !== 'PAR_BOND') continue;
    const freq = inst.frequency ?? 2;
    const cpn = inst.rate / freq;
    let pv = 0;
    for (let t = 1 / freq; t <= inst.tenorYears + 1e-9; t += 1 / freq) {
      const cf = Math.abs(t - inst.tenorYears) < 1e-6 ? 1 + cpn : cpn;
      pv += cf * discountFactorAt(curve, t);
    }
    maxBootstrapErr = Math.max(maxBootstrapErr, Math.abs(pv - 1.0));
  }

  if (maxBootstrapErr > 1e-10) {
    throw new Error(`Par curve bootstrap residual exceeded tolerance: ${maxBootstrapErr}`);
  }

  // 2. Price heterogeneous portfolio
  const results: PricingResult[] = SAMPLE_BONDS.map((b) =>
    priceBond(b, curve, SAMPLE_MARKET_DATA.valuationDate, SAMPLE_MARKET_DATA.shortRateVolBps),
  );

  // Verify portfolio-level invariants inline
  const invariantsVerified: string[] = [];
  for (const res of results) {
    const parityErr = Math.abs(
      res.cleanPricePer100 + res.accruedInterestPer100 - res.dirtyPricePer100,
    );
    if (parityErr > 1e-9) {
      throw new Error(`Clean+Accrued != Dirty parity failed on ${res.bondId}: ${parityErr}`);
    }
    if (res.risk.modifiedDuration < 0 || res.risk.dv01Per100 < 0) {
      throw new Error(`Negative duration/DV01 invariant failed on ${res.bondId}`);
    }
    const principalSum = neumaierSum(res.cashFlows.map((c) => c.principalAmount));
    const originalFace = SAMPLE_BONDS.find((b) => b.id === res.bondId)!.faceValue;
    if (Math.abs(principalSum - originalFace) > 1e-6) {
      throw new Error(
        `Principal conservation failed on ${res.bondId}: sum=${principalSum} vs face=${originalFace}`,
      );
    }
  }
  invariantsVerified.push(
    'Par-bond curve bootstrap exactness (< 1e-10 residual)',
    'Clean + Accrued == Dirty exact parity (< 1e-9)',
    'Total cash-flow principal conservation across amortizing/stub bonds (< 1e-6)',
    'Non-negative Modified Duration & DV01 across all instruments',
  );

  // 3. Price Elasticity of Demand analysis (Order Book + Parametric Primary Issuance)
  const targetBondRes = results.find((r) => r.bondId === SAMPLE_ORDER_BOOK_ELASTICITY.bondId)!;
  const elasticityOrderBook = analyzePriceElasticity({
    ...SAMPLE_ORDER_BOOK_ELASTICITY,
    basePricePer100: targetBondRes.cleanPricePer100,
    baseYield: targetBondRes.risk.ytm,
    modifiedDuration: targetBondRes.risk.modifiedDuration,
  });

  const gsecRes = results[0]!;
  const elasticityParametric = analyzePriceElasticity({
    bondId: gsecRes.bondId,
    basePricePer100: gsecRes.cleanPricePer100,
    baseYield: gsecRes.risk.ytm,
    modifiedDuration: gsecRes.risk.modifiedDuration,
    targetIssuanceNotional: 1_000_000_000,
    referenceDemandNotional: 1_550_000_000,
    elasticityParam: 2.15,
    spreadSensitivityPerBps: 0.06,
  });

  if (elasticityOrderBook.pointPriceElasticityAtClearing >= 0) {
    throw new Error('Order-book price elasticity must be negative (downward-sloping demand)');
  }
  invariantsVerified.push('Downward-sloping demand curve (point price elasticity < 0)');

  // 4. Deterministic High-Throughput Benchmarks
  const singleIters = 1_000;
  const latenciesUs = new Float64Array(singleIters);
  const benchBond = SAMPLE_BONDS[0]!;
  // Warmup JIT
  for (let w = 0; w < 100; w++) {
    priceBond(benchBond, curve, SAMPLE_MARKET_DATA.valuationDate);
  }
  const singleStart = performance.now();
  for (let i = 0; i < singleIters; i++) {
    const t0 = performance.now();
    priceBond(benchBond, curve, SAMPLE_MARKET_DATA.valuationDate);
    latenciesUs[i] = (performance.now() - t0) * 1000;
  }
  const singleTotalMs = performance.now() - singleStart;
  latenciesUs.sort();

  const runFlatBatch = (count: number): number => {
    const rng = makePrng(20261204 + count);
    const coupons = new Float64Array(count);
    const yields = new Float64Array(count);
    const maturities = new Float64Array(count);
    const freqs = new Uint8Array(count);
    const outPrices = new Float64Array(count);
    const outDurs = new Float64Array(count);

    for (let i = 0; i < count; i++) {
      coupons[i] = 0.04 + rng() * 0.07;
      yields[i] = 0.03 + rng() * 0.08;
      maturities[i] = 1 + Math.floor(rng() * 30);
      freqs[i] = rng() > 0.3 ? 2 : 4;
    }

    const t0 = performance.now();
    priceBatchFlat(coupons, yields, maturities, freqs, outPrices, outDurs);
    return performance.now() - t0;
  };

  // Warmup flat batch
  runFlatBatch(1_000);
  const batch10kMs = runFlatBatch(10_000);
  const batch100kMs = runFlatBatch(100_000);

  const summary: EvaluationSummary = {
    generatedAt: new Date().toISOString(),
    valuationDate: SAMPLE_MARKET_DATA.valuationDate,
    parBootstrapMaxResidual: maxBootstrapErr,
    portfolioResults: results,
    elasticityOrderBook,
    elasticityParametric,
    benchmarks: {
      singleBondIterations: singleIters,
      singleBondMeanUs: (singleTotalMs * 1000) / singleIters,
      singleBondP50Us: percentile(latenciesUs, 0.5),
      singleBondP95Us: percentile(latenciesUs, 0.95),
      singleBondP99Us: percentile(latenciesUs, 0.99),
      singleBondThroughputPerSec: (singleIters / singleTotalMs) * 1000,
      flatBatch10kMs: batch10kMs,
      flatBatch10kThroughputPerSec: (10_000 / batch10kMs) * 1000,
      flatBatch100kMs: batch100kMs,
      flatBatch100kThroughputPerSec: (100_000 / batch100kMs) * 1000,
    },
    invariantsVerified,
  };

  if (!quiet) {
    printEvaluationReport(summary);
  }
  return summary;
}

function printEvaluationReport(summary: EvaluationSummary): void {
  const line = '='.repeat(96);
  console.log(line);
  console.log(' YUBI HIGH-PRECISION BOND PRICING ENGINE — END-TO-END EVALUATION');
  console.log(line);
  console.log(` Valuation Date       : ${summary.valuationDate}`);
  console.log(` Curve Bootstrap Err  : ${summary.parBootstrapMaxResidual.toExponential(3)} (max par residual)`);
  console.log('');
  console.log(' [1] HETEROGENEOUS PORTFOLIO VALUATION & RISK');
  console.log(
    ' ' +
      [
        'Bond ID'.padEnd(20),
        'Clean'.padStart(9),
        'Accrued'.padStart(9),
        'Dirty'.padStart(9),
        'YTM'.padStart(9),
        'Z-Sprd'.padStart(9),
        'OAS/YTW'.padStart(16),
        'ModDur'.padStart(8),
        'DV01/100'.padStart(10),
      ].join(' '),
  );
  console.log(' ' + '-'.repeat(94));

  for (const r of summary.portfolioResults) {
    const oasYtw =
      r.risk.oasBps !== null && r.risk.yieldToWorst !== null
        ? `${r.risk.oasBps.toFixed(0)}bp/${(r.risk.yieldToWorst * 100).toFixed(2)}%`
        : '—';
    console.log(
      ' ' +
        [
          r.bondId.padEnd(20),
          formatNum(r.cleanPricePer100, 4).padStart(9),
          formatNum(r.accruedInterestPer100, 4).padStart(9),
          formatNum(r.dirtyPricePer100, 4).padStart(9),
          formatPct(r.risk.ytm).padStart(9),
          `${r.risk.zSpreadBps.toFixed(1)}bp`.padStart(9),
          oasYtw.padStart(16),
          formatNum(r.risk.modifiedDuration, 3).padStart(8),
          formatNum(r.risk.dv01Per100, 4).padStart(10),
        ].join(' '),
    );
  }

  console.log('');
  console.log(' [2] PRICE ELASTICITY OF DEMAND & MARKET CLEARING');
  for (const el of [summary.elasticityOrderBook, summary.elasticityParametric]) {
    console.log(
      `  • ${el.bondId.padEnd(15)} | Clearing Price: ${el.clearingPricePer100.toFixed(4)} | Clearing Yield: ${formatPct(el.clearingYield)} | Bid/Cover: ${el.bidToCoverAtBase.toFixed(2)}x | eps_P: ${el.pointPriceElasticityAtClearing.toFixed(3)} (${el.regime}) | Impact: ${el.priceImpactBps.toFixed(1)} bps`,
    );
  }

  console.log('');
  console.log(' [3] DETERMINISTIC PERFORMANCE BENCHMARKS');
  const b = summary.benchmarks;
  console.log(
    `  • Full Term-Sheet Pricing (${b.singleBondIterations} iters): mean=${b.singleBondMeanUs.toFixed(1)} us | p50=${b.singleBondP50Us.toFixed(1)} us | p95=${b.singleBondP95Us.toFixed(1)} us | p99=${b.singleBondP99Us.toFixed(1)} us | ${Math.round(b.singleBondThroughputPerSec).toLocaleString('en-US')} bonds/sec`,
  );
  console.log(
    `  • Flat Typed-Array Kernel (10,000 bonds) : ${b.flatBatch10kMs.toFixed(2)} ms (${Math.round(b.flatBatch10kThroughputPerSec).toLocaleString('en-US')} bonds/sec)`,
  );
  console.log(
    `  • Flat Typed-Array Kernel (100,000 bonds): ${b.flatBatch100kMs.toFixed(2)} ms (${Math.round(b.flatBatch100kThroughputPerSec).toLocaleString('en-US')} bonds/sec)`,
  );

  console.log('');
  console.log(' [4] RUNTIME INVARIANTS VERIFIED');
  for (const inv of summary.invariantsVerified) {
    console.log(`  [PASS] ${inv}`);
  }
  console.log(line);
}

const isDirectRun =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

if (isDirectRun) {
  const summary = runEndToEndEvaluation(false);
  const outDir = resolve(process.cwd(), 'out');
  mkdirSync(outDir, { recursive: true });
  const outPath = resolve(outDir, 'evaluation-report.json');
  writeFileSync(outPath, JSON.stringify(summary, null, 2), 'utf8');
  console.log(`Report written to ${outPath}`);
}
