// Token Launch Radar — the valuation model.
//
// One sealed DefiLlama snapshot goes in; a ranked board of pre-token protocols comes out.
//
// THE MODEL (every number is computed from the snapshot itself, nothing is fetched):
//
//   1. Calibration. Every protocol that already trades a token (market cap and TVL both
//      recorded, both positive) gives one observation of what the market pays per dollar
//      of TVL: ratio = mcap_usd / tvl_usd. The sealed snapshot holds 128 such protocols.
//   2. Category multiple. Protocols are grouped by DefiLlama category and each group's
//      median ratio is taken (medians, not means: a handful of meme-priced outliers must
//      not drag a whole category). A small category's median is shrunk toward the global
//      median with three phantom observations at the global value, and the result is
//      clamped to [0.02, 3.0]:
//          multiple(cat) = clamp( (n * median(cat) + 3 * median(all)) / (n + 3) )
//      A category with no trading protocol uses the global median.
//   3. Base value. base = tvl_usd * multiple(category).
//   4. Adjustments, each small and stated on the dashboard:
//        growth   1 + clamp(change_7d, -60, +150)% * 0.35   (a hot week is worth up to +52%)
//        age      0.75 + 0.35 * min(age_days, 1825) / 1825   (five years tracked: up to 1.10)
//                 an unknown listing date scores the midpoint, 0.925
//        chains   1 + 0.02 * min(chain_count - 1, 8)         (each extra chain, up to +16%)
//   5. implied_value_usd = max(1, round(base * growth * age * chains)); every factor is
//      rounded to 6 decimals before use, so the dashboard's arithmetic reproduces exactly.
//
// THE BOARD: every protocol on the snapshot's watchlist (40 protocols at or above the
// $50M floor with no token recorded), plus every other pre-token protocol below the floor
// that passes the watchlist's own exclusion rule (not a wrapper category, no version
// suffix or wrapped/staked name, not an exchange house brand): 178 rows on the sealed
// snapshot. Rows rank by implied value, ties broken by slug, so the board is reproducible
// byte for byte: no randomness, no clock, no network.

/** One protocol exactly as the sealed snapshot carries it (ten fields). */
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

/** The sealed snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The model's constants, mirrored into data.js so a reader can re-run the maths. */
export interface RadarConstants {
  shrink_phantoms: number;
  multiple_min: number;
  multiple_max: number;
  growth_weight: number;
  growth_floor_pct: number;
  growth_cap_pct: number;
  age_floor: number;
  age_range: number;
  age_days_cap: number;
  age_unknown: number;
  chain_step: number;
  chain_extra_cap: number;
}

export const CONSTANTS: RadarConstants = {
  shrink_phantoms: 3,
  multiple_min: 0.02,
  multiple_max: 3.0,
  growth_weight: 0.35,
  growth_floor_pct: -60,
  growth_cap_pct: 150,
  age_floor: 0.75,
  age_range: 0.35,
  age_days_cap: 1825,
  age_unknown: 0.925,
  chain_step: 0.02,
  chain_extra_cap: 8,
};

export const MODEL_VERSION = 'compass-2';

/** One ranked row of board.json. */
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
  watchlist: boolean;
  age_days: number | null;
  implied_value_usd: number;
  model: {
    category_multiple: number;
    base_value_usd: number;
    growth_pct: number | null;
    growth_multiplier: number;
    age_multiplier: number;
    chain_multiplier: number;
    chain_count: number;
  };
  farm_steps: string[];
}

/** A category's calibration line, shown on the dashboard's method panel. */
export interface CategoryMultiple {
  category: string;
  tokenised: number;
  median_ratio: number;
  multiple_used: number;
}

/** A trading protocol, kept for the dashboard's calibration strip (never ranked). */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  change_7d: number | null;
  ratio: number;
}

