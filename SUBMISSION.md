# SUBMISSION.md

**Submission Header:** Problem 1 – High-Precision Bond Pricing Engine  
**Candidate Name:** NAGA MOUNIKA MUTTINENI  
**Institution & Roll Identifier:** VIT-AP & 23BCE9748  
**GitHub Repository Link:** https://github.com/Mounika-mnm/yubi-challenge-bond-pricing  
**Target Commit Hash:** HEAD (submitted at freeze)

---

## 1. Problem Definition
Institutional fixed-income platforms require deterministic, sub-millisecond bond valuation across heterogeneous term sheets (sovereign, corporate step-up, amortizing, collared floating-rate, zero-coupon, and callable bonds) while enforcing exact calendar, day-count, and accounting invariants. Beyond standalone pricing, primary issuance and secondary desks require modeling **price elasticity of demand** to solve uniform clearing prices and yield impact under finite investor demand.

## 2. Solution Approach with Usecase
Desk users and evaluators execute a five-stage pipeline:
1. **Curve Calibration:** Bootstrap an arbitrage-free discount curve from zero/par quotes.
2. **Schedule Construction:** Generate exact coupon/principal cash flows across holidays, stubs, step-ups, amortizations, and floating projections.
3. **Valuation & Risk:** Compute Clean/Dirty/Accrued prices, YTM, Z-Spread, Lattice OAS, YTW, Duration, Convexity, DV01, and Key Rate Durations.
4. **Demand Clearing & Elasticity:** Solve Dutch-auction clearing price, yield impact, and elasticity from bids or parametric demand.
5. **Batch Stressing:** Run vectorized `Float64Array` shocks across 100k+ bonds.

**Decision Trade-Off & Rationale:** Built in strict erasable TypeScript on Node.js 24 with **zero external runtime dependencies** rather than third-party quant bindings. This guarantees instant container builds, zero dependency-resolution failures, and fully inspectable numerical primitives.

## 3. User Interface Design
`src/server.ts` serves a zero-dependency 3-tab HTML5/Canvas Workstation (`make ui`, port `3000`) with Light/Dark mode switching. Users inspect portfolio rows, cash flows, and KRD bars (`Desk Overview`), view bootstrapped Zero/Forward curves and throughput metrics (`Yield Curve & Benchmarks` via `/api/curve`), run live term-sheet pricing (`Custom Bond Pricer` via `/api/price`), and adjust issuance/elasticity sliders (`/api/evaluate`, `/api/elasticity`).

## 4. System Architecture & Technical Approach
- **Calendar (`calendar.ts`):** Timezone-free O(1) integer epoch-day arithmetic (Howard Hinnant civil formulas) eliminates local DST drift across `IN_MUMBAI`, `US_NY`, and `WEEKEND_ONLY` calendars.
- **Precision (`math.ts`, `schedule.ts`):** Notionals use `BigInt` fixed-point arithmetic (`10^8` scale) to conserve 100% of principal across amortizations. Present values use Neumaier compensated summation (`O(N)`) and a safeguarded Newton-Raphson + Brent-Dekker root solver (`1e-12` tolerance).
- **Curves & Options (`curve.ts`, `pricing.ts`):** Supports Log-Linear Discount Factors and Fritsch-Carlson Monotone Cubic Hermite (`PCHIP`) zero interpolation, calibrated via sequential bootstrapping plus global Gauss-Seidel refinement. Embedded options use an Arrow-Debreu calibrated Ho-Lee binomial lattice (`12 steps/yr`).
- **Elasticity (`elasticity.ts`):** Discrete order books are smoothed via a Gaussian-CDF kernel ($h=0.15$) so $\varepsilon_P = \frac{\partial Q}{\partial P}\frac{P}{Q}$ stays smooth alongside parametric power-logistic demand models.

## 5. Invariants, Concurrency & Edge Conditions
**Enforced Invariants:**
- Par-bond re-pricing residual `< 1e-10` across all pillars.
- Exact `Clean + Accrued == Dirty` parity (`< 1e-9`) and 100% principal conservation (`< 1e-6`).
- Strict price-yield monotonicity ($\partial P / \partial y < 0$), callable dominance ($P_{\text{call}} \le P_{\text{bullet}}$), and downward-sloping demand ($\varepsilon_P < 0$).

**Targeted Edge Cases:** Leap-year `Feb 29` and century boundaries (`1900`, `2100`), negative yields (`-2.5%`), extreme yields (`+45%`), `SHORT/LONG FRONT/BACK` stubs, expired bonds at maturity, and malformed term sheets. All engines are stateless and safe for parallel `worker_threads` sharding.

## 6. Empirical Benchmarks & Performance Metrics
*Environment:* Windows 11 x64, Node.js `v24.21.0` (V8 `13.6.233.17`), single-threaded on the 7-bond INR portfolio (`2026-12-04`, 10-node curve, 500-bond fuzzing + 100k synthetic batch):
- **Par Curve Bootstrap Max Residual:** `1.348e-13`
- **Full Term-Sheet Pricing (incl. YTM, Z-Spread, ModDur, DV01, 5 KRDs; 1,000 iters):** `mean = 428.2 µs`, `p50 = 352.0 µs`, `p95 = 755.2 µs`, `p99 = 1067.6 µs` (`2,336 bonds/sec`)
- **Flat Typed-Array Kernel (`priceBatchFlat`):** `2.89 ms` for `10,000` bonds (`3,465,844 bonds/sec`); `26.69 ms` for `100,000` bonds (`3,746,343 bonds/sec`)
- **Automated Test Suite:** `16/16` suites passing in `1.06 s`.

## 7. Trade-Off Analysis & Scalability Limits
- **Trade-Off:** `priceBond()` trades allocation overhead for full convention auditing and 10 KRD curve shifts (`~2.3k bonds/s`), whereas `priceBatchFlat()` uses flat `Float64Array` buffers (`~3.75M bonds/s`).
- **10× Scale Bottlenecks:** At 10× portfolio scale, single-threaded schedule generation and GC pressure become primary bottlenecks; `O(N^2)` lattice calibration dominates callable books.
- **Remediation:** Pre-compile schedules into cached `Float64Array` buffers keyed by `(bondId, curveEpoch)`, shard portfolios across `worker_threads`, and offload lattice kernels to Rust/WASM SIMD.

## 8. AI Assistance Audit Log (Mandatory)
- **AI Tools Used:** Gemini (Google Antigravity) utilized as an AI coding assistant for TypeScript module scaffolding, UI markup, and test-case expansion under human architectural direction and invariant review.
- **Flawed Logic Diagnosed & Fixed:** Initial sequential bootstrapping under `MONOTONE_CUBIC_ZERO` (`PCHIP`) failed our runtime par-repricing check with a `6.91e-5` residual. **Diagnosis:** PCHIP is non-local—adding pillar $T_{k+1}$ modifies the Hermite slope at $T_k$, altering discount factors on $[T_{k-1}, T_k]$ used by longer par coupons. **Fix:** Added a global Gauss-Seidel refinement sweep (`src/curve.ts`) over all `PAR_BOND` nodes using the full curve stencil, reducing max residual to `1.35e-13`.
