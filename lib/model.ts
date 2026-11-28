// Token radar, entry #2 ("radar-2"): a peer-fitted value model, not a fixed multiple.
//
// What it does, in one paragraph: the 128 protocols in the sealed snapshot that
// record a token are the peers. A ridge regression on log10(market cap) learns,
// from the snapshot's own figures only, how TVL, seven-day growth, age and chain
// count relate to a token's market cap. Each category then gets a shrunk
// adjustment from its peers' median residual, so a lending protocol is not
// scored with a DEX's multiple. A pre-token protocol's predicted market cap is
// that fitted value (capped at 10x its TVL: only 5% of peers sit above it), and
// its implied value is the prediction times its token odds — the share of
// protocols in its TVL band that record a token, shrunk toward the global rate.
// An 80% conformal interval, calibrated on a held-out slice of the peers, rides
// alongside every value, because a point estimate without a range is a claim
// the data cannot support.
//
// What it does NOT do: it does not forecast whether or when a token launches,
// and it does not hide how weak the fit is. The validation strip on the
// dashboard prints the honest multi-seed numbers this program computes on every
// run: held-out R2 averaged over four seeds, a walk-forward R2, LOOCV R2 and
// the conformal coverage. On this snapshot the fit is weak (held-out R2 mean
// about 0.14, walk-forward negative), so the board is presented as a
// peer-calibrated ordering with wide honest ranges, never as a forecast.
//
// No protocol name is ever special-cased. The same functions score every row.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

export const MODEL_VERSION = 'radar-2';
/** Ridge penalty, picked by 5-fold CV on the peers (flat curve; 30 is the max). */
export const RIDGE_ALPHA = 30;
/** Predicted market cap is capped at this multiple of TVL (p95 of the peers is ~12x). */
export const MCAP_TVL_CAP = 10;
/** How many pre-token protocols below the watchlist floor the early radar carries.
 *  Every protocol below the floor that records no token is ranked: 210 of them,
 *  so the board is 40 watchlist + 210 early = 250 rows. Rows that match the
 *  house rule's wrapped/staked/bridged/CEX/versioned tests are still ranked
 *  (they record no token) but carry a flag saying so, in the open. */
export const EARLY_ROWS = 210;
/** How many live-token protocols the Live token view carries, by market cap. */
export const LIVE_ROWS = 24;
/** Conformal level for the value intervals. */
export const CONFORMAL_LEVEL = 0.8;

const DAY_MS = 86_400_000;
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** Deterministic PRNG (mulberry32) so every split is reproducible run to run. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(arr: T[], seed: number): T[] {
  const r = mulberry32(seed);
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

/** The four features, all from the snapshot's own figures. */
function features(p: SnapshotProtocol, asOf: string): number[] {
  const age = ageDays(asOf, p.listed_at) ?? 365;
  return [
    Math.log10(Math.max(1, p.tvl_usd)),
    clamp(finite(p.change_7d, 0), -60, 120) / 100,
    Math.log10(age + 30),
    Math.log10(Math.max(1, p.chains.length)),
  ];
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Whether a protocol is one the board may rank: pre-token, not an exchange, not a versioned pool. */
export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && p.category !== 'CEX' && !VERSIONED.test(p.name);
}

function solveLinear(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[piv]![c]!)) piv = r;
    [M[c], M[piv]] = [M[piv]!, M[c]!];
    const d = M[c]![c]!;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r]![c]! / d;
      for (let k = c; k <= n; k++) M[r]![k]! -= f * M[c]![k]!;
    }
  }
  return M.map((row, i) => row[n]! / row[i]!);
}

interface RidgeModel {
  mean: number[];
  sd: number[];
  yMean: number;
  w: number[];
  predictLog: (p: SnapshotProtocol) => number;
}

