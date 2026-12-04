# Yubi High-Precision Bond Pricing Engine

Deterministic, high-throughput fixed-income bond pricing, risk analytics, yield-curve bootstrapping, and price-elasticity-of-demand engine built for **Problem 1: High-Precision Bond Pricing Engine** of the Yubi Engineering Campus Challenge.

---

## One-Command Execution Routine

Run the complete end-to-end pipeline (curve bootstrapping, heterogeneous portfolio valuation, OAS/YTW lattice pricing, price-elasticity clearing, runtime invariant checks, and throughput benchmarks) in **under 5 seconds**:

```bash
make docker-run
```

Or without Docker (requires **Node.js >= 24.0.0**):

```bash
make run
# equivalent direct command:
node src/cli.ts
```

Run the automated unit, edge-case, and property-based invariant test suite:

```bash
make test
# equivalent direct command:
node --test tests/*.test.ts
```

Launch the interactive fixed-income workstation UI (`http://localhost:3000`):

```bash
make ui
# equivalent direct command:
node src/server.ts
```

---

## Repository Architecture

```text
yubi-challenge-bond-pricing/
├── README.md                  # Execution flow, architecture, and one-command run instructions
├── SUBMISSION.md              # Technical engineering write-up (<= 800 words, 8 required sections)
├── Dockerfile                 # Reproducible Node 24 Alpine container (runs tests on build, CLI on run)
├── Makefile                   # One-command shortcuts (`make run`, `make test`, `make docker-run`, `make ui`)
├── package.json               # Pinned Node >= 24 manifest (zero external runtime dependencies)
├── package-lock.json          # Deterministic lockfile
├── tsconfig.json              # Strict erasable TypeScript configuration
├── src/
│   ├── types.ts               # Term-sheet, market-data, risk, and elasticity domain models
│   ├── math.ts                # 1e-8 BigInt fixed-point math, Neumaier sum, Newton+Brent root solver
│   ├── calendar.ts            # Timezone-free O(1) civil epoch-day calendar & ISDA roll conventions
│   ├── daycount.ts            # ACT/360, ACT/365F, ACT/ACT ISDA, ACT/ACT ICMA, 30/360 US, 30E/360, 30E/360 ISDA
│   ├── schedule.ts            # Fixed, Zero, Step-Up, Amortizing, Collared FRN, and Front/Back Stub schedules
│   ├── curve.ts               # Zero/Par curve bootstrapping + Log-Linear DF & PCHIP + Gauss-Seidel calibration
│   ├── pricing.ts             # Clean/Dirty/Accrued, YTM, Z-Spread, Ho-Lee OAS Lattice, KRD & Flat Typed-Array Kernel
│   ├── elasticity.ts          # Order-book Gaussian-smoothed & parametric Price Elasticity of Demand clearing
│   ├── sample_data.ts         # Representative sovereign/corporate term sheets, market curve, and PRNG
│   ├── cli.ts                 # End-to-end evaluator, invariant verifier, and latency/throughput benchmark runner
│   ├── server.ts              # Zero-dependency HTTP router & interactive HTML5/Canvas workstation UI
│   └── index.ts               # Public module exports
└── tests/
    ├── daycount_calendar.test.ts   # Calendar roundtrips, holidays, day-count exactness & additivity
    ├── pricing_invariants.test.ts  # Par exactness, FD duration/convexity, OAS/YTW, stubs, 500-bond fuzzing
    └── elasticity_and_api.test.ts  # Demand elasticity invariants, adversarial input guards, HTTP router tests
```

---

## Architectural Execution Flow

```text
MarketDataSnapshot (Zero + Par Instruments)
        │
        ▼
[curve.ts] Sequential Bootstrap + Global Gauss-Seidel Refinement (< 1e-12 residual)
        │
        ├─────────────────────────────────────────────┐
        ▼                                             ▼
[schedule.ts + daycount.ts + calendar.ts]     [pricing.ts]
  • Fixed-point BigInt (1e-8) notional track    • Street YTM & Z-Spread (Newton + Brent)
  • Short/Long Front/Back Stubs & Holidays      • Ho-Lee Binomial Lattice OAS & YTW
  • Step-Up, Amortizing, Collared FRNs          • ModDur, Convexity, DV01, 5-Tenor KRDs
                                                • Flat Float64Array Batch Kernel
        │
        ▼
[elasticity.ts]
  • Order-Book Kernel Smoothing & Parametric Demand Q(P)
  • Dutch-Auction Clearing Price P*, Yield y*, Point & Arc Elasticity ε_P, Bid-to-Cover
```
