import { createServer, type IncomingMessage } from 'node:http';
import { resolve } from 'node:path';
import { runEndToEndEvaluation } from './cli.ts';
import { bootstrapYieldCurve, forwardRate, zeroRateAt } from './curve.ts';
import { analyzePriceElasticity } from './elasticity.ts';
import { priceBond } from './pricing.ts';
import { SAMPLE_BONDS, SAMPLE_MARKET_DATA } from './sample_data.ts';
import {
  type BondTermSheet,
  BusinessDayConvention,
  CouponType,
  DayCountConvention,
  type DemandElasticityInput,
  StubConvention,
} from './types.ts';

const PORT = Number(process.env.PORT ?? 3000);

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolvePromise(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Yubi High-Precision Bond Pricing — Quant Workstation</title>
<style>
  :root {
    --bg-base: #f4f7fb;
    --bg-elevated: #ffffff;
    --bg-card: #ffffff;
    --bg-card-hover: #f8fafc;
    --bg-input: #f8fafc;
    --bg-thead: #f1f5f9;
    --bg-glow-a: rgba(14, 165, 233, 0.09);
    --bg-glow-b: rgba(99, 102, 241, 0.08);
    --border: #e2e8f0;
    --border-strong: rgba(2, 132, 199, 0.42);
    --text-primary: #0f172a;
    --text-secondary: #475569;
    --text-muted: #64748b;
    --cyan: #0284c7;
    --indigo: #4f46e5;
    --emerald: #059669;
    --amber: #d97706;
    --rose: #e11d48;
    --row-hover: rgba(2, 132, 199, 0.05);
    --row-selected: linear-gradient(90deg, rgba(2, 132, 199, 0.10), rgba(79, 70, 229, 0.06));
    --inv-bg: rgba(5, 150, 105, 0.07);
    --inv-border: rgba(5, 150, 105, 0.22);
    --inv-text: #065f46;
    --shadow-lg: 0 10px 28px -10px rgba(15, 23, 42, 0.09);
    --radius-lg: 14px;
    --radius-md: 10px;
  }

  html[data-theme='dark'] {
    --bg-base: #060913;
    --bg-elevated: #0c1222;
    --bg-card: #10182b;
    --bg-card-hover: #152039;
    --bg-input: #090e1c;
    --bg-thead: rgba(15, 23, 42, 0.85);
    --bg-glow-a: rgba(34, 211, 238, 0.11);
    --bg-glow-b: rgba(99, 102, 241, 0.12);
    --border: rgba(148, 163, 184, 0.14);
    --border-strong: rgba(56, 189, 248, 0.35);
    --text-primary: #f1f5f9;
    --text-secondary: #94a3b8;
    --text-muted: #64748b;
    --cyan: #22d3ee;
    --indigo: #818cf8;
    --emerald: #34d399;
    --amber: #fbbf24;
    --rose: #fb7185;
    --row-hover: rgba(34, 211, 238, 0.06);
    --row-selected: linear-gradient(90deg, rgba(34, 211, 238, 0.16), rgba(99, 102, 241, 0.10));
    --inv-bg: rgba(16, 185, 129, 0.08);
    --inv-border: rgba(52, 211, 153, 0.22);
    --inv-text: #d1fae5;
    --shadow-lg: 0 18px 42px -12px rgba(2, 6, 23, 0.72);
  }

  * {
    box-sizing: border-box;
    margin: 0;
    padding: 0;
  }

  body {
    font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    background:
      radial-gradient(1100px 520px at 10% -8%, var(--bg-glow-a), transparent 60%),
      radial-gradient(900px 460px at 92% 0%, var(--bg-glow-b), transparent 55%),
      var(--bg-base);
    color: var(--text-primary);
    min-height: 100vh;
    line-height: 1.45;
    -webkit-font-smoothing: antialiased;
    transition: background 0.2s ease, color 0.2s ease;
  }

  .num {
    font-family: 'JetBrains Mono', 'Fira Code', ui-monospace, SFMono-Regular, Menlo, monospace;
    font-variant-numeric: tabular-nums;
  }

  .shell {
    max-width: 1440px;
    margin: 0 auto;
    padding: 20px 24px 36px;
  }

  /* Top Command Header */
  .topbar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 16px;
    flex-wrap: wrap;
    padding: 14px 20px;
    background: var(--bg-card);
    backdrop-filter: blur(12px);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-lg);
    margin-bottom: 18px;
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .brand-mark {
    width: 38px;
    height: 38px;
    border-radius: 10px;
    background: linear-gradient(135deg, rgba(2, 132, 199, 0.14), rgba(79, 70, 229, 0.16));
    border: 1px solid var(--border-strong);
    display: grid;
    place-items: center;
    flex-shrink: 0;
  }

  .brand-title {
    font-size: 1.05rem;
    font-weight: 700;
    letter-spacing: -0.02em;
    color: var(--text-primary);
  }

  .brand-sub {
    font-size: 0.76rem;
    color: var(--text-secondary);
    margin-top: 1px;
  }

  .header-right {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }

  .pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 11px;
    border-radius: 999px;
    font-size: 0.74rem;
    font-weight: 600;
    background: var(--bg-input);
    border: 1px solid var(--border);
    color: var(--text-secondary);
  }

  .pill.live {
    border-color: var(--inv-border);
    color: var(--emerald);
    background: var(--inv-bg);
  }

  .theme-toggle {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 12px;
    border-radius: 999px;
    font-size: 0.75rem;
    font-weight: 600;
    background: var(--bg-input);
    border: 1px solid var(--border);
    color: var(--text-primary);
    cursor: pointer;
    transition: border-color 0.15s ease, background 0.15s ease;
  }

  .theme-toggle:hover {
    border-color: var(--border-strong);
  }

  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--emerald);
    box-shadow: 0 0 8px var(--emerald);
  }

  .tabs {
    display: inline-flex;
    background: var(--bg-input);
    padding: 4px;
    border-radius: 10px;
    border: 1px solid var(--border);
    gap: 4px;
  }

  .tab-btn {
    border: 1px solid transparent;
    background: transparent;
    color: var(--text-secondary);
    font-size: 0.78rem;
    font-weight: 600;
    padding: 6px 12px;
    border-radius: 7px;
    cursor: pointer;
    transition: all 0.16s ease;
  }

  .tab-btn:hover {
    color: var(--text-primary);
  }

  .tab-btn.active {
    background: var(--bg-card);
    color: var(--cyan);
    border-color: var(--border-strong);
    box-shadow: 0 2px 8px -2px rgba(15, 23, 42, 0.12);
  }

  /* KPI Strip */
  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 14px;
    margin-bottom: 18px;
  }

  .kpi-card {
    position: relative;
    overflow: hidden;
    background: var(--bg-card);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    padding: 14px 16px;
    box-shadow: var(--shadow-lg);
    transition: transform 0.16s ease, border-color 0.16s ease;
  }

  .kpi-card:hover {
    transform: translateY(-2px);
    border-color: var(--border-strong);
  }

  .kpi-card::before {
    content: '';
    position: absolute;
    inset: 0 0 auto 0;
    height: 3px;
    background: linear-gradient(90deg, var(--cyan), var(--indigo));
    opacity: 0.9;
  }

  .kpi-card.emerald::before { background: linear-gradient(90deg, var(--emerald), var(--cyan)); }
  .kpi-card.amber::before { background: linear-gradient(90deg, var(--amber), var(--rose)); }

  .kpi-label {
    font-size: 0.72rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-muted);
  }

  .kpi-value {
    font-size: 1.3rem;
    font-weight: 700;
    margin-top: 6px;
    color: var(--text-primary);
    letter-spacing: -0.02em;
  }

  .kpi-foot {
    font-size: 0.73rem;
    color: var(--text-secondary);
    margin-top: 4px;
  }

  /* Main Layout */
  .view-panel { display: none; }
  .view-panel.active { display: block; }

  .main-grid {
    display: grid;
    grid-template-columns: 1.35fr 1fr;
    gap: 18px;
    align-items: start;
  }

  .stack {
    display: flex;
    flex-direction: column;
    gap: 18px;
  }

  .card {
    background: var(--bg-card);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    padding: 18px;
    box-shadow: var(--shadow-lg);
  }

  .card-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    margin-bottom: 14px;
  }

  .card-title {
    font-size: 0.92rem;
    font-weight: 700;
    color: var(--text-primary);
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .card-sub {
    font-size: 0.75rem;
    color: var(--text-muted);
  }

  /* Data Tables */
  .table-wrap {
    overflow-x: auto;
    border-radius: var(--radius-md);
    border: 1px solid var(--border);
    background: var(--bg-card);
  }

  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 0.8rem;
  }

  th {
    text-align: right;
    padding: 10px 11px;
    font-size: 0.7rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-muted);
    background: var(--bg-thead);
    border-bottom: 1px solid var(--border);
    white-space: nowrap;
  }

  td {
    text-align: right;
    padding: 9px 11px;
    border-bottom: 1px solid var(--border);
    color: var(--text-primary);
    white-space: nowrap;
  }

  th:first-child, td:first-child { text-align: left; }

  #bondTable tbody tr {
    cursor: pointer;
    transition: background 0.14s ease;
  }

  #bondTable tbody tr:hover {
    background: var(--row-hover);
  }

  #bondTable tbody tr.selected {
    background: var(--row-selected);
    box-shadow: inset 3px 0 0 var(--cyan);
  }

  .tag {
    display: inline-block;
    padding: 2px 7px;
    border-radius: 6px;
    font-size: 0.67rem;
    font-weight: 700;
    letter-spacing: 0.03em;
    margin-left: 6px;
    vertical-align: middle;
  }

  .tag-fixed { background: rgba(2, 132, 199, 0.12); color: var(--cyan); }
  .tag-zero { background: rgba(100, 116, 139, 0.14); color: var(--text-secondary); }
  .tag-step { background: rgba(217, 119, 6, 0.14); color: var(--amber); }
  .tag-amort { background: rgba(5, 150, 105, 0.13); color: var(--emerald); }
  .tag-frn { background: rgba(79, 70, 229, 0.13); color: var(--indigo); }
  .tag-call { background: rgba(225, 29, 72, 0.12); color: var(--rose); }

  /* Selected Bond Analytics & KRD Bars */
  .mini-metrics {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 10px;
    margin-bottom: 14px;
  }

  .mini-box {
    background: var(--bg-input);
    border: 1px solid var(--border);
    border-radius: 9px;
    padding: 9px 11px;
  }

  .mini-box .lbl { font-size: 0.69rem; color: var(--text-muted); text-transform: uppercase; }
  .mini-box .val { font-size: 0.96rem; font-weight: 700; margin-top: 3px; color: var(--cyan); }

  .krd-bars {
    display: grid;
    grid-template-columns: repeat(5, 1fr);
    gap: 10px;
    margin: 10px 0 14px;
    padding: 12px;
    background: var(--bg-input);
    border: 1px solid var(--border);
    border-radius: 10px;
  }

  .krd-item { display: flex; flex-direction: column; gap: 5px; }
  .krd-track {
    height: 54px;
    display: flex;
    align-items: flex-end;
    background: rgba(148, 163, 184, 0.14);
    border-radius: 6px;
    padding: 3px;
  }
  .krd-fill {
    width: 100%;
    border-radius: 4px;
    background: linear-gradient(180deg, var(--cyan), var(--indigo));
    transition: height 0.25s ease;
  }
  .krd-meta {
    display: flex;
    justify-content: space-between;
    font-size: 0.71rem;
    color: var(--text-secondary);
  }

  /* Canvas Charts */
  .canvas-box {
    position: relative;
    background: var(--bg-input);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 10px;
  }

  canvas {
    display: block;
    width: 100%;
    height: 240px;
  }

  .controls-bar {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
    margin-bottom: 12px;
    padding: 12px;
    background: var(--bg-input);
    border: 1px solid var(--border);
    border-radius: 10px;
  }

  .slider-group label {
    display: flex;
    justify-content: space-between;
    font-size: 0.75rem;
    color: var(--text-secondary);
    margin-bottom: 6px;
  }

  .slider-group strong { color: var(--cyan); }

  input[type='range'] {
    width: 100%;
    accent-color: var(--cyan);
    cursor: pointer;
  }

  .stat-strip {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 8px;
    margin-top: 12px;
  }

  .stat-chip {
    background: var(--bg-input);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 8px 10px;
    font-size: 0.74rem;
    color: var(--text-secondary);
  }

  .stat-chip b {
    display: block;
    margin-top: 2px;
    font-size: 0.88rem;
    color: var(--text-primary);
  }

  /* Pricer Form */
  .pricer-grid {
    display: grid;
    grid-template-columns: 360px 1fr;
    gap: 18px;
  }

  .form-grid {
    display: grid;
    gap: 11px;
  }

  .field label {
    display: block;
    font-size: 0.73rem;
    color: var(--text-secondary);
    margin-bottom: 4px;
    font-weight: 600;
  }

  .field input, .field select {
    width: 100%;
    background: var(--bg-input);
    color: var(--text-primary);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 8px 10px;
    font-size: 0.84rem;
    outline: none;
  }

  .field input:focus, .field select:focus {
    border-color: var(--cyan);
  }

  .btn-primary {
    margin-top: 4px;
    background: linear-gradient(135deg, #0284c7, #4f46e5);
    color: white;
    border: none;
    border-radius: 9px;
    padding: 10px 14px;
    font-size: 0.84rem;
    font-weight: 700;
    cursor: pointer;
    transition: opacity 0.15s ease, transform 0.1s ease;
  }

  .btn-primary:hover { opacity: 0.92; }
  .btn-primary:active { transform: scale(0.99); }

  .inv-list {
    display: grid;
    gap: 7px;
  }

  .inv-item {
    display: flex;
    align-items: center;
    gap: 9px;
    font-size: 0.78rem;
    padding: 7px 10px;
    border-radius: 8px;
    background: var(--inv-bg);
    border: 1px solid var(--inv-border);
    color: var(--inv-text);
  }

  @media (max-width: 1120px) {
    .kpi-grid { grid-template-columns: repeat(2, 1fr); }
    .main-grid, .pricer-grid { grid-template-columns: 1fr; }
  }
</style>
</head>
<body>
<div class="shell">
  <header class="topbar">
    <div class="brand">
      <div class="brand-mark">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
          <path d="M4 17L10 11L14 14L20 6" stroke="#22d3ee" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/>
          <circle cx="20" cy="6" r="2.2" fill="#34d399"/>
          <path d="M4 20H20" stroke="#818cf8" stroke-width="1.8" stroke-linecap="round" opacity="0.7"/>
        </svg>
      </div>
      <div>
        <div class="brand-title">Yubi High-Precision Bond Pricing Workstation</div>
        <div class="brand-sub" id="metaSub">Initializing deterministic fixed-income engine...</div>
      </div>
    </div>

    <div class="header-right">
      <div class="tabs" role="tablist">
        <button class="tab-btn active" data-tab="desk">Desk Overview</button>
        <button class="tab-btn" data-tab="curve">Yield Curve &amp; Benchmarks</button>
        <button class="tab-btn" data-tab="pricer">Custom Bond Pricer</button>
      </div>
      <button class="theme-toggle" id="themeToggle" type="button" title="Switch Light / Dark Mode">Dark Mode</button>
      <span class="pill live"><span class="dot"></span><span id="invBadge">5/5 Invariants Pass</span></span>
    </div>
  </header>

  <section class="kpi-grid" id="kpiGrid"></section>

  <!-- TAB 1: DESK OVERVIEW -->
  <section class="view-panel active" id="panel-desk">
    <div class="main-grid">
      <div class="stack">
        <div class="card">
          <div class="card-head">
            <div>
              <div class="card-title">Heterogeneous Bond Portfolio Valuation</div>
              <div class="card-sub">Click any instrument to inspect cash-flow schedule, OAS/YTW, and Key Rate Durations</div>
            </div>
            <span class="pill num" id="valDatePill">—</span>
          </div>
          <div class="table-wrap">
            <table id="bondTable">
              <thead>
                <tr>
                  <th>Instrument</th>
                  <th>Clean</th>
                  <th>Accrued</th>
                  <th>Dirty</th>
                  <th>YTM</th>
                  <th>Z-Sprd</th>
                  <th>ModDur</th>
                  <th>DV01/100</th>
                </tr>
              </thead>
              <tbody></tbody>
            </table>
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <div>
              <div class="card-title">Cash-Flow &amp; Risk Inspector — <span id="cfTitle" style="color:var(--cyan)">—</span></div>
              <div class="card-sub" id="cfSubtitle">Fixed-point 1e-8 BigInt principal conservation</div>
            </div>
          </div>
          <div class="mini-metrics" id="selectedMetrics"></div>
          <div style="font-size:0.74rem;font-weight:600;color:var(--text-secondary);margin-bottom:4px">Key Rate Duration Profile (1Y – 30Y)</div>
          <div class="krd-bars" id="krdBars"></div>
          <div class="table-wrap" style="max-height:240px;overflow:auto">
            <table id="cfTable">
              <thead>
                <tr>
                  <th>Pay Date</th>
                  <th>Accrual α</th>
                  <th>Rate</th>
                  <th>Notional</th>
                  <th>Coupon</th>
                  <th>Principal</th>
                  <th>Total CF</th>
                </tr>
              </thead>
              <tbody></tbody>
            </table>
          </div>
        </div>
      </div>

      <div class="stack">
        <div class="card">
          <div class="card-head">
            <div>
              <div class="card-title">Price Elasticity of Demand &amp; Dutch-Auction Clearing</div>
              <div class="card-sub">Smooth institutional demand Q(P) vs target primary issuance</div>
            </div>
            <span class="pill num" id="elRegimeBadge">—</span>
          </div>

          <div class="controls-bar">
            <div class="slider-group">
              <label><span>Target Issuance</span><strong class="num" id="issVal">500M</strong></label>
              <input id="issSlider" type="range" min="150" max="900" step="25" value="500" />
            </div>
            <div class="slider-group">
              <label><span>Elasticity Parameter (|ε|)</span><strong class="num" id="epsVal">1.85</strong></label>
              <input id="epsSlider" type="range" min="0.50" max="4.00" step="0.05" value="1.85" />
            </div>
          </div>

          <div class="canvas-box">
            <canvas id="elCanvas"></canvas>
          </div>

          <div class="stat-strip" id="elStatsStrip"></div>
        </div>

        <div class="card">
          <div class="card-head">
            <div>
              <div class="card-title">Runtime Invariants &amp; Guarantees</div>
              <div class="card-sub">Verified continuously on every evaluation run</div>
            </div>
          </div>
          <div class="inv-list" id="invList"></div>
        </div>
      </div>
    </div>
  </section>

  <!-- TAB 2: YIELD CURVE & BENCHMARKS -->
  <section class="view-panel" id="panel-curve">
    <div class="main-grid">
      <div class="card">
        <div class="card-head">
          <div>
            <div class="card-title">Bootstrapped Benchmark Zero &amp; Forward Curve</div>
            <div class="card-sub">PCHIP Monotone Cubic Hermite + Global Gauss-Seidel Par Calibration</div>
          </div>
          <span class="pill num" id="bootErrPill">—</span>
        </div>
        <div class="canvas-box">
          <canvas id="curveCanvas" style="height:310px"></canvas>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <div class="card-title">Deterministic Performance Benchmarks</div>
            <div class="card-sub">Node.js v24 V8 single-thread execution telemetry</div>
          </div>
        </div>
        <div class="stat-strip" id="benchStats" style="grid-template-columns:1fr 1fr"></div>
        <div class="table-wrap" style="margin-top:14px">
          <table>
            <thead><tr><th>Tenor (Y)</th><th>Zero Rate</th><th>Discount Factor</th><th>Inst. Forward</th></tr></thead>
            <tbody id="curveTableBody"></tbody>
          </table>
        </div>
      </div>
    </div>
  </section>

  <!-- TAB 3: CUSTOM BOND PRICER -->
  <section class="view-panel" id="panel-pricer">
    <div class="pricer-grid">
      <div class="card">
        <div class="card-head">
          <div>
            <div class="card-title">Interactive Term-Sheet Pricer</div>
            <div class="card-sub">Live valuation via POST /api/price</div>
          </div>
        </div>
        <form id="pricerForm" class="form-grid">
          <div class="field"><label>Face Value (INR)</label><input id="pFace" type="number" value="1000000" min="1000" step="1000"/></div>
          <div class="field"><label>Annual Coupon (%)</label><input id="pCoupon" type="number" value="8.25" min="0" max="30" step="0.05"/></div>
          <div class="field"><label>Maturity Date</label><input id="pMaturity" type="date" value="2032-06-15"/></div>
          <div class="field"><label>Frequency</label>
            <select id="pFreq">
              <option value="2" selected>Semi-Annual (2x)</option>
              <option value="1">Annual (1x)</option>
              <option value="4">Quarterly (4x)</option>
              <option value="12">Monthly (12x)</option>
            </select>
          </div>
          <div class="field"><label>Day-Count Convention</label>
            <select id="pDayCount">
              <option value="30/360_US">30/360 US</option>
              <option value="ACT/365F" selected>ACT/365F</option>
              <option value="ACT/ACT_ISDA">ACT/ACT ISDA</option>
              <option value="ACT/ACT_ICMA">ACT/ACT ICMA</option>
              <option value="ACT/360">ACT/360</option>
              <option value="30E/360">30E/360</option>
            </select>
          </div>
          <div class="field"><label>Credit Spread (bps over curve)</label><input id="pSpread" type="number" value="110" min="-200" max="1500" step="5"/></div>
          <button type="submit" class="btn-primary">Calculate Clean / Dirty / Risk</button>
        </form>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <div class="card-title">Live Valuation Output</div>
            <div class="card-sub">Settled on benchmark valuation date</div>
          </div>
        </div>
        <div class="mini-metrics" id="customOutMetrics"></div>
        <div class="table-wrap" style="max-height:360px;overflow:auto">
          <table>
            <thead><tr><th>Pay Date</th><th>α</th><th>Coupon</th><th>Principal</th><th>Total CF</th></tr></thead>
            <tbody id="customOutTable"></tbody>
          </table>
        </div>
      </div>
    </div>
  </section>
</div>

<script>
let evalState = null;
let curveState = null;
let lastElasticity = null;
let selectedIdx = 0;

function tagForBond(id) {
  if (id.includes('ZERO')) return '<span class="tag tag-zero">ZERO</span>';
  if (id.includes('STEP')) return '<span class="tag tag-step">STEP-UP</span>';
  if (id.includes('AMORT')) return '<span class="tag tag-amort">AMORT</span>';
  if (id.includes('FRN')) return '<span class="tag tag-frn">FRN</span>';
  if (id.includes('CALLABLE')) return '<span class="tag tag-call">CALLABLE</span>';
  return '<span class="tag tag-fixed">FIXED</span>';
}

function setupHiDPICanvas(canvas, cssHeight) {
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(320, Math.floor(rect.width));
  const h = cssHeight || 240;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  canvas.style.height = h + 'px';
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

async function bootstrapApp() {
  const [evRes, cvRes] = await Promise.all([fetch('/api/evaluate'), fetch('/api/curve')]);
  evalState = await evRes.json();
  curveState = await cvRes.json();
  lastElasticity = evalState.elasticityParametric;

  document.getElementById('metaSub').textContent =
    'Valuation Date ' + evalState.valuationDate + ' • Zero-Dependency Deterministic Engine • INR Sovereign & Corporate Desk';
  document.getElementById('valDatePill').textContent = 'Val: ' + evalState.valuationDate;
  document.getElementById('bootErrPill').textContent = 'Par Residual: ' + evalState.parBootstrapMaxResidual.toExponential(2);
  document.getElementById('invBadge').textContent = evalState.invariantsVerified.length + '/' + evalState.invariantsVerified.length + ' Invariants Pass';

  renderKpis();
  renderPortfolio();
  selectBond(0);
  renderInvariants();
  renderBenchmarks();
  drawElasticity(lastElasticity);
  drawYieldCurve(curveState);
  runCustomPrice();
}

function renderKpis() {
  const b = evalState.benchmarks;
  const el = lastElasticity;
  const kpis = [
    { cls: '', lbl: 'Curve Calibration Error', val: evalState.parBootstrapMaxResidual.toExponential(2), foot: '10-node PCHIP + Gauss-Seidel' },
    { cls: 'emerald', lbl: 'Batch 100k Throughput', val: (b.flatBatch100kThroughputPerSec / 1e6).toFixed(2) + 'M / sec', foot: b.flatBatch100kMs.toFixed(2) + ' ms flat Float64Array' },
    { cls: '', lbl: 'Single-Bond Latency (p50)', val: b.singleBondP50Us.toFixed(1) + ' µs', foot: 'p99: ' + b.singleBondP99Us.toFixed(1) + ' µs (incl. 5 KRDs)' },
    { cls: 'amber', lbl: 'Auction Clearing Price', val: el.clearingPricePer100.toFixed(4), foot: 'Clearing Yield: ' + (el.clearingYield * 100).toFixed(2) + '%' },
    { cls: 'emerald', lbl: 'Point Elasticity ε_P', val: el.pointPriceElasticityAtClearing.toFixed(3), foot: 'Regime: ' + el.regime }
  ];
  document.getElementById('kpiGrid').innerHTML = kpis.map(k =>
    '<div class="kpi-card ' + k.cls + '"><div class="kpi-label">' + k.lbl + '</div><div class="kpi-value num">' + k.val + '</div><div class="kpi-foot">' + k.foot + '</div></div>'
  ).join('');
}

function renderPortfolio() {
  const tbody = document.querySelector('#bondTable tbody');
  tbody.innerHTML = evalState.portfolioResults.map((r, i) =>
    '<tr data-idx="' + i + '">' +
      '<td><strong>' + r.bondId + '</strong>' + tagForBond(r.bondId) + '</td>' +
      '<td class="num">' + r.cleanPricePer100.toFixed(4) + '</td>' +
      '<td class="num" style="color:var(--text-secondary)">' + r.accruedInterestPer100.toFixed(4) + '</td>' +
      '<td class="num" style="color:var(--cyan);font-weight:700">' + r.dirtyPricePer100.toFixed(4) + '</td>' +
      '<td class="num">' + (r.risk.ytm * 100).toFixed(3) + '%</td>' +
      '<td class="num">' + r.risk.zSpreadBps.toFixed(1) + ' bp</td>' +
      '<td class="num">' + r.risk.modifiedDuration.toFixed(3) + '</td>' +
      '<td class="num">' + r.risk.dv01Per100.toFixed(4) + '</td>' +
    '</tr>'
  ).join('');
  tbody.querySelectorAll('tr').forEach(tr => tr.addEventListener('click', () => selectBond(Number(tr.dataset.idx))));
}

function selectBond(idx) {
  selectedIdx = idx;
  document.querySelectorAll('#bondTable tbody tr').forEach((tr, i) => tr.classList.toggle('selected', i === idx));
  const r = evalState.portfolioResults[idx];
  document.getElementById('cfTitle').textContent = r.bondId;
  document.getElementById('cfSubtitle').textContent =
    r.cashFlows.length + ' scheduled periods • Remaining Notional: ' + r.remainingNotional.toLocaleString('en-US');

  const m = [
    ['Clean Price', r.cleanPricePer100.toFixed(4)],
    ['Dirty Price', r.dirtyPricePer100.toFixed(4)],
    ['Convexity', r.risk.convexity.toFixed(2)],
    [r.risk.oasBps !== null ? 'OAS / YTW' : 'Z-Spread',
      r.risk.oasBps !== null ? r.risk.oasBps.toFixed(0) + 'bp / ' + (r.risk.yieldToWorst * 100).toFixed(2) + '%' : r.risk.zSpreadBps.toFixed(1) + ' bp']
  ];
  document.getElementById('selectedMetrics').innerHTML = m.map(([l, v]) =>
    '<div class="mini-box"><div class="lbl">' + l + '</div><div class="val num">' + v + '</div></div>'
  ).join('');

  const krds = Object.entries(r.risk.keyRateDurations);
  const maxKrd = Math.max(0.5, ...krds.map(([, v]) => Math.abs(v)));
  document.getElementById('krdBars').innerHTML = krds.map(([tenor, val]) => {
    const pct = Math.min(100, Math.max(4, (Math.abs(val) / maxKrd) * 100));
    return '<div class="krd-item"><div class="krd-track"><div class="krd-fill" style="height:' + pct.toFixed(1) + '%"></div></div><div class="krd-meta"><span>' + tenor + '</span><span class="num">' + val.toFixed(2) + '</span></div></div>';
  }).join('');

  document.querySelector('#cfTable tbody').innerHTML = r.cashFlows.map(c =>
    '<tr>' +
      '<td class="num">' + c.paymentDate + (c.isStub ? ' <span class="tag tag-step">STUB</span>' : '') + '</td>' +
      '<td class="num">' + c.dayCountFraction.toFixed(4) + '</td>' +
      '<td class="num">' + (c.annualizedRate * 100).toFixed(2) + '%</td>' +
      '<td class="num">' + Math.round(c.notionalStart).toLocaleString('en-US') + '</td>' +
      '<td class="num">' + c.couponAmount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '</td>' +
      '<td class="num">' + c.principalAmount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '</td>' +
      '<td class="num" style="color:var(--emerald);font-weight:600">' + c.totalCashFlow.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '</td>' +
    '</tr>'
  ).join('');
}

function drawElasticity(el) {
  lastElasticity = el;
  document.getElementById('elRegimeBadge').textContent = el.regime;
  const elStats = [
    ['Clearing Price P*', el.clearingPricePer100.toFixed(4)],
    ['Clearing Yield y*', (el.clearingYield * 100).toFixed(3) + '%'],
    ['Price Impact', (el.priceImpactBps >= 0 ? '+' : '') + el.priceImpactBps.toFixed(1) + ' bps']
  ];
  document.getElementById('elStatsStrip').innerHTML = elStats.map(([l, v]) =>
    '<div class="stat-chip">' + l + '<b class="num">' + v + '</b></div>'
  ).join('');

  const canvas = document.getElementById('elCanvas');
  const { ctx, w, h } = setupHiDPICanvas(canvas, 240);
  const padL = 52, padR = 20, padT = 20, padB = 34;
  const pts = el.curve;
  const minP = pts[0].pricePer100, maxP = pts[pts.length - 1].pricePer100;
  const maxQ = Math.max(...pts.map(p => p.demandNotional), el.targetIssuanceNotional) * 1.1;

  const xOf = p => padL + ((p - minP) / (maxP - minP || 1)) * (w - padL - padR);
  const yOf = q => h - padB - (q / (maxQ || 1)) * (h - padT - padB);

  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  const gridCol = isDark ? 'rgba(148, 163, 184, 0.1)' : 'rgba(15, 23, 42, 0.08)';
  const axisTxt = isDark ? '#64748b' : '#475569';
  const strokeCyan = isDark ? '#22d3ee' : '#0284c7';
  const strokeAmber = isDark ? '#fbbf24' : '#d97706';
  const dotEmerald = isDark ? '#34d399' : '#059669';

  // Subtle horizontal grid
  ctx.strokeStyle = gridCol;
  ctx.lineWidth = 1;
  ctx.fillStyle = axisTxt;
  ctx.font = '11px monospace';
  for (let g = 0; g <= 4; g++) {
    const q = (maxQ * g) / 4;
    const y = yOf(q);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
    ctx.fillText(Math.round(q / 1e6) + 'M', 8, y + 4);
  }

  // Gradient area under demand curve
  const grad = ctx.createLinearGradient(0, padT, 0, h - padB);
  grad.addColorStop(0, isDark ? 'rgba(34, 211, 238, 0.28)' : 'rgba(2, 132, 199, 0.22)');
  grad.addColorStop(1, isDark ? 'rgba(34, 211, 238, 0.01)' : 'rgba(2, 132, 199, 0.01)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  pts.forEach((pt, idx) => {
    const x = xOf(pt.pricePer100), y = yOf(pt.demandNotional);
    if (idx === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.lineTo(xOf(pts[pts.length - 1].pricePer100), h - padB);
  ctx.lineTo(xOf(pts[0].pricePer100), h - padB);
  ctx.closePath();
  ctx.fill();

  // Target supply line
  const ySupply = yOf(el.targetIssuanceNotional);
  ctx.strokeStyle = strokeAmber;
  ctx.lineWidth = 1.5;
  ctx.setLineDash([6, 4]);
  ctx.beginPath(); ctx.moveTo(padL, ySupply); ctx.lineTo(w - padR, ySupply); ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = strokeAmber;
  ctx.fillText('Target Supply ' + Math.round(el.targetIssuanceNotional / 1e6) + 'M', padL + 8, ySupply - 6);

  // Demand curve stroke
  ctx.strokeStyle = strokeCyan;
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  pts.forEach((pt, idx) => {
    const x = xOf(pt.pricePer100), y = yOf(pt.demandNotional);
    if (idx === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.stroke();

  // Clearing intersection marker
  const cx = xOf(el.clearingPricePer100), cy = yOf(el.clearingDemandNotional);
  ctx.fillStyle = isDark ? 'rgba(52, 211, 153, 0.22)' : 'rgba(5, 150, 105, 0.20)';
  ctx.beginPath(); ctx.arc(cx, cy, 10, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = dotEmerald;
  ctx.beginPath(); ctx.arc(cx, cy, 4.5, 0, Math.PI * 2); ctx.fill();

  ctx.fillStyle = axisTxt;
  ctx.fillText(minP.toFixed(1), padL, h - 10);
  ctx.fillText('Price per 100', w / 2 - 36, h - 10);
  ctx.fillText(maxP.toFixed(1), w - padR - 34, h - 10);
}

function drawYieldCurve(curve) {
  const pts = curve.points;
  const tbody = document.getElementById('curveTableBody');
  tbody.innerHTML = curve.nodes.map(n =>
    '<tr><td class="num">' + n.tenorYears.toFixed(2) + 'Y</td><td class="num">' + (n.zeroRate * 100).toFixed(4) + '%</td><td class="num">' + n.discountFactor.toFixed(6) + '</td><td class="num">' + (n.forwardRate * 100).toFixed(4) + '%</td></tr>'
  ).join('');

  const canvas = document.getElementById('curveCanvas');
  if (!canvas.getBoundingClientRect().width) return;
  const { ctx, w, h } = setupHiDPICanvas(canvas, 310);
  const padL = 54, padR = 24, padT = 24, padB = 34;

  const allRates = pts.flatMap(p => [p.zeroRate, p.forwardRate]);
  const minR = Math.min(...allRates) - 0.002;
  const maxR = Math.max(...allRates) + 0.002;
  const maxT = pts[pts.length - 1].tenorYears;

  const xOf = t => padL + (t / (maxT || 1)) * (w - padL - padR);
  const yOf = r => h - padB - ((r - minR) / (maxR - minR || 1)) * (h - padT - padB);

  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  ctx.strokeStyle = isDark ? 'rgba(148, 163, 184, 0.1)' : 'rgba(15, 23, 42, 0.08)';
  ctx.lineWidth = 1;
  ctx.fillStyle = isDark ? '#64748b' : '#475569';
  ctx.font = '11px monospace';
  for (let g = 0; g <= 4; g++) {
    const r = minR + ((maxR - minR) * g) / 4;
    const y = yOf(r);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
    ctx.fillText((r * 100).toFixed(2) + '%', 6, y + 4);
  }

  // Forward curve
  const fwdCol = isDark ? '#818cf8' : '#4f46e5';
  const zeroCol = isDark ? '#22d3ee' : '#0284c7';
  const dotCol = isDark ? '#34d399' : '#059669';

  ctx.strokeStyle = fwdCol;
  ctx.lineWidth = 2;
  ctx.setLineDash([5, 4]);
  ctx.beginPath();
  pts.forEach((p, idx) => { const x = xOf(p.tenorYears), y = yOf(p.forwardRate); if (idx === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
  ctx.stroke();
  ctx.setLineDash([]);

  // Zero curve
  ctx.strokeStyle = zeroCol;
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  pts.forEach((p, idx) => { const x = xOf(p.tenorYears), y = yOf(p.zeroRate); if (idx === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
  ctx.stroke();

  // Pillar dots
  ctx.fillStyle = dotCol;
  curve.nodes.forEach(n => {
    ctx.beginPath(); ctx.arc(xOf(n.tenorYears), yOf(n.zeroRate), 4, 0, Math.PI * 2); ctx.fill();
  });

  ctx.fillStyle = zeroCol; ctx.fillText('— Zero Curve', padL + 10, 18);
  ctx.fillStyle = fwdCol; ctx.fillText('--- Forward Curve', padL + 110, 18);
  ctx.fillStyle = isDark ? '#94a3b8' : '#475569'; ctx.fillText('Tenor (Years: 0.25Y – 30Y)', w / 2 - 70, h - 10);
}

function renderInvariants() {
  document.getElementById('invList').innerHTML = evalState.invariantsVerified.map(text =>
    '<div class="inv-item"><span style="font-weight:800;color:var(--emerald)">PASS</span><span>' + text + '</span></div>'
  ).join('');
}

function renderBenchmarks() {
  const b = evalState.benchmarks;
  const rows = [
    ['Single-Bond Mean', b.singleBondMeanUs.toFixed(1) + ' µs'],
    ['Single-Bond p50 / p99', b.singleBondP50Us.toFixed(1) + ' / ' + b.singleBondP99Us.toFixed(1) + ' µs'],
    ['Flat Batch 10k', b.flatBatch10kMs.toFixed(2) + ' ms (' + Math.round(b.flatBatch10kThroughputPerSec).toLocaleString('en-US') + '/s)'],
    ['Flat Batch 100k', b.flatBatch100kMs.toFixed(2) + ' ms (' + Math.round(b.flatBatch100kThroughputPerSec).toLocaleString('en-US') + '/s)']
  ];
  document.getElementById('benchStats').innerHTML = rows.map(([l, v]) =>
    '<div class="stat-chip">' + l + '<b class="num">' + v + '</b></div>'
  ).join('');
}

async function refreshElasticity() {
  const millions = Number(document.getElementById('issSlider').value);
  const eps = Number(document.getElementById('epsSlider').value);
  document.getElementById('issVal').textContent = millions + 'M';
  document.getElementById('epsVal').textContent = eps.toFixed(2);
  const res = await fetch('/api/elasticity', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      targetIssuanceNotional: millions * 1e6,
      referenceDemandNotional: 800_000_000,
      elasticityParam: eps
    })
  });
  const el = await res.json();
  drawElasticity(el);
  renderKpis();
}

async function runCustomPrice() {
  const bond = {
    id: 'CUSTOM-BOND',
    name: 'Custom Interactive Term Sheet',
    currency: 'INR',
    faceValue: Number(document.getElementById('pFace').value),
    issueDate: '2026-06-15',
    maturityDate: document.getElementById('pMaturity').value,
    couponType: 'FIXED',
    couponRate: Number(document.getElementById('pCoupon').value) / 100,
    frequency: Number(document.getElementById('pFreq').value),
    dayCount: document.getElementById('pDayCount').value,
    businessDayConvention: 'MODIFIED_FOLLOWING',
    stubConvention: 'SHORT_FRONT',
    endOfMonth: false,
    calendarId: 'IN_MUMBAI',
    creditSpreadBps: Number(document.getElementById('pSpread').value)
  };
  const res = await fetch('/api/price', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ bond })
  });
  const out = await res.json();
  if (out.error) {
    document.getElementById('customOutMetrics').innerHTML = '<div style="color:var(--rose)">' + out.error + '</div>';
    return;
  }
  const metrics = [
    ['Clean / Dirty', out.cleanPricePer100.toFixed(3) + ' / ' + out.dirtyPricePer100.toFixed(3)],
    ['YTM / Z-Spread', (out.risk.ytm * 100).toFixed(3) + '% / ' + out.risk.zSpreadBps.toFixed(1) + 'bp'],
    ['ModDur / Convexity', out.risk.modifiedDuration.toFixed(3) + ' / ' + out.risk.convexity.toFixed(2)],
    ['DV01 Total', '₹' + out.risk.dv01Total.toFixed(2)]
  ];
  document.getElementById('customOutMetrics').innerHTML = metrics.map(([l, v]) =>
    '<div class="mini-box"><div class="lbl">' + l + '</div><div class="val num">' + v + '</div></div>'
  ).join('');
  document.getElementById('customOutTable').innerHTML = out.cashFlows.map(c =>
    '<tr><td class="num">' + c.paymentDate + '</td><td class="num">' + c.dayCountFraction.toFixed(4) + '</td><td class="num">' + c.couponAmount.toFixed(2) + '</td><td class="num">' + c.principalAmount.toFixed(2) + '</td><td class="num" style="color:var(--emerald)">' + c.totalCashFlow.toFixed(2) + '</td></tr>'
  ).join('');
}

document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.view-panel').forEach(p => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById('panel-' + btn.dataset.tab).classList.add('active');
    if (btn.dataset.tab === 'curve' && curveState) drawYieldCurve(curveState);
    if (btn.dataset.tab === 'desk' && lastElasticity) drawElasticity(lastElasticity);
  });
});

document.getElementById('issSlider').addEventListener('input', refreshElasticity);
document.getElementById('epsSlider').addEventListener('input', refreshElasticity);
document.getElementById('pricerForm').addEventListener('submit', (e) => { e.preventDefault(); runCustomPrice(); });
window.addEventListener('resize', () => {
  if (lastElasticity) drawElasticity(lastElasticity);
  if (curveState) drawYieldCurve(curveState);
});

const themeBtn = document.getElementById('themeToggle');
function applyTheme(theme) {
  if (theme === 'dark') {
    document.documentElement.setAttribute('data-theme', 'dark');
    themeBtn.textContent = 'Light Mode';
  } else {
    document.documentElement.removeAttribute('data-theme');
    themeBtn.textContent = 'Dark Mode';
  }
  localStorage.setItem('yubi_theme', theme);
  if (lastElasticity) drawElasticity(lastElasticity);
  if (curveState) drawYieldCurve(curveState);
}
applyTheme(localStorage.getItem('yubi_theme') || 'light');
themeBtn.addEventListener('click', () => {
  const cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  applyTheme(cur === 'dark' ? 'light' : 'dark');
});

bootstrapApp();
</script>
</body>
</html>`;

export interface HttpRouteResult {
  readonly status: number;
  readonly contentType: string;
  readonly body: string;
}

export async function handleWorkstationRequest(
  method: string,
  urlPath: string,
  rawBody = '',
): Promise<HttpRouteResult> {
  const curve = bootstrapYieldCurve(SAMPLE_MARKET_DATA);
  try {
    const url = new URL(urlPath, 'http://localhost');
    if (method === 'GET' && url.pathname === '/') {
      return { status: 200, contentType: 'text/html; charset=utf-8', body: DASHBOARD_HTML };
    }
    if (method === 'GET' && url.pathname === '/api/evaluate') {
      return {
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(runEndToEndEvaluation(true)),
      };
    }
    if (method === 'GET' && url.pathname === '/api/curve') {
      const nodes = [];
      for (let i = 1; i < curve.times.length; i++) {
        const t = curve.times[i]!;
        nodes.push({
          tenorYears: t,
          zeroRate: curve.zeroRates[i]!,
          discountFactor: curve.discountFactors[i]!,
          forwardRate: forwardRate(curve, Math.max(0.01, t - 0.1), t),
        });
      }
      const points = [];
      for (let t = 0.25; t <= 30.001; t += 0.5) {
        points.push({
          tenorYears: t,
          zeroRate: zeroRateAt(curve, t),
          forwardRate: forwardRate(curve, Math.max(0.01, t - 0.1), t),
        });
      }
      return {
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ valuationDate: curve.valuationDate, nodes, points }),
      };
    }
    if (method === 'POST' && url.pathname === '/api/price') {
      const body = JSON.parse(rawBody) as { bond: BondTermSheet; settlementDate?: string };
      return {
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(
          priceBond(body.bond, curve, body.settlementDate ?? SAMPLE_MARKET_DATA.valuationDate),
        ),
      };
    }
    if (method === 'POST' && url.pathname === '/api/elasticity') {
      const body = JSON.parse(rawBody) as Partial<DemandElasticityInput>;
      const refBond = priceBond(SAMPLE_BONDS[0]!, curve, SAMPLE_MARKET_DATA.valuationDate);
      const result = analyzePriceElasticity({
        bondId: refBond.bondId,
        basePricePer100: body.basePricePer100 ?? refBond.cleanPricePer100,
        baseYield: body.baseYield ?? refBond.risk.ytm,
        modifiedDuration: body.modifiedDuration ?? refBond.risk.modifiedDuration,
        targetIssuanceNotional: body.targetIssuanceNotional ?? 500_000_000,
        referenceDemandNotional: body.referenceDemandNotional ?? 800_000_000,
        elasticityParam: body.elasticityParam ?? 1.85,
        spreadSensitivityPerBps: body.spreadSensitivityPerBps ?? 0.06,
        bids: body.bids,
      });
      return {
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(result),
      };
    }
    return {
      status: 404,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify({ error: 'Not Found' }),
    };
  } catch (err) {
    return {
      status: 400,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify({ error: err instanceof Error ? err.message : String(err) }),
    };
  }
}

export function createWorkstationServer() {
  return createServer(async (req, res) => {
    const rawBody = req.method === 'POST' ? await readBody(req) : '';
    const out = await handleWorkstationRequest(req.method ?? 'GET', req.url ?? '/', rawBody);
    res.writeHead(out.status, { 'Content-Type': out.contentType });
    res.end(out.body);
  });
}

// Keep unused imports clean for strict checks if referenced dynamically
export { BusinessDayConvention, CouponType, DayCountConvention, StubConvention };

const isDirectServerRun =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

if (isDirectServerRun) {
  const server = createWorkstationServer();
  server.listen(PORT, () => {
    console.log(`Yubi Bond Pricing Workstation running at http://localhost:${PORT}`);
  });
}