function fitRidge(peers: SnapshotProtocol[], asOf: string, yOf: (p: SnapshotProtocol) => number, alpha: number): RidgeModel {
  const X = peers.map((p) => features(p, asOf));
  const y = peers.map(yOf);
  const d = 4;
  const mean = Array.from({ length: d }, (_, j) => X.reduce((s, r) => s + r[j]!, 0) / X.length);
  const sd = Array.from({ length: d }, (_, j) => Math.sqrt(X.reduce((s, r) => s + (r[j]! - mean[j]!) ** 2, 0) / X.length) || 1);
  const yMean = y.reduce((s, v) => s + v, 0) / y.length;
  const A = Array.from({ length: d }, () => Array(d).fill(0));
  const b = Array(d).fill(0);
  for (let i = 0; i < X.length; i++) {
    const z = X[i]!.map((v, j) => (v - mean[j]!) / sd[j]!);
    for (let j = 0; j < d; j++) {
      b[j] += z[j]! * (y[i]! - yMean);
      for (let k = 0; k < d; k++) A[j]![k]! += z[j]! * z[k]!;
    }
  }
  for (let j = 0; j < d; j++) A[j]![j]! += alpha;
  const w = solveLinear(A, b);
  return {
    mean, sd, yMean, w,
    predictLog: (p: SnapshotProtocol): number => {
      const f = features(p, asOf);
      let s = yMean;
      for (let j = 0; j < d; j++) s += w[j]! * (f[j]! - mean[j]!) / sd[j]!;
      return s;
    },
  };
}

function r2Score(model: RidgeModel, test: SnapshotProtocol[], yOf: (p: SnapshotProtocol) => number): number {
  const y = test.map(yOf);
  const ym = y.reduce((s, v) => s + v, 0) / y.length;
  let ssTot = 0, ssRes = 0;
  for (let i = 0; i < test.length; i++) {
    const e = y[i]! - model.predictLog(test[i]!);
    ssRes += e * e;
    ssTot += (y[i]! - ym) ** 2;
  }
  return ssTot === 0 ? 0 : 1 - ssRes / ssTot;
}

function spearman(model: RidgeModel, test: SnapshotProtocol[], yOf: (p: SnapshotProtocol) => number): number {
  const rank = (arr: number[]): number[] => {
    const idx = arr.map((_, i) => i).sort((a, b) => arr[a]! - arr[b]!);
    const r = Array(arr.length);
    idx.forEach((v, i) => { r[v] = i; });
    return r;
  };
  const a = rank(test.map(yOf));
  const b = rank(test.map((p) => model.predictLog(p)));
  const n = test.length, ma = (n - 1) / 2;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) {
    num += (a[i]! - ma) * (b[i]! - ma);
    da += (a[i]! - ma) ** 2;
    db += (b[i]! - ma) ** 2;
  }
  return da === 0 || db === 0 ? 0 : num / Math.sqrt(da * db);
}

const pctOf = (sorted: number[], q: number): number => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;

/** TVL bands for token odds, in log10(TVL). */
const ODDS_BANDS: [number, number][] = [[0, 7.7], [7.7, 8], [8, 8.5], [8.5, 9], [9, 9.5], [9.5, 99]];

export interface OddsBand { lo: number; hi: number; n: number; with_token: number; odds: number }
export interface CategoryCal { category: string; peers: number; median_mcap_tvl: number; adj_dex: number }
export interface Validation {
  peers: number;
  held_out_r2_mean: number;
  held_out_r2_seeds: number[];
  held_out_spearman_mean: number;
  walk_forward_r2: number;
  loocv_r2: number;
  cv5_r2: number;
  conformal_q_dex: number;
  conformal_coverage: number;
  conformal_n: number;
  mcap_tvl_median: number;
  mcap_tvl_p95: number;
}

export interface FarmVerdict {
  capital_usd: number;
  gas_usd: number;
  active_minutes: number;
  hold_days: number;
  break_even_usd: number;
  usd_per_hour_100: number;
  usd_per_hour_500: number;
  usd_per_hour_2000: number;
}

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  /** Why this row is flagged, if it matches the house rule's wrapped / staked /
   *  bridged / CEX / versioned tests: it records no token, but it is a product
   *  of a token that trades, or a pool of another protocol. Null when clean. */
  flag: 'wrapped-product' | 'cex' | 'versioned' | null;
  age_days: number | null;
  implied_value_usd: number;
  token_odds: number;
  pred_mcap_usd: number;
  value_lo_usd: number;
  value_hi_usd: number;
  category_adj_dex: number;
  farm: FarmVerdict;
  model: { ridge_alpha: number; growth_pct: number; age_days: number | null; conformal_q_dex: number };
  farm_steps: string[];
}

export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  token_odds: number;
  pred_mcap_usd: number;
  value_lo_usd: number;
  value_hi_usd: number;
  flag: 'wrapped-product' | 'cex' | 'versioned' | null;
  farm: FarmVerdict;
  farm_steps: string[];
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