/** Everything data.js carries for the dashboard. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  constants: RadarConstants;
  global_multiple: number;
  counts: {
    protocols: number;
    tokenised: number;
    pre_token: number;
    watchlist: number;
    board: number;
    below_floor: number;
  };
  category_multiples: CategoryMultiple[];
  rows: BoardRow[];
  live: LiveRow[];
}

/** The snapshot failed validation; the message says why. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
const round6 = (n: number): number => Math.round(n * 1e6) / 1e6;
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));
const bySlugAsc = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Whole days from listed_at to the snapshot's as_of date; null when either is unusable. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** The median of a non-empty list, computed on a sorted copy so callers keep their order. */
export function median(values: number[]): number {
  const s = [...values].sort((x, y) => x - y);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** A protocol records no token when all three token fields are empty. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Categories that are wrappers of someone else's token, per the watchlist's own rule. */
const WRAPPER_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
/** House brands of centralised exchanges: their "token" would be the exchange's, not a launch. */
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPER_WORD = /\b(wrapped|staked|staking)\b/i;

/** Why a below-floor protocol is kept off the board, or null when it may be ranked. */
export function exclusionReason(p: SnapshotProtocol): string | null {
  if (!isPreToken(p)) return 'records a token';
  if (p.category !== null && WRAPPER_CATEGORIES.has(p.category)) return 'wrapper category';
  if (VERSION_SUFFIX.test(p.name)) return 'versioned pool of another protocol';
  if (WRAPPER_WORD.test(p.name)) return 'wrapped or staked product';
  if (EXCHANGE_PREFIXES.some((e) => p.name.startsWith(e))) return 'exchange house brand';
  return null;
}

/** The calibration table: one shrunk median multiple per category, plus the global median. */
export function calibrate(protocols: SnapshotProtocol[], c: RadarConstants = CONSTANTS): { global: number; table: CategoryMultiple[] } {
  const ratios = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of protocols) {
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    const r = p.mcap_usd / p.tvl_usd;
    all.push(r);
    const key = p.category ?? 'Uncategorised';
    const list = ratios.get(key);
    if (list === undefined) ratios.set(key, [r]);
    else list.push(r);
  }
  if (all.length === 0) throw new SnapshotError('snapshot holds no trading protocol to calibrate against');
  const global = round6(median(all));
  const table: CategoryMultiple[] = [...ratios.entries()]
    .map(([category, list]) => {
      const med = median(list);
      const shrunk = (list.length * med + c.shrink_phantoms * global) / (list.length + c.shrink_phantoms);
      return { category, tokenised: list.length, median_ratio: round6(med), multiple_used: round6(clamp(shrunk, c.multiple_min, c.multiple_max)) };
    })
    .sort((a, b) => bySlugAsc(a.category, b.category));
  return { global, table };
}

/** The multiple one protocol is scored with: its category's line, or the global median. */
function multipleFor(category: string | null, table: Map<string, CategoryMultiple>, global: number): number {
  if (category === null) return global;
  return table.get(category)?.multiple_used ?? global;
}

/** One protocol's full scoring: the implied value and every factor that produced it. */
export function score(
  p: SnapshotProtocol,
  asOf: string,
  multiple: number,
  c: RadarConstants = CONSTANTS,
): { implied: number; base: number; growthPct: number | null; growthMult: number; ageMult: number; chainMult: number; age: number | null } {
  const age = ageDays(asOf, p.listed_at);
  const growthPct = p.change_7d === null ? null : clamp(p.change_7d, c.growth_floor_pct, c.growth_cap_pct);
  const growthMult = round6(1 + ((growthPct ?? 0) / 100) * c.growth_weight);
  const ageMult = age === null ? c.age_unknown : round6(c.age_floor + (Math.min(age, c.age_days_cap) / c.age_days_cap) * c.age_range);
  const chainMult = round6(1 + c.chain_step * Math.min(Math.max(p.chains.length - 1, 0), c.chain_extra_cap));
  const base = Math.round(p.tvl_usd * multiple);
  const implied = Math.max(1, Math.round(base * growthMult * ageMult * chainMult));
  return { implied, base, growthPct, growthMult, ageMult, chainMult, age };
}

// ---------------------------------------------------------------- farm plans

/** Capital a small farmer is steered to, from the protocol's own TVL. */
function capitalFor(tvl: number): number {
  if (tvl >= 1_000_000_000) return 250;
  if (tvl >= 100_000_000) return 100;
  if (tvl >= 10_000_000) return 50;
  return 25;
}

/** Gas wording for a chain: Ethereum mainnet is the dear case, most chains are not. */
function gasNote(chain: string): string {
  return chain === 'Ethereum'
    ? 'Ethereum gas is the expensive case, roughly $5-15 a transaction at quiet times'
    : `gas on ${chain} is usually a few cents to a dollar a transaction`;
}