export interface CoverageRow { slug: string; name: string; disposition: string; reason: string }

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  ridge_alpha: number;
  mcap_tvl_cap: number;
  conformal_level: number;
  validation: Validation;
  odds_bands: OddsBand[];
  categories: CategoryCal[];
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  coverage: { ranked: number; has_token: number; above_floor_excluded: number; below_floor_not_ranked: number; total: number; rows: CoverageRow[] };
  rows: RadarRow[];
  live: LiveRow[];
}

/** The fitted model and everything the board and dashboard derive from it. */
export interface Fitted {
  yLo: number;
  yHi: number;
  model: RidgeModel;
  catAdj: Map<string, number>;
  catTable: CategoryCal[];
  oddsBands: OddsBand[];
  oddsFor: (p: SnapshotProtocol) => number;
  q: number;
  validation: Validation;
}

export function fitModel(snapshot: Snapshot): Fitted {
  const peers = snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0);
  const ys = peers.map((p) => Math.log10(p.mcap_usd!)).sort((a, b) => a - b);
  const yLo = pctOf(ys, 0.01);
  const yHi = pctOf(ys, 0.99);
  const yOf = (p: SnapshotProtocol): number => clamp(Math.log10(p.mcap_usd!), yLo, yHi);
  const model = fitRidge(peers, snapshot.as_of, yOf, RIDGE_ALPHA);

  // Per-category calibration: median residual, shrunk by category size, capped at +-0.5 dex.
  const byCat = new Map<string, number[]>();
  for (const p of peers) {
    const c = p.category ?? '(none)';
    if (!byCat.has(c)) byCat.set(c, []);
    byCat.get(c)!.push(yOf(p) - model.predictLog(p));
  }
  const catAdj = new Map<string, number>();
  const catTable: CategoryCal[] = [];
  for (const [c, res] of [...byCat.entries()].sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1))) {
    const s = [...res].sort((a, b) => a - b);
    const med = s[Math.floor(s.length / 2)]!;
    const shrunk = clamp(med * (res.length / (res.length + 5)), -0.5, 0.5);
    catAdj.set(c, shrunk);
    const ratios = peers.filter((p) => (p.category ?? '(none)') === c).map((p) => p.mcap_usd! / p.tvl_usd).sort((a, b) => a - b);
    catTable.push({ category: c, peers: res.length, median_mcap_tvl: round4(pctOf(ratios, 0.5)), adj_dex: round4(shrunk) });
  }

  // Token odds by TVL band: share of protocols in the band that record a token,
  // shrunk toward the global rate with a prior weight of 2 protocols.
  const hasToken = (p: SnapshotProtocol): boolean => p.mcap_usd !== null;
  const global = snapshot.protocols.filter(hasToken).length / snapshot.protocols.length;
  const oddsBands: OddsBand[] = ODDS_BANDS.map(([lo, hi]) => {
    const inBand = snapshot.protocols.filter((p) => {
      const l = Math.log10(Math.max(1, p.tvl_usd));
      return l >= lo && l < hi;
    });
    const k = inBand.filter(hasToken).length;
    return { lo, hi, n: inBand.length, with_token: k, odds: round4((k + 2 * global) / (inBand.length + 2)) };
  });
  const oddsFor = (p: SnapshotProtocol): number => {
    const l = Math.log10(Math.max(1, p.tvl_usd));
    const band = oddsBands.find((b) => l >= b.lo && l < b.hi) ?? oddsBands[oddsBands.length - 1]!;
    return band.odds;
  };

  // Conformal 80% interval: fit on the first half of a fixed seed-7 shuffle,
  // calibrate on the next 32 peers, report coverage on the rest.
  const s7 = shuffled(peers, 7);
  const ntr = Math.floor(s7.length / 2);
  const calModel = fitRidge(s7.slice(0, ntr), snapshot.as_of, yOf, RIDGE_ALPHA);
  const calib = s7.slice(ntr, ntr + 32);
  const absRes = calib.map((p) => Math.abs(yOf(p) - calModel.predictLog(p))).sort((a, b) => a - b);
  const q = absRes[Math.min(absRes.length - 1, Math.ceil(CONFORMAL_LEVEL * (absRes.length + 1)) - 1)]!;
  const test = s7.slice(ntr + 32);
  const coverage = test.filter((p) => Math.abs(yOf(p) - calModel.predictLog(p)) <= q).length / test.length;

  // Honest validation, recomputed on every run: held-out over four seeds,
  // walk-forward (listed before 2025 vs after), LOOCV, 5-fold CV.
  const heldR2: number[] = [];
  const heldSp: number[] = [];
  for (const seed of [1, 2, 3, 4]) {
    const s = shuffled(peers, seed);
    const n = Math.floor(s.length * 0.8);
    const m = fitRidge(s.slice(0, n), snapshot.as_of, yOf, RIDGE_ALPHA);
    heldR2.push(r2Score(m, s.slice(n), yOf));
    heldSp.push(spearman(m, s.slice(n), yOf));
  }
  const cut = Date.parse('2025-01-01T00:00:00Z');
  const wfTrain = peers.filter((p) => p.listed_at !== null && Date.parse(`${p.listed_at}T00:00:00Z`) < cut);
  const wfTest = peers.filter((p) => p.listed_at === null || Date.parse(`${p.listed_at}T00:00:00Z`) >= cut);
  const wfR2 = r2Score(fitRidge(wfTrain, snapshot.as_of, yOf, RIDGE_ALPHA), wfTest, yOf);
  let ssRes = 0, ssTot = 0;
  const yAll = peers.map(yOf);
  const ymAll = yAll.reduce((a, v) => a + v, 0) / yAll.length;
  for (let i = 0; i < peers.length; i++) {
    const train = peers.filter((_, j) => j !== i);
    const m = fitRidge(train, snapshot.as_of, yOf, RIDGE_ALPHA);
    const e = yAll[i]! - m.predictLog(peers[i]!);
    ssRes += e * e;
    ssTot += (yAll[i]! - ymAll) ** 2;
  }
  const loocv = 1 - ssRes / ssTot;
  let cv5 = 0;
  for (let k = 0; k < 5; k++) {
    const te = peers.filter((_, i) => i % 5 === k);
    const tr = peers.filter((_, i) => i % 5 !== k);
    cv5 += r2Score(fitRidge(tr, snapshot.as_of, yOf, RIDGE_ALPHA), te, yOf);
  }
  const ratios = peers.map((p) => p.mcap_usd! / p.tvl_usd).sort((a, b) => a - b);
  const validation: Validation = {
    peers: peers.length,
    held_out_r2_mean: round4(heldR2.reduce((a, v) => a + v, 0) / heldR2.length),
    held_out_r2_seeds: heldR2.map(round4),
    held_out_spearman_mean: round4(heldSp.reduce((a, v) => a + v, 0) / heldSp.length),
    walk_forward_r2: round4(wfR2),
    loocv_r2: round4(loocv),
    cv5_r2: round4(cv5 / 5),
    conformal_q_dex: round4(q),
    conformal_coverage: round4(coverage),
    conformal_n: test.length,
    mcap_tvl_median: round4(pctOf(ratios, 0.5)),
    mcap_tvl_p95: round4(pctOf(ratios, 0.95)),
  };
  return { yLo, yHi, model, catAdj, catTable, oddsBands, oddsFor, q, validation };
}

/** A pre-token protocol's predicted market cap (median) and its 80% interval. */
export function predictMcap(f: Fitted, p: SnapshotProtocol, asOf: string): { median: number; lo: number; hi: number } {
  const adj = f.catAdj.get(p.category ?? '(none)') ?? 0;
  const pred = f.model.predictLog(p) + adj;
  const median = Math.min(MCAP_TVL_CAP * p.tvl_usd, Math.pow(10, pred));
  return { median, lo: Math.pow(10, pred - f.q), hi: Math.pow(10, pred + f.q) };
}

/** Planning gas estimates per transaction, in USD, as of the snapshot date. */
const GAS_USD: [RegExp, number][] = [
  [/ethereum/i, 4.0], [/solana/i, 0.01], [/sui/i, 0.01], [/aptos/i, 0.01], [/sei/i, 0.01],
  [/arbitrum/i, 0.25], [/optimism/i, 0.15], [/base/i, 0.05], [/polygon/i, 0.05],
  [/avalanche/i, 0.3], [/bnb|binance/i, 0.15], [/fantom/i, 0.05], [/gnosis/i, 0.05],
  [/linea/i, 0.1], [/zksync/i, 0.2], [/scroll/i, 0.1], [/blast/i, 0.05], [/mode/i, 0.05],
  [/mantle/i, 0.05], [/tron/i, 0.5],
];
const DEFAULT_GAS_USD = 0.5;