/** The core on-chain action for a category, in words a first-time farmer can follow. */
function coreAction(category: string | null, name: string, chain: string, capital: number): string {
  const c = (category ?? '').toLowerCase();
  const pick = (needle: string) => c.includes(needle);
  if (pick('lending') || pick('cdp') || pick('collateral'))
    return `Supply $${capital} of USDC as collateral in ${name} on ${chain}, then borrow a small amount against it and repay once, so the wallet shows both sides of the market`;
  if (pick('dex') || pick('liquidity'))
    return `Swap $${capital} through ${name} on ${chain} in three separate trades, then add what is left as liquidity to its main stable pool`;
  if (pick('perps') || pick('derivative') || pick('options') || pick('synthetic'))
    return `Deposit $${capital} of USDC margin on ${name} and open one small hedged position, then close it after a day so the trade settles in the record`;
  if (pick('bridge') || pick('cross chain'))
    return `Bridge $${capital} of USDC to ${chain} through ${name}, then use the bridged funds in one app on the far side before bridging any remainder back`;
  if (pick('staking') || pick('restak'))
    return `Stake $${capital} of the chain's native staking asset through ${name} on ${chain} and keep the liquid receipt token in the same wallet`;
  if (pick('yield') || pick('farm') || pick('allocator') || pick('curator') || pick('manager'))
    return `Deposit $${capital} into the largest ${name} vault on ${chain} and leave the vault shares untouched in the wallet`;
  if (pick('stablecoin') || pick('algo-stable') || pick('reserve'))
    return `Mint $${capital} of ${name}'s stable asset on ${chain} against USDC collateral and hold the minted asset; do not sell it the same day`;
  if (pick('rwa') || pick('indexes') || pick('index'))
    return `Mint $${capital} of ${name}'s tokenised asset on ${chain} and hold it; these products reward holders far more than traders`;
  if (pick('launchpad'))
    return `Complete $${capital} of participation in one live ${name} sale or staking tier on ${chain} and keep the allocation record in the wallet`;
  if (pick('prediction'))
    return `Fund $${capital} and take one position in a liquid ${name} market, then let it settle rather than selling out early`;
  if (pick('insurance')) return `Buy $${capital} of cover from ${name} for a position you actually hold, and keep the policy to expiry`;
  if (pick('privacy'))
    return `Deposit $${capital} through ${name}'s shielded pool on ${chain}, wait at least a day, then withdraw to the same wallet so the round trip is complete`;
  if (pick('payments') || pick('card'))
    return `Load $${capital} onto ${name} and make two ordinary purchases or transfers so the wallet shows real payment activity`;
  if (pick('nft')) return `Buy one floor listing under $${capital} on ${name} and list it again at the floor, so the wallet holds a completed trade on both sides`;
  if (pick('ai')) return `Pay $${capital} of usage credits inside ${name} on ${chain} and run its core task end to end at least twice`;
  if (pick('chain')) return `Bridge $${capital} to ${name} and use two native apps there in the first week, so the wallet is a real citizen of the chain`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} through its main product page and keep the position open`;
}

/**
 * A protocol's farm plan: six steps built from its own record — category action, chains,
 * TVL-sized capital, age-sized hold. Every step carries a cost or a time so a reader can
 * budget the farm before starting it.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): string[] {
  const chain = p.chains[0] ?? 'its main chain';
  const capital = capitalFor(p.tvl_usd);
  const hold = age === null ? 45 : age < 180 ? 60 : age < 730 ? 45 : 30;
  const steps: string[] = [
    `Start with a fresh wallet funded only with the $${capital} you plan to farm plus gas; keep its seed phrase on paper, never in a screenshot or a cloud note. Setup takes about 10 minutes and costs nothing but the first transfer in.`,
    `${coreAction(p.category, p.name, chain, capital)}. ${gasNote(chain)}. Allow 20 minutes the first time, and never sign a transaction whose amount differs from what the page showed.`,
  ];
  if (p.chains.length > 1) {
    steps.push(
      `Repeat a smaller version, about $${Math.max(10, Math.floor(capital / 4))}, on ${p.chains[1]}: ${p.name} runs on ${p.chains.length} chains, and multi-chain users are the wallets points programs most often weight. One extra session of about 15 minutes.`,
    );
  } else {
    steps.push(
      `Make the position look like a user's, not a farmer's: return on a different day and use one more feature of ${p.name} — a second market, a small top-up of about $${Math.max(10, Math.floor(capital / 5))}, a settings change. About 10 minutes.`,
    );
  }
  steps.push(
    `Once a week, do one small qualifying action — a deposit, a swap, a vote or a claim check — and log the transaction hash. Budget about $2 a week in gas on ${chain} and 10 minutes; consistency across weeks is what snapshots measure.`,
    `Hold the position at least ${hold} days. ${p.name} has been tracked for ${age === null ? 'an unrecorded span' : `${age} days`}, and airdrop snapshots favour wallets present across several of them over wallets that arrived last week. The capital stays locked for the hold; that is the real cost.`,
    `Every Sunday, open ${p.name}'s official points, rewards or governance page from the link inside its own app — never from a search ad — and note your standing in the farm log. If a claim ever opens it will be announced there first; never pay a fee to claim. Ten minutes a week.`,
  );
  return steps;
}