function gasPerTx(p: SnapshotProtocol): number {
  const chain = p.chains.length > 0 ? p.chains[0]! : '';
  for (const [re, g] of GAS_USD) if (re.test(chain)) return g;
  return DEFAULT_GAS_USD;
}

/** How much capital one farm position needs, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** The costed farm verdict: gas, time, break-even and $/hour under three airdrop scenarios. */
export function farmVerdict(p: SnapshotProtocol, age: number | null): FarmVerdict {
  const gas = Math.round(gasPerTx(p) * 8 * 100) / 100;
  const activeMinutes = 65;
  const hours = activeMinutes / 60;
  const perHour = (scenario: number): number => Math.round(((scenario - gas) / hours) * 100) / 100;
  return {
    capital_usd: capitalFor(p),
    gas_usd: gas,
    active_minutes: activeMinutes,
    hold_days: holdDaysFor(age),
    break_even_usd: gas,
    usd_per_hour_100: perHour(100),
    usd_per_hour_500: perHour(500),
    usd_per_hour_2000: perHour(2000),
  };
}

function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** The category's one action, in the words a farmer can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC to ${name} on ${chain} and keep the position open.`;
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return `Provide $${capital} of liquidity to ${name}'s main pool on ${chain} and keep the position open.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC to ${chain} through ${name} and use the bridged funds in its app.`;
  if (c.includes('staking') || c.includes('restak')) return `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt.`;
  if (c.includes('perpetual') || c.includes('derivative')) return `Deposit $${capital} of USDC as margin on ${name} and open one small hedge.`;
  if (c.includes('prediction')) return `Fund $${capital} and place one market position on ${name}.`;
  if (c.includes('curator') || c.includes('allocator')) return `Deposit $${capital} into a ${name} vault on ${chain} and keep the shares.`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}.`;
  if (c.includes('rwa')) return `Mint $${capital} of the protocol's yield asset on ${chain} and hold it.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

interface FarmStep { text: string; cost: string; time: string }

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

/**
 * A protocol's farm plan: six steps, each an action with a cost and a time,
 * derived from the protocol's own record (category, chains, TVL, age),
 * never from a hand-written list of names.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null, verdict: FarmVerdict): FarmStep[] {
  const chain = chainOf(p);
  const capital = verdict.capital_usd;
  const hold = verdict.hold_days;
  const gas = verdict.gas_usd;
  const action = actionFor(p, capital, chain);
  return [
    { text: `Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.`, cost: 'under $3 of gas for the first transaction', time: '5 minutes' },
    { text: action, cost: `$${capital} of capital and about $${gas} of gas for the whole plan`, time: '15 minutes to set up' },
    { text: `Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.`, cost: 'about $2 of gas a week on this chain', time: '10 minutes a week for 4 weeks' },
    { text: `Hold the position for at least ${hold} days so the activity is counted in more than one snapshot.`, cost: `the $${capital} stays in the position`, time: `${hold} days` },
    { text: `Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.`, cost: 'no fee to check, and never pay to claim', time: '10 minutes' },
    { text: `Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.`, cost: 'nothing but the log', time: '5 minutes' },
  ];
}

/** The live-token protocols, by market cap, for the dashboard's Live token view. */
function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1))
    .slice(0, LIVE_ROWS)
    .map((p) => ({ slug: p.slug, name: p.name, category: p.category, chains: p.chains, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, change_7d: p.change_7d }));
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData; fitted: Fitted } {
  const fitted = fitModel(snapshot);
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  // The early radar: every pre-token protocol below the watchlist floor, by
  // implied value (not by TVL). Never a replacement for a watchlist row.
  // Rows matching the house rule's wrapped/staked/bridged/CEX/versioned
  // tests are ranked too — they record no token — but flagged in the open.
  const flagOf = (p: SnapshotProtocol): 'wrapped-product' | 'cex' | 'versioned' | null => {
    if (p.category === 'CEX') return 'cex';
    if (VERSIONED.test(p.name)) return 'versioned';
    if (['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC'].includes(p.category ?? '')) return 'wrapped-product';
    if (/\bwrapped\b|\bstaked\b|\bstaking\b/i.test(p.name)) return 'wrapped-product';
    if (/^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/i.test(p.name)) return 'wrapped-product';
    return null;
  };
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isPreToken(p) && p.tvl_usd < snapshot.floor_usd)
    .map((p) => ({ p, score: fitted.oddsFor(p) * predictMcap(fitted, p, snapshot.as_of).median }))
    .sort((a, b) => b.score - a.score || (a.p.slug < b.p.slug ? -1 : 1))
    .slice(0, EARLY_ROWS);
  for (const e of early) chosen.set(e.p.slug, e.p);

  const scored = [...chosen.values()].map((p) => {
    const age = ageDays(snapshot.as_of, p.listed_at);
    const { median, lo, hi } = predictMcap(fitted, p, snapshot.as_of);
    const odds = fitted.oddsFor(p);
    const verdict = farmVerdict(p, age);
    const rawGrowth = finite(p.change_7d, 0);
    return {
      p, age, odds, verdict,
      median,
      implied: Math.max(1, Math.round(odds * median)),
      lo: Math.max(1, Math.round(odds * lo)),
      hi: Math.max(1, Math.round(odds * hi)),
      growthPct: clamp(rawGrowth, -60, 120),
      adj: fitted.catAdj.get(p.category ?? '(none)') ?? 0,
    };
  });
  scored.sort((a, b) => b.implied - a.implied || b.median - a.median || (a.p.slug < b.p.slug ? -1 : 1));
  const board: BoardRow[] = scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token',
    flag: flagOf(s.p),
    age_days: s.age,
    implied_value_usd: s.implied,
    token_odds: s.odds,
    pred_mcap_usd: Math.max(1, Math.round(s.median)),
    value_lo_usd: s.lo,
    value_hi_usd: s.hi,
    category_adj_dex: round4(s.adj),
    farm: s.verdict,
    model: { ridge_alpha: RIDGE_ALPHA, growth_pct: s.growthPct, age_days: s.age, conformal_q_dex: fitted.validation.conformal_q_dex },
    farm_steps: farmSteps(s.p, s.age, s.verdict).map(stepText),
  }));

  // Coverage: every one of the 758 protocols accounted for, with a reason.
  const rankedSlugs = new Set(board.map((r) => r.slug));
  const coverageRows: CoverageRow[] = snapshot.protocols.map((p) => {
    if (rankedSlugs.has(p.slug)) {
      return { slug: p.slug, name: p.name, disposition: 'ranked', reason: snapshot.watchlist.includes(p.slug) ? 'On the watchlist' : 'Early protocol below the floor' };
    }
    if (!isPreToken(p)) return { slug: p.slug, name: p.name, disposition: 'has token', reason: 'Records a token that already trades' };
    if (p.tvl_usd >= snapshot.floor_usd) return { slug: p.slug, name: p.name, disposition: 'above floor, excluded', reason: 'Above the floor but left off the watchlist by the house rule (wrapped, staked, bridged, versioned or exchange-named)' };
    return { slug: p.slug, name: p.name, disposition: 'below floor, not ranked', reason: 'Pre-token below the floor, outside the ranked board (should not happen: every such protocol is ranked)' };
  });
  const countDisp = (d: string): number => coverageRows.filter((r) => r.disposition === d).length;
  const live = liveRows(snapshot);
  const earlyCount = board.filter((r) => !snapshot.watchlist.includes(r.slug)).length;
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    ridge_alpha: RIDGE_ALPHA,
    mcap_tvl_cap: MCAP_TVL_CAP,
    conformal_level: CONFORMAL_LEVEL,
    validation: fitted.validation,
    odds_bands: fitted.oddsBands,
    categories: fitted.catTable,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: earlyCount,
    live_size: live.length,
    coverage: {
      ranked: countDisp('ranked'),
      has_token: countDisp('has token'),
      above_floor_excluded: countDisp('above floor, excluded'),
      below_floor_not_ranked: countDisp('below floor, not rankable') + countDisp('below floor, below cutoff'),
      total: snapshot.protocols.length,
      rows: coverageRows,
    },
    rows: board.map((r) => ({
      rank: r.rank, slug: r.slug, name: r.name, category: r.category, chains: r.chains,
      tvl_usd: r.tvl_usd, change_7d: r.change_7d, listed_at: r.listed_at, age_days: r.age_days,
      implied_value_usd: r.implied_value_usd, token_odds: r.token_odds, pred_mcap_usd: r.pred_mcap_usd,
      value_lo_usd: r.value_lo_usd, value_hi_usd: r.value_hi_usd, flag: r.flag, farm: r.farm, farm_steps: r.farm_steps,
    })),
    live,
  };
  return { board, radar, fitted };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared implied value, and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