// ---------------------------------------------------------------- the board

/** The board: the watchlist complete, plus every eligible pre-token protocol below the floor. */
export function buildBoard(snapshot: Snapshot, c: RadarConstants = CONSTANTS): { board: BoardRow[]; calibration: { global: number; table: CategoryMultiple[] } } {
  const { global, table } = calibrate(snapshot.protocols, c);
  const byCategory = new Map(table.map((t) => [t.category, t]));
  const watch = new Set(snapshot.watchlist);
  const chosen: SnapshotProtocol[] = [];
  for (const p of snapshot.protocols) {
    if (watch.has(p.slug)) chosen.push(p);
    else if (p.tvl_usd < snapshot.floor_usd && exclusionReason(p) === null) chosen.push(p);
  }
  const scored = chosen.map((p) => ({ p, s: score(p, snapshot.as_of, multipleFor(p.category, byCategory, global), c) }));
  scored.sort((a, b) => b.s.implied - a.s.implied || bySlugAsc(a.p.slug, b.p.slug));
  const board = scored.map(({ p, s }, i) => ({
    rank: i + 1,
    slug: p.slug,
    name: p.name,
    category: p.category,
    chains: p.chains,
    tvl_usd: p.tvl_usd,
    change_7d: p.change_7d,
    mcap_usd: p.mcap_usd,
    listed_at: p.listed_at,
    gecko_id: p.gecko_id,
    symbol: p.symbol,
    token_status: 'pre-token' as const,
    watchlist: watch.has(p.slug),
    age_days: s.age,
    implied_value_usd: s.implied,
    model: {
      category_multiple: multipleFor(p.category, byCategory, global),
      base_value_usd: s.base,
      growth_pct: s.growthPct,
      growth_multiplier: s.growthMult,
      age_multiplier: s.ageMult,
      chain_multiplier: s.chainMult,
      chain_count: p.chains.length,
    },
    farm_steps: farmSteps(p, s.age),
  }));
  return { board, calibration: { global, table } };
}

/** The trading protocols the dashboard shows as calibration evidence, largest first. */
export function liveRows(snapshot: Snapshot, limit = 24): LiveRow[] {
  return snapshot.protocols
    .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd!,
      change_7d: p.change_7d,
      ratio: round6(p.mcap_usd! / p.tvl_usd),
    }))
    .sort((a, b) => b.mcap_usd - a.mcap_usd || bySlugAsc(a.slug, b.slug))
    .slice(0, limit);
}

/** Board plus calibration: everything data.js carries. */
export function buildRadar(snapshot: Snapshot, c: RadarConstants = CONSTANTS): RadarData {
  const { board, calibration } = buildBoard(snapshot, c);
  return {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    constants: c,
    global_multiple: calibration.global,
    counts: {
      protocols: snapshot.protocols.length,
      tokenised: snapshot.protocols.filter((p) => p.mcap_usd !== null).length,
      pre_token: snapshot.protocols.filter(isPreToken).length,
      watchlist: snapshot.watchlist.length,
      board: board.length,
      below_floor: board.filter((r) => !r.watchlist).length,
    },
    category_multiples: calibration.table,
    rows: board,
    live: liveRows(snapshot),
  };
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
  if (typeof o.source !== 'string' || o.source.length === 0) throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || num(p.tvl_usd) === null) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: str(p.category),
      chains: Array.isArray(p.chains) ? p.chains.filter((x): x is string => typeof x === 'string') : [],
      tvl_usd: p.tvl_usd as number,
      change_7d: num(p.change_7d),
      mcap_usd: num(p.mcap_usd),
      listed_at: str(p.listed_at),
      gecko_id: str(p.gecko_id),
      symbol: str(p.symbol),
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

/** Why a board fails the gate's shape, or null: coverage, ranks, order, spread, steps, values. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `the board holds ${board.length} rows, outside 100..4000`;
  const slugs = new Set(board.map((r) => r.slug));
  if (slugs.size !== board.length) return 'the board lists a slug twice';
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  for (let i = 0; i < board.length; i++) {
    const r = board[i]!;
    if (r.rank !== i + 1) return `row ${i + 1} carries rank ${r.rank}`;
    if (i > 0 && r.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
  }
  if (board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) return 'every row shares one implied value: the board ranks nothing';
  return null;
}

/** data.js: the dashboard's whole dataset as one script — no fetch, no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
