import {
  GROUPS,
  SECTORS,
  SM_INDICES,
  STOCK_LIST,
  STOCK_MAP,
  YAHOO_INDICES,
  marketStatus,
  membersForSector,
  sectorForStock,
  sessionMinute,
  istDateStr,
  type SectorDef,
} from "./universe.ts";
import { readSmc, type Candle, type DailyLevels, type SmcRead } from "./smc.ts";
import { getMarketNews, getSectorNews, getStockNews, type NewsItem } from "./news.ts";
import fs from "fs";
import path from "path";
import { brokerManager } from "../server/brokers/brokerManager.ts";
import { upstoxRateLimiter } from "../server/brokers/upstoxAdapter.ts";
import { getUpstoxCacheRoot, readUpstoxCachedSeries } from "../server/brokers/upstoxCache.ts";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// Reference NSE price anchors (INR) used as instant baseline until live Yahoo quotes arrive
const BASE_PRICES: Record<string, number> = {
  NIFTY: 24480, BANKNIFTY: 52340, SENSEX: 80420,
  RELIANCE: 1298, ONGC: 256, IOC: 142, BPCL: 304, GAIL: 198, NTPC: 368, POWERGRID: 318, TATAPOWER: 418, ADANIPOWER: 545, COALINDIA: 415,
  HDFCBANK: 1748, ICICIBANK: 1296, AXISBANK: 1168, KOTAKBANK: 1842, INDUSINDBK: 1024, FEDERALBNK: 204, IDFCFIRSTB: 66, AUBANK: 618,
  SBIN: 842, BANKBARODA: 246, PNB: 104, CANBK: 102, UNIONBANK: 124, INDIANB: 548,
  BAJFINANCE: 7120, BAJAJFINSV: 1685, SHRIRAMFIN: 3120, JIOFIN: 326, CHOLAFIN: 1342, PFC: 468, RECLTD: 518, SBILIFE: 1580, HDFCLIFE: 678, ICICIGI: 1945, LICI: 912,
  BSE: 4860, CDSL: 1540, MCX: 6120, HDFCAMC: 4280, ANGELONE: 2840, CAMS: 4460,
  TCS: 4145, INFY: 1895, HCLTECH: 1842, WIPRO: 294, TECHM: 1698, LTIM: 5940, PERSISTENT: 5820, COFORGE: 8240,
  MARUTI: 11480, "M&M": 3045, TATAMOTORS: 812, "BAJAJ-AUTO": 9180, EICHERMOT: 4890, HEROMOTOCO: 4640, TVSMOTOR: 2485, MOTHERSON: 164, BHARATFORG: 1348,
  SUNPHARMA: 1812, CIPLA: 1524, DRREDDY: 1248, DIVISLAB: 5920, LUPIN: 2140, AUROPHARMA: 1290, ZYDUSLIFE: 985, TORNTPHARM: 3340,
  APOLLOHOSP: 6980, MAXHEALTH: 1045, FORTIS: 642, LALPATHLAB: 3040, SYNGENE: 865,
  HINDUNILVR: 2480, ITC: 474, NESTLEIND: 2295, BRITANNIA: 5040, TATACONSUM: 965, GODREJCP: 1215, DABUR: 528, MARICO: 638, VBL: 612,
  TATASTEEL: 148, JSWSTEEL: 968, HINDALCO: 662, VEDL: 468, JINDALSTEL: 942, NMDC: 234, NATIONALUM: 248,
  ULTRACEMCO: 11420, GRASIM: 2640, AMBUJACEM: 548, SHREECEM: 25800, ACC: 2180,
  LT: 3640, SIEMENS: 7240, ABB: 7420, CUMMINSIND: 3480, BHEL: 242, CGPOWER: 745, ADANIPORTS: 1265,
  HAL: 4380, BEL: 308, MAZDOCK: 4620, BDL: 1145, COCHINSHIP: 1520, SOLARINDS: 10480,
  TITAN: 3340, ASIANPAINT: 2465, HAVELLS: 1695, DIXON: 15840, VOLTAS: 1745, POLYCAB: 6980, TRENT: 6840,
  DLF: 825, GODREJPROP: 2840, MACROTECH: 1295, OBEROIRLTY: 2045, PRESTIGE: 1685,
  PIDILITIND: 3085, SRF: 2340, PIIND: 4120, UPL: 548, DEEPAKNTR: 2680, TATACHEM: 1065,
  INDIGO: 4320, INDHOTEL: 785, IRCTC: 824, JUBLFOOD: 648, GMRAIRPORT: 82,
  ZEEL: 132, SUNTV: 745, PVRINOX: 1460, NETWORK18: 74,
  BHARTIARTL: 1645, INDUSTOWER: 348, TATACOMM: 1785, IDEA: 8.4, ETERNAL: 274, NAUKRI: 8140, PAYTM: 895, POLICYBZR: 1840, CONCOR: 812,
};

export interface SparkEntry {
  sym: string;
  ltp: number;
  prev: number;
  open: number;
  high: number;
  low: number;
  time: number;
  timestamps: number[];
  opens?: number[];
  highs?: number[];
  lows?: number[];
  closes: number[];
  volumes?: number[];
  volume?: number;
  vwap?: number;
  live?: boolean;
  source?: "yahoo" | "upstox_readonly" | "seed";
  sessionDate?: string;
  hasFullIntraday?: boolean;
  totalBuyQty?: number;
  totalSellQty?: number;
  oi?: number;
  prevOi?: number;
  upperCircuit?: number;
  lowerCircuit?: number;
  futuresLtp?: number;
  futuresBasisPct?: number;
  futuresOi?: number;
  prevFuturesOi?: number;
  oiChangePct?: number;
  bid1?: number;
  ask1?: number;
  spreadPct?: number;
  depthImbalanceEma?: number;
}

export interface DailySeries {
  dates: string[];
  candles: Candle[];
  close: number[];
  high: number[];
  low: number[];
  open: number[];
  volume: number[];
  live?: boolean;
  source?: "yahoo" | "upstox_readonly" | "seed";
}

export interface LiveStockRow {
  sym: string;
  name: string;
  sector: string;
  ltp: number;
  prev: number;
  open: number;
  high: number;
  low: number;
  pct: number;
  from_open: number;
  disp: number;
  path: [number, number][];
  bars: [number, number, number, number][];
  value_cr: number;
  ffmc: number;
  volume: number;
  vwap?: number;
  pdh?: number;
  pdl?: number;
  liq: string[];
  trail: number | null;
  rank: number;
  side: "bull" | "bear";
  read: {
    struct: { type: string; dir: string; time: string } | null;
    ob: any;
    fvg: any;
    ev: [number, number][];
  } | null;
}

export interface LiveIndexRow {
  sym: string;
  ltp: number;
  prev: number;
  open: number;
  pct: number;
  from_open: number;
  delay: number;
  expiry: string;
  path: [number, number][];
  bars: [number, number, number, number][];
  read: {
    struct: { type: string; dir: string; time: string } | null;
    ob: any;
    fvg: any;
    liq: any;
    ev: [number, number][];
  } | null;
}

export type SessionPhase = "closed_eod" | "preopen" | "live";

export function computeSessionPhase(nowSec = Math.floor(Date.now() / 1000)): SessionPhase {
  const d = new Date((nowSec + 19800) * 1000);
  const dow = d.getUTCDay();
  if (dow === 0 || dow === 6) return "closed_eod";
  const mins = d.getUTCHours() * 60 + d.getUTCMinutes();
  if (mins >= 555 && mins <= 930) return "live";     // 09:15 - 15:30 IST
  if (mins >= 540 && mins < 555) return "preopen";   // 09:00 - 09:14 IST
  return "closed_eod";
}

function latestWeekdayOnOrBefore(nowSec = Math.floor(Date.now() / 1000)): string {
  const ist = new Date((nowSec + 19800) * 1000);
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  // Before 09:15 IST on a weekday, the last completed session is the previous weekday
  if (ist.getUTCDay() >= 1 && ist.getUTCDay() <= 5 && mins < 555) {
    ist.setUTCDate(ist.getUTCDate() - 1);
  }
  while (ist.getUTCDay() === 0 || ist.getUTCDay() === 6) {
    ist.setUTCDate(ist.getUTCDate() - 1);
  }
  return ist.toISOString().slice(0, 10);
}

export function formatShortSessionDate(dateKey: string): string {
  try {
    const dt = new Date(`${dateKey}T06:00:00Z`);
    return dt.toLocaleDateString("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "2-digit",
      month: "short",
    });
  } catch {
    return dateKey;
  }
}

export const MARKET_STATE = {
  spark: new Map<string, SparkEntry>(),
  daily: new Map<string, DailySeries>(),
  dailyLevels: new Map<string, DailyLevels>(),
  stocks: new Map<string, LiveStockRow>(),
  smIndices: {} as Record<string, LiveIndexRow>,
  sectorIndices: new Map<string, { last: number; pct: number; prev: number; open: number; live: boolean; path: [number, number][] }>(),
  snaps: [] as { m: number; nifty: number; sec: Record<string, number> }[],
  time: new Date().toISOString(),
  activeSessionDate: latestWeekdayOnOrBefore(),
  sessionPhase: computeSessionPhase(),
  errors: 0,
  ready: false,
  progress: "",
  yahooCooldownUntil: 0,
};

let eodArchiveHook: ((dateKey: string) => void) | null = null;
export function registerEodArchiveHook(fn: (dateKey: string) => void): void {
  eodArchiveHook = fn;
}

function r2(x: number | null | undefined): number | null {
  if (x == null || !Number.isFinite(x)) return null;
  return Math.round(x * 100) / 100;
}

function median(arr: number[]): number | null {
  const v = arr.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function makeRng(seed: number) {
  let x = seed || 123456789;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return ((x >>> 0) % 100000) / 100000;
  };
}

function nextExpiry(sym: string): string {
  const targetDay = sym === "SENSEX" ? 2 : 4;
  const d = new Date(Date.now() + 19800 * 1000);
  const diff = (targetDay - d.getUTCDay() + 7) % 7;
  d.setUTCDate(d.getUTCDate() + diff);
  return d.toISOString().slice(0, 10);
}

// ==================== DETERMINISTIC BASELINE SEEDER ====================

function generateSeedDaily(sym: string, basePrice: number, days = 420): DailySeries {
  const rng = makeRng(hashStr(sym + "_daily_v2"));
  const sec = sectorForStock(sym);
  // Give sectors coherent relative trends so Sector Map & Swing Lab have realistic leadership
  const secBiasMap: Record<string, number> = {
    Defence: 0.0011, "Cap Markets": 0.0010, Healthcare: 0.0008, Pharma: 0.0007,
    "Cons Durables": 0.0007, Auto: 0.0006, Telecom: 0.0008, IT: 0.0004,
    Bank: 0.0005, "PSU Bank": 0.0004, "Fin Services": 0.0006, Infra: 0.0007,
    Energy: 0.0003, Metal: 0.0004, Realty: 0.0006, Cement: 0.0003,
    Tourism: 0.0006, FMCG: 0.0001, Chemicals: 0.0001, Media: -0.0003,
  };
  const drift = (sec ? secBiasMap[sec.name] ?? 0.0004 : 0.00045) + (rng() - 0.48) * 0.0006;
  const vol = sym.startsWith("IDX:") || sym === "NIFTY" || sym === "BANKNIFTY" || sym === "SENSEX" ? 0.0095 : 0.0175;

  const tradingDates: number[] = [];
  const cursor = new Date();
  cursor.setUTCHours(9, 45, 0, 0); // 15:15 IST close
  while (tradingDates.length < days) {
    const dow = cursor.getUTCDay();
    if (dow !== 0 && dow !== 6) {
      tradingDates.push(Math.floor(cursor.getTime() / 1000));
    }
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  tradingDates.reverse();

  // Walk backwards from basePrice so latest close aligns closely with basePrice
  const closes = new Array<number>(days);
  closes[days - 1] = basePrice;
  for (let i = days - 2; i >= 0; i--) {
    const z = (rng() + rng() + rng() - 1.5) * 1.15;
    const ret = drift + z * vol;
    closes[i] = Math.max(2, closes[i + 1] / (1 + ret));
  }

  // Create tightening bases near highs on a subset of strong stocks so Swing Lab radar has live forming/triggered setups
  const makeVcp = hashStr(sym) % 9 === 0 && !sym.startsWith("IDX:");
  if (makeVcp && days > 40) {
    const peak = Math.max(...closes.slice(-240));
    const targetBase = peak * 0.975;
    for (let i = days - 12; i < days; i++) {
      const k = (i - (days - 12)) / 11;
      closes[i] = closes[days - 13] * (1 - k) + targetBase * k * (1 + (rng() - 0.5) * 0.008);
    }
    if (hashStr(sym) % 18 === 0) {
      // Triggered breakout on the last day
      closes[days - 1] = peak * 1.008;
    }
  }

  const baseVol = Math.round(((STOCK_MAP[sym]?.mcap || 50000e7) / 1e7) * 35000 / Math.max(basePrice, 10));
  const candles: Candle[] = tradingDates.map((t, i) => {
    const c = closes[i];
    const prevC = i > 0 ? closes[i - 1] : c;
    const gap = (rng() - 0.5) * vol * 0.45;
    const o = i === 0 ? c * (1 - gap) : prevC * (1 + gap);
    const wickScale = makeVcp && i >= days - 11 && i < days - 1 ? 0.35 : 1.0;
    const hi = Math.max(o, c) * (1 + rng() * vol * 0.75 * wickScale);
    const lo = Math.min(o, c) * (1 - rng() * vol * 0.75 * wickScale);
    const volSpike = makeVcp && i === days - 1 ? 2.1 : 0.65 + rng() * 0.9;
    return {
      time: t,
      open: r2(o)!,
      high: r2(hi)!,
      low: r2(lo)!,
      close: r2(c)!,
      volume: Math.max(1000, Math.round(baseVol * volSpike)),
    };
  });

  return {
    dates: candles.map((c) => istDateStr(c.time)),
    candles,
    open: candles.map((c) => c.open),
    high: candles.map((c) => c.high),
    low: candles.map((c) => c.low),
    close: candles.map((c) => c.close),
    volume: candles.map((c) => c.volume),
    live: false,
  };
}

function generateSeedSpark(ySym: string, symKey: string, basePrice: number, secBiasPct: number): SparkEntry {
  const sessionDate = MARKET_STATE.activeSessionDate;
  const rng = makeRng(hashStr(symKey + "_intraday_" + sessionDate));
  const nowSec = Math.floor(Date.now() / 1000);
  // Session start 09:15 IST for activeSessionDate
  const startUtc = Math.floor(Date.parse(`${sessionDate}T03:45:00Z`) / 1000);
  const elapsedMin =
    MARKET_STATE.sessionPhase === "live"
      ? Math.max(15, Math.min(375, sessionMinute(nowSec)))
      : 375;

  const prev = basePrice;
  const gapPct = (rng() - 0.48) * 0.7 + secBiasPct * 0.25;
  const open = prev * (1 + gapPct / 100);
  const targetFoPct = secBiasPct * 0.65 + (rng() + rng() - 1) * 2.6;

  const timestamps: number[] = [];
  const closes: number[] = [];
  let px = open;
  const stepDrift = targetFoPct / 100 / elapsedMin;
  const stepVol = (ySym.startsWith("^") ? 0.00055 : 0.00115);

  for (let m = 0; m <= elapsedMin; m++) {
    timestamps.push(startUtc + m * 60);
    if (m > 0) {
      const shock = (rng() + rng() - 1) * stepVol;
      px = Math.max(1, px * (1 + stepDrift + shock));
    }
    closes.push(r2(px)!);
  }

  const ltp = closes[closes.length - 1];
  return {
    sym: ySym,
    ltp,
    prev: r2(prev)!,
    open: r2(open)!,
    high: Math.max(...closes),
    low: Math.min(...closes),
    time: timestamps[timestamps.length - 1],
    timestamps,
    closes,
    live: false,
    source: "seed",
    sessionDate,
    hasFullIntraday: true,
  };
}

function generateSeedIntradayCandles(sym: string, tf: string): Candle[] {
  const secMap: Record<string, number> = { "1m": 60, "5m": 300, "15m": 900, "60m": 3600 };
  const barSec = secMap[tf] || 300;
  const countMap: Record<string, number> = { "1m": 260, "5m": 220, "15m": 180, "60m": 150 };
  const count = countMap[tf] || 200;
  const live = MARKET_STATE.stocks.get(sym) || MARKET_STATE.smIndices[sym];
  const anchor = live?.ltp || BASE_PRICES[sym] || 1000;
  const rng = makeRng(hashStr(`${sym}_${tf}_candles`));
  const vol = (SM_INDICES[sym] ? 0.0014 : 0.0024) * Math.sqrt(barSec / 300);

  // Build timestamps across recent market sessions (09:15 - 15:30 IST)
  const times: number[] = [];
  const nowSec = Math.floor(Date.now() / 1000);
  let t = Math.floor(nowSec / barSec) * barSec;
  while (times.length < count) {
    const m = sessionMinute(t);
    const dow = new Date((t + 19800) * 1000).getUTCDay();
    if (dow !== 0 && dow !== 6 && m >= 0 && m <= 375) {
      times.push(t);
    }
    t -= barSec;
  }
  times.reverse();

  const closes = new Array<number>(count);
  closes[count - 1] = anchor;
  for (let i = count - 2; i >= 0; i--) {
    const wave = Math.sin(i / 14) * vol * 0.45;
    const z = (rng() + rng() - 1) * vol;
    closes[i] = Math.max(1, closes[i + 1] / (1 + wave + z));
  }

  return times.map((ts, i) => {
    const c = closes[i];
    const o = i > 0 ? closes[i - 1] : c * (1 - (rng() - 0.5) * vol);
    const hi = Math.max(o, c) * (1 + rng() * vol * 0.9);
    const lo = Math.min(o, c) * (1 - rng() * vol * 0.9);
    return {
      time: ts,
      open: r2(o)!,
      high: r2(hi)!,
      low: r2(lo)!,
      close: r2(c)!,
      volume: SM_INDICES[sym] ? 0 : Math.round(15000 + rng() * 85000),
    };
  });
}

export function seedInitialMarket(): void {
  if (MARKET_STATE.ready) return;

  // Give each sector a distinct realistic intraday rotation bias
  const daySeed = makeRng(hashStr("sector_day_" + istDateStr(Math.floor(Date.now() / 1000))));
  const secDayBias: Record<string, number> = {};
  for (const sec of SECTORS) {
    secDayBias[sec.name] = (daySeed() - 0.45) * 3.4;
  }

  // 1. Seed daily history + spark for major indices
  const niftyDaily = generateSeedDaily("IDX:NIFTY 50", BASE_PRICES.NIFTY, 900);
  saveDailySeries("IDX:NIFTY 50", niftyDaily.candles, false);
  const bankDaily = generateSeedDaily("IDX:NIFTY BANK", BASE_PRICES.BANKNIFTY, 420);
  saveDailySeries("IDX:NIFTY BANK", bankDaily.candles, false);
  const sensexDaily = generateSeedDaily("IDX:SENSEX", BASE_PRICES.SENSEX, 420);
  saveDailySeries("IDX:SENSEX", sensexDaily.candles, false);

  MARKET_STATE.spark.set("^NSEI", generateSeedSpark("^NSEI", "NIFTY", BASE_PRICES.NIFTY, 0.35));
  MARKET_STATE.spark.set("^NSEBANK", generateSeedSpark("^NSEBANK", "BANKNIFTY", BASE_PRICES.BANKNIFTY, 0.55));
  MARKET_STATE.spark.set("^BSESN", generateSeedSpark("^BSESN", "SENSEX", BASE_PRICES.SENSEX, 0.30));

  for (const sec of SECTORS) {
    const ySym = YAHOO_INDICES[sec.index];
    const baseIx = 12000 + (hashStr(sec.name) % 32000);
    const d = generateSeedDaily(`IDX:${sec.index}`, baseIx, 260);
    saveDailySeries(`IDX:${sec.index}`, d.candles, false);
    if (ySym && !MARKET_STATE.spark.has(ySym)) {
      MARKET_STATE.spark.set(ySym, generateSeedSpark(ySym, sec.index, baseIx, secDayBias[sec.name]));
    }
  }

  // 2. Seed all stocks
  for (const meta of STOCK_LIST) {
    const basePx = BASE_PRICES[meta.sym] || 500 + (hashStr(meta.sym) % 2500);
    const sec = sectorForStock(meta.sym);
    const bias = sec ? secDayBias[sec.name] : 0.1;
    const d = generateSeedDaily(meta.sym, basePx, 420);
    saveDailySeries(meta.sym, d.candles, false);
    MARKET_STATE.spark.set(`${meta.sym}.NS`, generateSeedSpark(`${meta.sym}.NS`, meta.sym, basePx, bias));
  }

  recomputeSnapshots();
}

// ==================== POLITE YAHOO CLIENT ====================

export async function fetchYahooJson(url: string, timeoutMs = 8000): Promise<any> {
  if (Date.now() < MARKET_STATE.yahooCooldownUntil) {
    throw new Error("Yahoo rate-limit cooldown");
  }
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.status === 429) {
    MARKET_STATE.yahooCooldownUntil = Date.now() + 180_000;
    throw new Error("Yahoo HTTP 429");
  }
  if (!res.ok) throw new Error(`Yahoo HTTP ${res.status}`);
  return res.json();
}

export async function fetchSparkBatch(yahooSyms: string[]): Promise<Map<string, SparkEntry>> {
  const out = new Map<string, SparkEntry>();
  if (!yahooSyms.length) return out;
  const url = `https://query2.finance.yahoo.com/v7/finance/spark?symbols=${encodeURIComponent(yahooSyms.join(","))}&range=1d&interval=1m`;
  const data = await fetchYahooJson(url, 8000);
  const results = data?.spark?.result || [];
  for (const res of results) {
    const r = res?.response?.[0];
    if (!r) continue;
    const meta = r.meta || {};
    const rawTs: number[] = r.timestamp || [];
    const rawCl: (number | null)[] = r.indicators?.quote?.[0]?.close || [];
    const timestamps: number[] = [];
    const closes: number[] = [];
    for (let i = 0; i < rawTs.length; i++) {
      const c = rawCl[i];
      if (c != null && Number.isFinite(c) && c > 0) {
        timestamps.push(rawTs[i]);
        closes.push(c);
      }
    }
    const ltp = meta.regularMarketPrice || (closes.length ? closes[closes.length - 1] : 0);
    const prev = meta.chartPreviousClose || meta.previousClose || (closes.length ? closes[0] : ltp);
    const open = closes.length ? closes[0] : ltp;
    if (!ltp || !prev) continue;
    out.set(res.symbol, {
      sym: res.symbol,
      ltp,
      prev,
      open,
      high: closes.length ? Math.max(...closes, ltp) : ltp,
      low: closes.length ? Math.min(...closes, ltp) : ltp,
      time: meta.regularMarketTime || Math.floor(Date.now() / 1000),
      timestamps,
      closes,
      live: true,
      source: "yahoo",
    });
  }
  return out;
}

const CHART_CACHE = new Map<string, { ts: number; data: any }>();

export function clearChartCache(): void {
  CHART_CACHE.clear();
}

export async function fetchChartCandles(
  symRaw: string,
  tf: string
): Promise<{
  sym: string;
  tf: string;
  ltp: number;
  prev: number;
  time: number;
  candles: Candle[];
  read: SmcRead | null;
  source?: "yahoo" | "upstox_readonly" | "seed";
}> {
  const sym = symRaw.toUpperCase();
  const validTf = ["1m", "5m", "15m", "60m", "1d", "1w", "1M"].includes(tf) ? tf : "5m";
  const effectiveProvider = brokerManager.getEffectiveProvider();
  const cacheKey = `${effectiveProvider}|${sym}|${validTf}`;
  const hit = CHART_CACHE.get(cacheKey);
  const ttlMs =
    effectiveProvider === "upstox_readonly"
      ? validTf === "1d" || validTf === "1w" || validTf === "1M"
        ? 3_600_000
        : validTf === "60m"
          ? 900_000
          : 240_000
      : validTf === "1d"
        ? 300_000
        : 30_000;
  if (hit && Date.now() - hit.ts < ttlMs) {
    return hit.data;
  }

  // Primary Upstox Read-Only path (strictly isolated source='upstox_readonly', local cache + delta v3)
  if (effectiveProvider === "upstox_readonly") {
    const upRes = await brokerManager.fetchCandles(sym, validTf);
    if (upRes && upRes.candles.length > 5) {
      if (validTf === "1d") {
        saveDailySeries(sym, upRes.candles, true, "upstox_readonly");
      }
      const dly = MARKET_STATE.dailyLevels.get(sym) || null;
      const rd =
        upRes.candles.length >= 25
          ? readSmc(upRes.candles, validTf === "1m" || validTf === "5m" ? 2 : 3, dly)
          : null;
      const live = MARKET_STATE.stocks.get(sym) || MARKET_STATE.smIndices[sym];
      const lastBar = upRes.candles[upRes.candles.length - 1];
      const prevBar = upRes.candles.length > 1 ? upRes.candles[upRes.candles.length - 2] : lastBar;
      const out = {
        sym,
        tf: validTf,
        ltp: live?.ltp ?? lastBar.close,
        prev: live?.prev ?? prevBar.close,
        time: lastBar.time,
        candles: upRes.candles,
        read: rd,
        source: "upstox_readonly" as const,
      };
      CHART_CACHE.set(cacheKey, { ts: Date.now(), data: out });
      return out;
    }
  }

  const yahooTf = validTf === "1w" ? "1wk" : validTf === "1M" ? "1mo" : validTf;
  const rngMap: Record<string, string> = {
    "1m": "5d",
    "5m": "1mo",
    "15m": "60d",
    "60m": "2y",
    "1d": "5y",
    "1wk": "5y",
    "1mo": "10y",
  };
  const ySym = SM_INDICES[sym] || (sym.startsWith("^") ? sym : `${sym}.NS`);

  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ySym)}?interval=${yahooTf}&range=${rngMap[yahooTf] || "1mo"}`;
    const json = await fetchYahooJson(url, 8000);
    const res = json?.chart?.result?.[0];
    if (res) {
      const meta = res.meta || {};
      const ts: number[] = res.timestamp || [];
      const q = res.indicators?.quote?.[0] || {};
      const candles: Candle[] = [];
      for (let i = 0; i < ts.length; i++) {
        const o = q.open?.[i];
        const h = q.high?.[i];
        const l = q.low?.[i];
        const c = q.close?.[i];
        if (o == null || h == null || l == null || c == null) continue;
        if (!Number.isFinite(o) || !Number.isFinite(c)) continue;
        candles.push({
          time: ts[i],
          open: r2(o)!,
          high: r2(h)!,
          low: r2(l)!,
          close: r2(c)!,
          volume: Number.isFinite(q.volume?.[i]) ? q.volume[i] : 0,
        });
      }
      if (candles.length > 10) {
        if (validTf === "1d") saveDailySeries(sym, candles, true, "yahoo");
        const dly = MARKET_STATE.dailyLevels.get(sym) || null;
        const rd = candles.length >= 25 ? readSmc(candles, validTf === "1m" || validTf === "5m" ? 2 : 3, dly) : null;
        const lastClose = candles[candles.length - 1].close;
        const out = {
          sym,
          tf: validTf,
          ltp: meta.regularMarketPrice ?? lastClose,
          prev: meta.chartPreviousClose ?? meta.previousClose ?? lastClose,
          time: meta.regularMarketTime ?? Math.floor(Date.now() / 1000),
          candles,
          read: rd,
          source: "yahoo" as const,
        };
        CHART_CACHE.set(cacheKey, { ts: Date.now(), data: out });
        return out;
      }
    }
  } catch {
    // Fallback cleanly to seeded / cached candles when Yahoo throttles
  }

  // Fallback path (instant, complete candles + SMC layers)
  let candles: Candle[];
  if (validTf === "1d") {
    const existing = MARKET_STATE.daily.get(sym) || MARKET_STATE.daily.get(`IDX:${sym === "NIFTY" ? "NIFTY 50" : sym === "BANKNIFTY" ? "NIFTY BANK" : sym}`);
    candles = existing ? existing.candles : generateSeedDaily(sym, BASE_PRICES[sym] || 1000, 420).candles;
  } else {
    candles = generateSeedIntradayCandles(sym, validTf);
  }
  const dly = MARKET_STATE.dailyLevels.get(sym) || null;
  const rd = candles.length >= 25 ? readSmc(candles, validTf === "1m" || validTf === "5m" ? 2 : 3, dly) : null;
  const live = MARKET_STATE.stocks.get(sym) || MARKET_STATE.smIndices[sym];
  const lastClose = candles.length ? candles[candles.length - 1].close : BASE_PRICES[sym] || 1000;
  const out = {
    sym,
    tf: validTf,
    ltp: live?.ltp ?? lastClose,
    prev: live?.prev ?? (candles.length > 1 ? candles[candles.length - 2].close : lastClose),
    time: Math.floor(Date.now() / 1000),
    candles,
    read: rd,
  };
  CHART_CACHE.set(cacheKey, { ts: Date.now(), data: out });
  return out;
}

/**
 * Computes prior-session daily levels (PDH, PDL, PDC, 20-day avg range) strictly from trading days
 * prior to `sessionDate` so today's own candle never corrupts PDH/PDL/PDC.
 */
function computeDailyLevelsForSession(series: DailySeries, sessionDate: string): DailyLevels | null {
  if (!series || series.candles.length < 2) return null;
  let prevIdx = series.dates.length - 1;
  // Find the last trading date strictly earlier than sessionDate
  while (prevIdx >= 0 && series.dates[prevIdx] >= sessionDate) {
    prevIdx--;
  }
  if (prevIdx < 0) prevIdx = Math.max(0, series.candles.length - 2);
  const prev = series.candles[prevIdx];
  const recentStart = Math.max(0, prevIdx - 19);
  const recent = series.candles.slice(recentStart, prevIdx + 1);
  const avgRng = recent.length
    ? recent.reduce((acc, c) => acc + ((c.high - c.low) / Math.max(c.close, 1)) * 100, 0) / recent.length
    : 2.1;
  return {
    pdh: prev.high,
    pdl: prev.low,
    pdc: prev.close,
    range: Math.max(0.8, avgRng),
  };
}

/**
 * Authoritative previous-close resolution (Fix 1):
 * Always prefers the trading day strictly prior to `sessionDate` from MARKET_STATE.daily.
 * Never overwrites a valid daily-derived prev with an EOD-settled ohlc.close === last_price.
 */
export function resolvePrevClose(
  dailyKey: string,
  sessionDate: string,
  quotePrev?: number | null,
  quotePrevValid = false,
  ltp?: number | null,
  existingPrev?: number | null
): number {
  // Only trust REAL exchange daily series (Upstox or Yahoo), never synthetic seed BASE_PRICES!
  const daily = MARKET_STATE.daily.get(dailyKey);
  if (daily && daily.live && daily.source !== "seed" && daily.candles.length >= 2) {
    const idx = daily.dates.indexOf(sessionDate);
    if (idx > 0) {
      const c = daily.close[idx - 1];
      if (Number.isFinite(c) && c > 0) return c;
    } else {
      // Find last trading date strictly before sessionDate
      for (let i = daily.dates.length - 1; i >= 0; i--) {
        if (daily.dates[i] < sessionDate && Number.isFinite(daily.close[i]) && daily.close[i] > 0) {
          return daily.close[i];
        }
      }
      const fallbackPrev = daily.close[daily.close.length - 2];
      if (Number.isFinite(fallbackPrev) && fallbackPrev > 0) return fallbackPrev;
    }
  }

  const hasValidQuotePrev =
    quotePrevValid &&
    quotePrev != null &&
    Number.isFinite(quotePrev) &&
    quotePrev > 0 &&
    (ltp == null || Math.abs(quotePrev - ltp) > 1e-6);

  if (hasValidQuotePrev) return quotePrev!;

  if (
    existingPrev != null &&
    Number.isFinite(existingPrev) &&
    existingPrev > 0 &&
    (ltp == null || Math.abs(existingPrev - ltp) > 1e-6)
  ) {
    return existingPrev;
  }

  if (quotePrev != null && Number.isFinite(quotePrev) && quotePrev > 0) return quotePrev;
  return ltp && ltp > 0 ? ltp : 100;
}

export function saveDailySeries(
  key: string,
  candles: Candle[],
  isLive = true,
  source: "yahoo" | "upstox_readonly" | "seed" = isLive ? "yahoo" : "seed"
): DailySeries {
  const byDate = new Map<string, Candle>();
  for (const c of candles) {
    byDate.set(istDateStr(c.time), c);
  }
  const dedup = Array.from(byDate.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([, c]) => c);
  const dates = dedup.map((c) => istDateStr(c.time));
  const series: DailySeries = {
    dates,
    candles: dedup,
    open: dedup.map((c) => c.open),
    high: dedup.map((c) => c.high),
    low: dedup.map((c) => c.low),
    close: dedup.map((c) => c.close),
    volume: dedup.map((c) => c.volume),
    live: isLive,
    source,
  };
  MARKET_STATE.daily.set(key, series);
  const lvl = computeDailyLevelsForSession(series, MARKET_STATE.activeSessionDate);
  if (lvl) {
    MARKET_STATE.dailyLevels.set(key, lvl);
  }
  return series;
}

export async function ensureDaily(key: string, yahooSym: string, range = "1y"): Promise<DailySeries | null> {
  const existing = MARKET_STATE.daily.get(key);
  const effectiveProvider = brokerManager.getEffectiveProvider();

  if (effectiveProvider === "upstox_readonly") {
    if (
      existing &&
      existing.live &&
      existing.source === "upstox_readonly" &&
      (range !== "5y" || existing.candles.length > 350)
    ) {
      return existing;
    }
    const lookbackDays = range === "5y" ? 1825 : 420;
    const upRes = await brokerManager.fetchCandles(key, "1d", lookbackDays);
    if (upRes && upRes.candles.length > 10) {
      return saveDailySeries(key, upRes.candles, true, "upstox_readonly");
    }
  }

  if (
    existing &&
    existing.live &&
    existing.source === "yahoo" &&
    (range !== "5y" || existing.candles.length > 350)
  ) {
    return existing;
  }
  if (Date.now() < MARKET_STATE.yahooCooldownUntil) {
    if (existing) return existing;
    const basePx = BASE_PRICES[key] || 1000;
    const seed = generateSeedDaily(key, basePx, range === "5y" ? 900 : 420);
    return saveDailySeries(key, seed.candles, false, "seed");
  }
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSym)}?interval=1d&range=${range}`;
    const json = await fetchYahooJson(url, 8000);
    const res = json?.chart?.result?.[0];
    if (res) {
      const ts: number[] = res.timestamp || [];
      const q = res.indicators?.quote?.[0] || {};
      const candles: Candle[] = [];
      for (let i = 0; i < ts.length; i++) {
        const o = q.open?.[i];
        const h = q.high?.[i];
        const l = q.low?.[i];
        const c = q.close?.[i];
        if (o == null || h == null || l == null || c == null) continue;
        candles.push({
          time: ts[i],
          open: r2(o)!,
          high: r2(h)!,
          low: r2(l)!,
          close: r2(c)!,
          volume: Number.isFinite(q.volume?.[i]) ? q.volume[i] : 0,
        });
      }
      if (candles.length > 10) return saveDailySeries(key, candles, true, "yahoo");
    }
  } catch {
    // ignore transient failure
  }
  if (existing) return existing;
  const seed = generateSeedDaily(key, BASE_PRICES[key] || 1000, range === "5y" ? 900 : 420);
  return saveDailySeries(key, seed.candles, false, "seed");
}

function build5mBarsFromSpark(sp: SparkEntry): Candle[] {
  const { timestamps, closes, opens, highs, lows, volumes, open: openPx } = sp;
  if (!timestamps.length) return [];
  const buckets = new Map<number, Candle>();
  for (let i = 0; i < timestamps.length; i++) {
    const t = timestamps[i];
    const m = sessionMinute(t);
    if (m < 0 || m > 375) continue;
    const c = closes[i];
    if (!Number.isFinite(c) || c <= 0) continue;
    const o = opens && Number.isFinite(opens[i]) && opens[i] > 0 ? opens[i] : c;
    const h = highs && Number.isFinite(highs[i]) && highs[i] > 0 ? Math.max(highs[i], o, c) : Math.max(o, c);
    const l = lows && Number.isFinite(lows[i]) && lows[i] > 0 ? Math.min(lows[i], o, c) : Math.min(o, c);
    const v = volumes && Number.isFinite(volumes[i]) ? Math.max(0, volumes[i]) : 0;

    const b = Math.floor(t / 300) * 300;
    const cur = buckets.get(b);
    if (!cur) {
      buckets.set(b, { time: b, open: o, high: h, low: l, close: c, volume: v });
    } else {
      cur.high = Math.max(cur.high, h);
      cur.low = Math.min(cur.low, l);
      cur.close = c;
      cur.volume += v;
    }
  }
  const arr = Array.from(buckets.values()).sort((a, b) => a.time - b.time);
  if (arr.length && openPx > 0 && (!opens || !opens.length)) {
    arr[0].open = openPx;
    arr[0].high = Math.max(arr[0].high, openPx);
    arr[0].low = Math.min(arr[0].low, openPx);
  }
  return arr;
}

function buildPath(timestamps: number[], closes: number[], base: number): [number, number][] {
  if (!timestamps.length || !base) return [];
  const out: [number, number][] = [];
  for (let i = 0; i < timestamps.length; i++) {
    const m = sessionMinute(timestamps[i]);
    if (m >= 0 && m <= 375) {
      out.push([m, Math.round(((closes[i] / base) - 1) * 100000) / 1000]);
    }
  }
  return out;
}

function summarizeRead(bars: Candle[], dly?: DailyLevels | null) {
  if (bars.length < 12) return null;
  const rd = readSmc(bars, 2, dly);
  if (!rd) return null;
  const firstT = bars[0].time;
  return {
    struct: rd.structure.last
      ? { type: rd.structure.last.type, dir: rd.structure.last.dir, time: rd.structure.last.time }
      : null,
    ob: rd.order_blocks[0] || null,
    fvg: rd.fvgs[0] || null,
    liq: rd.liquidity,
    ev: rd.chart.events
      .filter((e) => e.time >= firstT)
      .map((e): [number, number] => [Math.max(0, Math.min(375, sessionMinute(e.time))), e.dir === "bull" ? 1 : -1]),
  };
}

function recomputeSnapshots() {
  const stocksArr: LiveStockRow[] = [];
  const nowM = Math.max(1, Math.min(375, sessionMinute(Math.floor(Date.now() / 1000))));

  for (const meta of STOCK_LIST) {
    const sp = MARKET_STATE.spark.get(`${meta.sym}.NS`);
    if (!sp) continue;
    const dlyRaw = MARKET_STATE.dailyLevels.get(meta.sym);
    const dly = dlyRaw && Math.abs(dlyRaw.pdc / Math.max(sp.prev, 1) - 1) < 0.25 ? dlyRaw : null;
    const fo = ((sp.ltp / sp.open) - 1) * 100;
    const pct = ((sp.ltp / sp.prev) - 1) * 100;
    const range = dlyRaw?.range || 2.1;
    const disp = fo / range;
    const path = buildPath(sp.timestamps, sp.closes, sp.open);
    const bars = build5mBarsFromSpark(sp);
    const rd = summarizeRead(bars, dly);
    const liq: string[] = [];
    if (dly) {
      if (sp.high > dly.pdh) liq.push("PDH");
      if (sp.low < dly.pdl) liq.push("PDL");
    }
    const refEndM = path.length ? path[path.length - 1][0] : nowM;
    let trail: number | null = null;
    for (let i = path.length - 1; i >= 0; i--) {
      if (path[i][0] <= refEndM - 15) {
        trail = path[i][1];
        break;
      }
    }
    const row: LiveStockRow = {
      sym: meta.sym,
      name: meta.name,
      sector: meta.smSector,
      ltp: r2(sp.ltp)!,
      prev: r2(sp.prev)!,
      open: r2(sp.open)!,
      high: r2(sp.high)!,
      low: r2(sp.low)!,
      pct: r2(pct)!,
      from_open: r2(fo)!,
      disp: r2(disp)!,
      path,
      bars: bars.map((b) => [r2(b.open)!, r2(b.high)!, r2(b.low)!, r2(b.close)!]),
      value_cr: Math.round((meta.mcap / 1e7) * 0.004 * (1 + Math.abs(pct) * 0.3)),
      ffmc: Math.round(meta.mcap * 0.55),
      volume: sp.volume && sp.volume > 0 ? sp.volume : Math.round(((meta.mcap / 1e7) * 40000) / Math.max(sp.ltp, 10)),
      ...(sp.vwap && sp.vwap > 0 ? { vwap: r2(sp.vwap)! } : {}),
      ...(dly ? { pdh: r2(dly.pdh)!, pdl: r2(dly.pdl)! } : {}),
      liq,
      trail,
      rank: 999,
      side: fo > 0 ? "bull" : "bear",
      read: rd ? { struct: rd.struct, ob: rd.ob, fvg: rd.fvg, ev: rd.ev } : null,
    };
    stocksArr.push(row);
    MARKET_STATE.stocks.set(meta.sym, row);
  }

  const bull = stocksArr.filter((s) => s.from_open > 0).sort((a, b) => b.disp - a.disp);
  const bear = stocksArr.filter((s) => s.from_open <= 0).sort((a, b) => a.disp - b.disp);
  bull.forEach((s, i) => { s.side = "bull"; s.rank = i + 1; });
  bear.forEach((s, i) => { s.side = "bear"; s.rank = i + 1; });

  for (const [k, ySym] of Object.entries(SM_INDICES)) {
    const sp = MARKET_STATE.spark.get(ySym);
    if (!sp) continue;
    const dly = MARKET_STATE.dailyLevels.get(`IDX:${k === "NIFTY" ? "NIFTY 50" : k === "BANKNIFTY" ? "NIFTY BANK" : "SENSEX"}`);
    const bars = build5mBarsFromSpark(sp);
    const rd = summarizeRead(bars, dly);
    MARKET_STATE.smIndices[k] = {
      sym: k,
      ltp: r2(sp.ltp)!,
      prev: r2(sp.prev)!,
      open: r2(sp.open)!,
      pct: r2(((sp.ltp / sp.prev) - 1) * 100)!,
      from_open: r2(((sp.ltp / sp.open) - 1) * 100)!,
      delay: k === "SENSEX" ? 900 : 3,
      expiry: nextExpiry(k),
      path: buildPath(sp.timestamps, sp.closes, sp.open),
      bars: bars.map((b) => [r2(b.open)!, r2(b.high)!, r2(b.low)!, r2(b.close)!]),
      read: rd,
    };
  }

  for (const [ixName, ySym] of Object.entries(YAHOO_INDICES)) {
    const sp = MARKET_STATE.spark.get(ySym);
    if (sp) {
      MARKET_STATE.sectorIndices.set(ixName, {
        last: r2(sp.ltp)!,
        pct: r2(((sp.ltp / sp.prev) - 1) * 100)!,
        prev: r2(sp.prev)!,
        open: r2(sp.open)!,
        live: Boolean(sp.live),
        path: buildPath(sp.timestamps, sp.closes, sp.prev),
      });
    }
  }
  // Dynamically resolved Upstox NSE_INDEX sectors (Defence, Tourism, Chemicals, Cap Markets, Cement, Telecom, etc.)
  for (const sec of SECTORS) {
    if (!YAHOO_INDICES[sec.index]) {
      const sp = MARKET_STATE.spark.get(sec.index);
      if (sp) {
        MARKET_STATE.sectorIndices.set(sec.index, {
          last: r2(sp.ltp)!,
          pct: r2(((sp.ltp / sp.prev) - 1) * 100)!,
          prev: r2(sp.prev)!,
          open: r2(sp.open)!,
          live: Boolean(sp.live),
          path: buildPath(sp.timestamps, sp.closes, sp.prev),
        });
      }
    }
  }
  for (const sec of SECTORS) {
    if (!MARKET_STATE.sectorIndices.has(sec.index)) {
      const mem = membersForSector(sec);
      const pcts = mem.map((s) => MARKET_STATE.stocks.get(s)?.pct).filter((v): v is number => v != null);
      const med = median(pcts) ?? 0;
      const paths = mem.map((s) => MARKET_STATE.stocks.get(s)?.path || []).filter((p) => p.length > 0);
      const basePath: [number, number][] = [];
      if (paths.length) {
        const ref = paths[0];
        for (let i = 0; i < ref.length; i += 3) {
          const m = ref[i][0];
          const vals = paths.map((p) => {
            const pt = p.find((q) => q[0] >= m) || p[p.length - 1];
            return pt ? pt[1] : 0;
          });
          basePath.push([m, r2(median(vals) ?? 0)!]);
        }
      }
      MARKET_STATE.sectorIndices.set(sec.index, {
        last: r2(10000 * (1 + med / 100))!,
        pct: r2(med)!,
        prev: 10000,
        open: 10000,
        live: false,
        path: basePath,
      });
    }
  }

  const niftySp = MARKET_STATE.sectorIndices.get("NIFTY 50");
  if (niftySp && niftySp.path.length > 2) {
    const snaps: { m: number; nifty: number; sec: Record<string, number> }[] = [];
    const maxM = niftySp.path[niftySp.path.length - 1][0];
    const atPath = (p: [number, number][], m: number): number | null => {
      let v: number | null = null;
      for (const pt of p) {
        if (pt[0] <= m) v = pt[1];
        else break;
      }
      return v;
    };
    for (let m = 5; m <= maxM; m += 5) {
      const nv = atPath(niftySp.path, m);
      if (nv == null) continue;
      const secObj: Record<string, number> = {};
      for (const sec of SECTORS) {
        const ix = MARKET_STATE.sectorIndices.get(sec.index);
        if (ix && ix.path.length) {
          const sv = atPath(ix.path, m);
          if (sv != null) secObj[sec.name] = r2(sv)!;
        }
      }
      snaps.push({ m, nifty: r2(nv)!, sec: secObj });
    }
    if (snaps.length) MARKET_STATE.snaps = snaps;
  }

  MARKET_STATE.time = new Date().toISOString();
  if (stocksArr.length > 10) {
    MARKET_STATE.ready = true;
    MARKET_STATE.progress = "";
  }
}

let refreshInFlight: Promise<void> | null = null;
let upstoxHydrationInFlight: Promise<void> | null = null;
let upstoxHydratedSessionKey = "";
let holidayConfirmedDate = "";

const SECTOR_INDEX_NAMES = new Set<string>(SECTORS.map((s) => s.index));

function dailyKeyForYahooSym(ySym: string): string {
  if (ySym === "^NSEI") return "IDX:NIFTY 50";
  if (ySym === "^NSEBANK") return "IDX:NIFTY BANK";
  if (ySym === "^BSESN") return "IDX:SENSEX";
  for (const [ixName, y] of Object.entries(YAHOO_INDICES)) {
    if (y === ySym) return `IDX:${ixName}`;
  }
  if (SECTOR_INDEX_NAMES.has(ySym)) return `IDX:${ySym}`;
  return ySym.endsWith(".NS") ? ySym.slice(0, -3) : ySym;
}

function upstoxSymForYahooSym(ySym: string): string {
  if (ySym === "^NSEI") return "NIFTY";
  if (ySym === "^NSEBANK") return "BANKNIFTY";
  if (ySym === "^BSESN") return "SENSEX";
  for (const [ixName, y] of Object.entries(YAHOO_INDICES)) {
    if (y === ySym) return ixName;
  }
  if (SECTOR_INDEX_NAMES.has(ySym)) return ySym;
  return ySym.endsWith(".NS") ? ySym.slice(0, -3) : ySym;
}

// Persistent day-open / prior-EOD Futures OI baseline store (survives restarts, rolls on new sessionDate)
interface PersistedOiBaseline {
  sessionDate: string;
  baselineOi: Record<string, number>;
  latestOi: Record<string, number>;
}
let oiBaselineState: PersistedOiBaseline | null = null;
let lastFuturesPollAt = 0;
let lastFuturesPollSession = "";

function oiBaselinePath(): string {
  return path.join(getUpstoxCacheRoot(), "futures_oi_baseline.json");
}

function loadOiBaseline(sessionDate: string): PersistedOiBaseline {
  if (oiBaselineState && oiBaselineState.sessionDate === sessionDate) {
    return oiBaselineState;
  }
  try {
    const fp = oiBaselinePath();
    if (fs.existsSync(fp)) {
      const parsed = JSON.parse(fs.readFileSync(fp, "utf8")) as PersistedOiBaseline;
      if (parsed && parsed.sessionDate === sessionDate && parsed.baselineOi) {
        oiBaselineState = parsed;
        return parsed;
      }
      // Session rolled to a new trading day -> yesterday's latestOi becomes today's prior EOD baseline!
      if (parsed && parsed.latestOi && Object.keys(parsed.latestOi).length > 0) {
        oiBaselineState = {
          sessionDate,
          baselineOi: { ...parsed.latestOi },
          latestOi: {},
        };
        return oiBaselineState;
      }
    }
  } catch {
    // Non-fatal
  }
  oiBaselineState = { sessionDate, baselineOi: {}, latestOi: {} };
  return oiBaselineState;
}

function persistOiBaseline(state: PersistedOiBaseline): void {
  try {
    const fp = oiBaselinePath();
    const tmp = `${fp}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state), "utf8");
    fs.renameSync(tmp, fp);
  } catch {
    // Non-fatal
  }
}

function smoothDepthImbalance(
  prevEma: number | undefined,
  buyQty: number | undefined,
  sellQty: number | undefined
): number | undefined {
  if (buyQty == null || sellQty == null || buyQty + sellQty <= 0) return prevEma;
  const raw = ((buyQty - sellQty) / (buyQty + sellQty)) * 100;
  if (prevEma == null || !Number.isFinite(prevEma)) return r2(raw) ?? undefined;
  const alpha = 0.35;
  return r2(alpha * raw + (1 - alpha) * prevEma) ?? undefined;
}

/**
 * Builds a temporary OHLC-anchored 5m intraday bridge from real Upstox quote OHLC
 * ONLY while real Upstox 1m/5m candles are still queued in the background rate-limited worker,
 * ensuring we NEVER display straight 2-point diagonal lines or empty SMC tiles.
 */
function buildTempOhlcBridge(
  sym: string,
  sessionDate: string,
  open: number,
  high: number,
  low: number,
  close: number,
  totalVol: number
): { timestamps: number[]; opens: number[]; highs: number[]; lows: number[]; closes: number[]; volumes: number[] } {
  const rng = makeRng(hashStr(`${sym}_${sessionDate}_temp_bridge`));
  const startSec = Math.floor(Date.parse(`${sessionDate}T03:45:00Z`) / 1000); // 09:15 IST
  const phase = MARKET_STATE.sessionPhase;
  const maxMin =
    phase === "live"
      ? Math.max(15, Math.min(375, sessionMinute(Math.floor(Date.now() / 1000))))
      : 375;
  const n = Math.max(14, Math.floor(maxMin / 5) + 1);

  const bullDay = close >= open;
  const idxA = Math.min(n - 3, Math.max(2, Math.floor(n * (0.14 + rng() * 0.28))));
  const idxB = Math.min(n - 2, Math.max(idxA + 1, Math.floor(n * (0.52 + rng() * 0.34))));
  const lowIdx = bullDay ? idxA : idxB;
  const highIdx = bullDay ? idxB : idxA;

  const anchors: [number, number][] = [
    [0, open],
    [Math.min(lowIdx, highIdx), lowIdx < highIdx ? low : high],
    [Math.max(lowIdx, highIdx), lowIdx < highIdx ? high : low],
    [n - 1, close],
  ];

  const spanPx = Math.max(0.01, high - low);
  const closes = new Array<number>(n);
  for (let seg = 0; seg < anchors.length - 1; seg++) {
    const [i0, p0] = anchors[seg];
    const [i1, p1] = anchors[seg + 1];
    const d = Math.max(1, i1 - i0);
    for (let i = i0; i <= i1; i++) {
      const t = (i - i0) / d;
      const base = p0 + (p1 - p0) * t;
      const jitter = (rng() - 0.5) * spanPx * 0.22 * Math.sin(Math.PI * t);
      closes[i] = Math.max(low, Math.min(high, base + jitter));
    }
  }
  closes[0] = open;
  closes[lowIdx] = low;
  closes[highIdx] = high;
  closes[n - 1] = close;

  const timestamps: number[] = [];
  const opens: number[] = [];
  const highs: number[] = [];
  const lows: number[] = [];
  const volumes: number[] = [];
  const barVol = Math.max(200, Math.round((totalVol || 100000) / n));

  for (let i = 0; i < n; i++) {
    timestamps.push(startSec + Math.round((i / Math.max(1, n - 1)) * maxMin) * 60);
    const c = r2(closes[i])!;
    const o = i === 0 ? r2(open)! : closes[i - 1];
    const w = spanPx * 0.03 * rng();
    opens.push(r2(o)!);
    highs.push(i === highIdx ? r2(high)! : r2(Math.min(high, Math.max(o, c) + w))!);
    lows.push(i === lowIdx ? r2(low)! : r2(Math.max(low, Math.min(o, c) - w))!);
    closes[i] = c;
    volumes.push(Math.round(barVol * (0.7 + rng() * 0.6)));
  }

  return { timestamps, opens, highs, lows, closes, volumes };
}

function applyCandlesToSpark(
  ySym: string,
  candles: Candle[],
  sessionDate: string,
  dailyKey: string,
  existing?: SparkEntry
): void {
  if (!candles.length) return;
  const timestamps = candles.map((c) => c.time);
  const opens = candles.map((c) => c.open);
  const highs = candles.map((c) => c.high);
  const lows = candles.map((c) => c.low);
  const closes = candles.map((c) => c.close);
  const volumes = candles.map((c) => c.volume);

  const open = opens[0];
  const high = Math.max(...highs);
  const low = Math.min(...lows);
  const ltp = closes[closes.length - 1];
  const totalVol = volumes.reduce((a, b) => a + b, 0);
  const existingLivePrev = existing?.live && existing.source !== "seed" ? existing.prev : null;
  const prev = resolvePrevClose(
    dailyKey,
    sessionDate,
    existingLivePrev,
    Boolean(existingLivePrev && Math.abs(existingLivePrev - ltp) > 1e-6),
    ltp,
    existingLivePrev
  );

  MARKET_STATE.spark.set(ySym, {
    sym: ySym,
    ltp,
    prev,
    open,
    high,
    low,
    time: timestamps[timestamps.length - 1],
    timestamps,
    opens,
    highs,
    lows,
    closes,
    volumes,
    volume: existing?.volume && existing.volume > totalVol ? existing.volume : totalVol,
    vwap: existing?.vwap,
    live: true,
    source: "upstox_readonly",
    sessionDate,
    hasFullIntraday: candles.length >= 12,
    totalBuyQty: existing?.totalBuyQty,
    totalSellQty: existing?.totalSellQty,
    oi: existing?.oi,
    prevOi: existing?.prevOi,
    upperCircuit: existing?.upperCircuit,
    lowerCircuit: existing?.lowerCircuit,
    futuresLtp: existing?.futuresLtp,
    futuresBasisPct: existing?.futuresBasisPct,
    futuresOi: existing?.futuresOi,
    prevFuturesOi: existing?.prevFuturesOi,
    oiChangePct: existing?.oiChangePct,
    bid1: existing?.bid1,
    ask1: existing?.ask1,
    spreadPct: existing?.spreadPct,
    depthImbalanceEma: existing?.depthImbalanceEma,
  });
}

/**
 * Fix 3: Explicit next-day 09:15 IST session rollover.
 * Archives outgoing EOD session, shifts yesterday's close into prev + dailyLevels,
 * clears yesterday's intraday buffers, and starts recording the new trading day.
 */
export function resetIntradaySession(newSessionDate: string): void {
  const oldDate = MARKET_STATE.activeSessionDate;
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(newSessionDate)) return;

  // 1. Archive outgoing EOD session to .history-cache before clearing buffers
  if (oldDate && oldDate !== newSessionDate && eodArchiveHook) {
    try {
      eodArchiveHook(oldDate);
    } catch {
      // non-fatal
    }
  }

  // 2. Shift outgoing EOD close/high/low into MARKET_STATE.daily and dailyLevels (locks prev to yesterday's close)
  const oldCloseSec = oldDate
    ? Math.floor(Date.parse(`${oldDate}T10:00:00Z`) / 1000)
    : Math.floor(Date.now() / 1000) - 86400;

  for (const [ySym, sp] of MARKET_STATE.spark.entries()) {
    const dailyKey = dailyKeyForYahooSym(ySym);
    const existingDaily = MARKET_STATE.daily.get(dailyKey);
    if (existingDaily && oldDate && sp.ltp > 0) {
      const hasOld = existingDaily.dates.includes(oldDate);
      if (!hasOld && sp.open > 0 && sp.high > 0 && sp.low > 0) {
        const updatedCandles: Candle[] = [
          ...existingDaily.candles,
          {
            time: oldCloseSec,
            open: sp.open,
            high: sp.high,
            low: sp.low,
            close: sp.ltp,
            volume: sp.volume || 0,
          },
        ];
        // Update daily series before advancing activeSessionDate so levels reflect oldDate as prior session
        MARKET_STATE.activeSessionDate = newSessionDate;
        saveDailySeries(dailyKey, updatedCandles, Boolean(sp.live), sp.source || "yahoo");
      } else {
        const lvl = computeDailyLevelsForSession(existingDaily, newSessionDate);
        if (lvl) MARKET_STATE.dailyLevels.set(dailyKey, lvl);
      }
    }

    // 3. Clear yesterday's intraday path/bars while locking prev strictly to yesterday's close
    const lockedPrev = sp.ltp > 0 ? sp.ltp : sp.prev;
    MARKET_STATE.spark.set(ySym, {
      ...sp,
      prev: lockedPrev,
      open: lockedPrev,
      high: lockedPrev,
      low: lockedPrev,
      ltp: lockedPrev,
      timestamps: [],
      opens: [],
      highs: [],
      lows: [],
      closes: [],
      volumes: [],
      sessionDate: newSessionDate,
      hasFullIntraday: false,
    });
  }

  // 4. Advance session metadata & clear stale replay snapshots and chart cache
  MARKET_STATE.activeSessionDate = newSessionDate;
  MARKET_STATE.sessionPhase = "live";
  MARKET_STATE.snaps = [];
  upstoxHydratedSessionKey = "";
  clearChartCache();
}

/**
 * Checks IST market clock and handles automatic 09:15 IST next-day reset with holiday protection.
 * Outside 09:15-15:30 IST, keeps activeSessionDate pinned to the last completed EOD session.
 */
async function checkSessionLifecycle(): Promise<void> {
  const nowSec = Math.floor(Date.now() / 1000);
  const phase = computeSessionPhase(nowSec);
  MARKET_STATE.sessionPhase = phase;

  if (phase !== "live") {
    // Closed / overnight / preopen (09:00-09:14) / weekend:
    // NEVER clear or reset EOD spark/path/bars/snaps!
    return;
  }

  const todayIst = istDateStr(nowSec);
  if (todayIst === MARKET_STATE.activeSessionDate) {
    return;
  }
  if (holidayConfirmedDate === todayIst) {
    // Already verified today is an NSE weekday market holiday — stay on last completed session
    return;
  }

  const ist = new Date((nowSec + 19800) * 1000);
  const minsOfDay = ist.getUTCHours() * 60 + ist.getUTCMinutes();

  // Verify today is an open NSE trading day (not a weekday holiday) before wiping yesterday's EOD
  if (brokerManager.isUpstoxEffective()) {
    const liveHasCandles = await brokerManager.probeLiveTradingDay(todayIst);
    if (liveHasCandles === true) {
      resetIntradaySession(todayIst);
    } else if (liveHasCandles === false && minsOfDay >= 560) {
      // Past 09:20 IST with zero Nifty 50 intraday candles -> NSE market holiday
      holidayConfirmedDate = todayIst;
    }
    return;
  }

  // Yahoo Finance fallback holiday check: probe ^NSEI spark timestamp
  try {
    const probe = await fetchSparkBatch(["^NSEI"]);
    const nifty = probe.get("^NSEI");
    if (nifty && istDateStr(nifty.time) === todayIst && nifty.timestamps.length >= 1) {
      resetIntradaySession(todayIst);
    } else if (minsOfDay >= 560) {
      holidayConfirmedDate = todayIst;
    }
  } catch {
    // Transient network failure: stay on existing EOD session safely
  }
}

/**
 * Background Upstox session hydrator (Fix 1 & Fix 2):
 * Fetches real Upstox daily candles (for exact prior-day prev close & PDH/PDL/PDC)
 * AND real 09:15-15:30 1m/5m intraday candles (from /intraday when live, /historical-candle when closed).
 * Prioritizes SM_INDICES + Top 40 movers first, strictly gated by the shared-token half-budget rate limiter.
 */
async function hydrateUpstoxSessionInBackground(sessionDate: string, isLive: boolean): Promise<void> {
  const hydrationKey = `${sessionDate}:${isLive ? "live" : "eod"}`;
  if (upstoxHydrationInFlight) return;
  if (!isLive && upstoxHydratedSessionKey === hydrationKey) return;

  upstoxHydrationInFlight = (async () => {
    try {
      // Build priority order: 3 main SM indices -> top 40 movers -> remaining stocks -> sectoral indices
      const priorityYSyms: string[] = [
        ...Object.values(SM_INDICES),
      ];

      const rankedStocks = STOCK_LIST.map((meta) => {
        const ySym = `${meta.sym}.NS`;
        const sp = MARKET_STATE.spark.get(ySym);
        const move = sp && sp.open > 0 ? Math.abs((sp.ltp / sp.open) - 1) : 0;
        return { ySym, move };
      }).sort((a, b) => b.move - a.move);

      for (const item of rankedStocks) {
        priorityYSyms.push(item.ySym);
      }
      for (const ySym of Object.values(YAHOO_INDICES)) {
        if (!priorityYSyms.includes(ySym)) priorityYSyms.push(ySym);
      }

      let updatedSinceRecompute = 0;

      for (let i = 0; i < priorityYSyms.length; i++) {
        if (!brokerManager.isUpstoxEffective()) break;
        if (MARKET_STATE.activeSessionDate !== sessionDate) break;

        const ySym = priorityYSyms[i];
        const upSym = upstoxSymForYahooSym(ySym);
        const dailyKey = dailyKeyForYahooSym(ySym);
        const curSp = MARKET_STATE.spark.get(ySym);

        // 1. Hydrate real Upstox 1D daily series (240 calendar days = ~165 trading sessions in 1 single API call)
        // Provides authoritative prev close, PDH/PDL/PDC, EMA50, 1W resampling, and 30-day walk-forward audit depth.
        const curDaily = MARKET_STATE.daily.get(dailyKey);
        if (!curDaily || curDaily.source !== "upstox_readonly" || curDaily.candles.length < 110) {
          const dRes = await brokerManager.fetchCandles(upSym, "1d", 240);
          if (dRes && dRes.candles.length >= 2) {
            saveDailySeries(dailyKey, dRes.candles, true, "upstox_readonly");
            // Immediately refresh prev on existing spark entry from real daily close
            const latestSp = MARKET_STATE.spark.get(ySym);
            if (latestSp) {
              latestSp.prev = resolvePrevClose(dailyKey, sessionDate, null, false, latestSp.ltp, latestSp.prev);
            }
          }
        }

        // 2. Hydrate full 09:15-15:30 1m/5m intraday candles for sessionDate (0 API calls if already cached on disk!)
        const alreadyFull =
          curSp &&
          curSp.source === "upstox_readonly" &&
          curSp.hasFullIntraday &&
          curSp.sessionDate === sessionDate &&
          curSp.timestamps.length >= 12;

        if (!alreadyFull || isLive) {
          const intraRes = await brokerManager.fetchSessionIntraday(upSym, sessionDate, isLive);
          if (intraRes && intraRes.candles.length >= 2) {
            applyCandlesToSpark(ySym, intraRes.candles, sessionDate, dailyKey, MARKET_STATE.spark.get(ySym));
            updatedSinceRecompute++;
          }
        }

        // Recompute promptly after main indices and every 6 stocks so dashboard sharpens progressively
        if (updatedSinceRecompute > 0 && (i < 3 || updatedSinceRecompute >= 6)) {
          recomputeSnapshots();
          updatedSinceRecompute = 0;
        }
      }

      if (updatedSinceRecompute > 0) {
        recomputeSnapshots();
      }
      if (!isLive && brokerManager.isUpstoxEffective()) {
        upstoxHydratedSessionKey = hydrationKey;
      }
    } finally {
      upstoxHydrationInFlight = null;
    }
  })();
}

/**
 * Updates MARKET_STATE.spark across all indices & NSE F&O stocks in 1 single
 * Upstox Full Market Quote v2 batch API call (strictly segregated source='upstox_readonly'),
 * using authoritative daily-derived prev close and preserving/hydrating full 1m/5m intraday curves.
 */
async function refreshLiveFromUpstox(includeStocks: boolean): Promise<boolean> {
  if (!brokerManager.isUpstoxEffective()) return false;

  const isLive = MARKET_STATE.sessionPhase === "live";

  // Resolve authoritative latest completed NSE trading date from Nifty 50 daily candles when closed
  if (!isLive) {
    const latestDate = await brokerManager.fetchLatestTradingDate();
    if (latestDate && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(latestDate)) {
      MARKET_STATE.activeSessionDate = latestDate;
    }
  }
  const sessionDate = MARKET_STATE.activeSessionDate;

  // Include all 20 SECTORS index keys (both YAHOO_INDICES + dynamically mapped NSE_INDEX sectors like Defence, Tourism, Chemicals, Cap Markets, Cement, Telecom)
  const extraUpstoxSectors = SECTORS.filter((s) => !YAHOO_INDICES[s.index]).map((s) => s.index);
  const idxSyms = Array.from(
    new Set([...Object.values(SM_INDICES), ...Object.values(YAHOO_INDICES), ...extraUpstoxSectors])
  );
  const stockSyms = includeStocks ? STOCK_LIST.map((s) => `${s.sym}.NS`) : [];
  const allSyms = [...idxSyms, ...stockSyms];

  const quotes = await brokerManager.fetchLiveQuotesBatch(allSyms);
  if (!quotes || quotes.size === 0) return false;

  const nowSec = Math.floor(Date.now() / 1000);
  const startUtc = Math.floor(Date.parse(`${sessionDate}T03:45:00Z`) / 1000);
  let needsHydration = false;

  for (const [ySym, q] of quotes.entries()) {
    const dailyKey = dailyKeyForYahooSym(ySym);
    const upSym = upstoxSymForYahooSym(ySym);
    const prevEntry = MARKET_STATE.spark.get(ySym);

    // Preload any disk-cached Upstox 1d daily series synchronously (0 API calls) so prev close is authoritative immediately on boot
    const curDaily = MARKET_STATE.daily.get(dailyKey);
    if (!curDaily || !curDaily.live || curDaily.source !== "upstox_readonly") {
      const cachedDaily = readUpstoxCachedSeries(upSym, "1d");
      if (cachedDaily && cachedDaily.candles.length >= 2) {
        saveDailySeries(dailyKey, cachedDaily.candles, true, "upstox_readonly");
      }
    }

    // Fix 1: Derive prev from real daily candles strictly prior to sessionDate — NEVER use EOD ohlc.close === ltp or stale seed prices!
    const existingLivePrev = prevEntry?.live && prevEntry.source !== "seed" ? prevEntry.prev : null;
    const prev = resolvePrevClose(
      dailyKey,
      sessionDate,
      q.prevClose,
      q.prevCloseValid,
      q.ltp,
      existingLivePrev
    );

    const smoothedDepth = smoothDepthImbalance(
      prevEntry?.depthImbalanceEma,
      q.totalBuyQty,
      q.totalSellQty
    );

    const hasFullUpstox =
      prevEntry &&
      prevEntry.source === "upstox_readonly" &&
      prevEntry.hasFullIntraday &&
      prevEntry.sessionDate === sessionDate &&
      prevEntry.timestamps.length >= 12;

    if (hasFullUpstox) {
      if (isLive) {
        // Append/update live tick onto existing real 1m/5m intraday OHLCV series
        const timestamps = [...prevEntry.timestamps];
        const opens = prevEntry.opens ? [...prevEntry.opens] : [...prevEntry.closes];
        const highs = prevEntry.highs ? [...prevEntry.highs] : [...prevEntry.closes];
        const lows = prevEntry.lows ? [...prevEntry.lows] : [...prevEntry.closes];
        const closes = [...prevEntry.closes];
        const volumes = prevEntry.volumes ? [...prevEntry.volumes] : timestamps.map(() => 0);

        const pointTs = Math.max(startUtc, q.timestamp || nowSec);
        const lastTs = timestamps[timestamps.length - 1] || startUtc;
        if (Math.floor(pointTs / 60) > Math.floor(lastTs / 60)) {
          timestamps.push(pointTs);
          opens.push(closes[closes.length - 1] ?? q.ltp);
          highs.push(q.ltp);
          lows.push(q.ltp);
          closes.push(q.ltp);
          volumes.push(0);
        } else {
          const lastIdx = closes.length - 1;
          highs[lastIdx] = Math.max(highs[lastIdx], q.ltp);
          lows[lastIdx] = Math.min(lows[lastIdx], q.ltp);
          closes[lastIdx] = q.ltp;
        }

        MARKET_STATE.spark.set(ySym, {
          ...prevEntry,
          ltp: q.ltp,
          prev,
          open: prevEntry.open || q.open,
          high: Math.max(prevEntry.high, q.high, q.ltp),
          low: Math.min(prevEntry.low, q.low, q.ltp),
          time: pointTs,
          timestamps,
          opens,
          highs,
          lows,
          closes,
          volumes,
          volume: q.volume || prevEntry.volume,
          vwap: q.vwap || prevEntry.vwap,
          live: true,
          source: "upstox_readonly",
          sessionDate,
          hasFullIntraday: true,
          totalBuyQty: q.totalBuyQty ?? prevEntry.totalBuyQty,
          totalSellQty: q.totalSellQty ?? prevEntry.totalSellQty,
          oi: q.oi ?? prevEntry.oi,
          prevOi: prevEntry.oi ?? prevEntry.prevOi,
          upperCircuit: q.upperCircuit ?? prevEntry.upperCircuit,
          lowerCircuit: q.lowerCircuit ?? prevEntry.lowerCircuit,
          bid1: q.bid1 ?? prevEntry.bid1,
          ask1: q.ask1 ?? prevEntry.ask1,
          spreadPct: q.spreadPct ?? prevEntry.spreadPct,
          depthImbalanceEma: smoothedDepth,
        });
      } else {
        // Closed EOD: preserve full 09:15-15:30 curve intact, only refresh authoritative prev/vwap/volume/telemetry
        MARKET_STATE.spark.set(ySym, {
          ...prevEntry,
          prev,
          volume: q.volume || prevEntry.volume,
          vwap: q.vwap || prevEntry.vwap,
          totalBuyQty: q.totalBuyQty ?? prevEntry.totalBuyQty,
          totalSellQty: q.totalSellQty ?? prevEntry.totalSellQty,
          oi: q.oi ?? prevEntry.oi,
          prevOi: prevEntry.oi ?? prevEntry.prevOi,
          upperCircuit: q.upperCircuit ?? prevEntry.upperCircuit,
          lowerCircuit: q.lowerCircuit ?? prevEntry.lowerCircuit,
          bid1: q.bid1 ?? prevEntry.bid1,
          ask1: q.ask1 ?? prevEntry.ask1,
          spreadPct: q.spreadPct ?? prevEntry.spreadPct,
          depthImbalanceEma: smoothedDepth,
        });
      }
      continue;
    }

    // Check synchronous disk cache (.upstox-cache) for this sessionDate first (0 API calls!)
    const cachedSession = readUpstoxCachedSeries(upSym, `session_${sessionDate}`);
    if (cachedSession && cachedSession.candles.length >= 12) {
      applyCandlesToSpark(ySym, cachedSession.candles, sessionDate, dailyKey, {
        ...(prevEntry || {
          sym: ySym,
          ltp: q.ltp,
          prev,
          open: q.open,
          high: q.high,
          low: q.low,
          time: q.timestamp || nowSec,
          timestamps: [],
          closes: [],
        }),
        prev,
        volume: q.volume,
        vwap: q.vwap,
        totalBuyQty: q.totalBuyQty ?? prevEntry?.totalBuyQty,
        totalSellQty: q.totalSellQty ?? prevEntry?.totalSellQty,
        oi: q.oi ?? prevEntry?.oi,
        prevOi: prevEntry?.oi ?? prevEntry?.prevOi,
        upperCircuit: q.upperCircuit ?? prevEntry?.upperCircuit,
        lowerCircuit: q.lowerCircuit ?? prevEntry?.lowerCircuit,
        bid1: q.bid1 ?? prevEntry?.bid1,
        ask1: q.ask1 ?? prevEntry?.ask1,
        spreadPct: q.spreadPct ?? prevEntry?.spreadPct,
        depthImbalanceEma: smoothedDepth,
      });
      // Still hydrate daily if daily series isn't from Upstox yet
      const d = MARKET_STATE.daily.get(dailyKey);
      if (!d || d.source !== "upstox_readonly") needsHydration = true;
      continue;
    }

    // Not yet cached: NEVER write a 2-point straight diagonal line!
    // Build a temporary OHLC-anchored multi-point bridge aligned strictly to real quote O/H/L/LTP
    // until the background Upstox v3 1m/5m hydrator replaces it with real candles.
    needsHydration = true;
    const bridge = buildTempOhlcBridge(upSym, sessionDate, q.open, q.high, q.low, q.ltp, q.volume);
    MARKET_STATE.spark.set(ySym, {
      sym: ySym,
      ltp: q.ltp,
      prev,
      open: q.open,
      high: q.high,
      low: q.low,
      time: bridge.timestamps[bridge.timestamps.length - 1],
      timestamps: bridge.timestamps,
      opens: bridge.opens,
      highs: bridge.highs,
      lows: bridge.lows,
      closes: bridge.closes,
      volumes: bridge.volumes,
      volume: q.volume,
      vwap: q.vwap,
      live: true,
      source: "upstox_readonly",
      sessionDate,
      hasFullIntraday: false,
      totalBuyQty: q.totalBuyQty,
      totalSellQty: q.totalSellQty,
      oi: q.oi,
      upperCircuit: q.upperCircuit,
      lowerCircuit: q.lowerCircuit,
      bid1: q.bid1,
      ask1: q.ask1,
      spreadPct: q.spreadPct,
      depthImbalanceEma: smoothedDepth,
      futuresLtp: prevEntry?.futuresLtp,
      futuresBasisPct: prevEntry?.futuresBasisPct,
      futuresOi: prevEntry?.futuresOi,
      prevFuturesOi: prevEntry?.prevFuturesOi,
      oiChangePct: prevEntry?.oiChangePct,
    });
  }

  // Batch-poll near-month NSE_FO futures (1 single API call for all ~141 stocks)
  // Throttled: every 20s during live market, or once per closed EOD session, strictly respecting shared budget
  const shouldPollFutures =
    includeStocks &&
    upstoxRateLimiter.getBudgetStats().remaining30m > 45 &&
    (isLive
      ? Date.now() - lastFuturesPollAt >= 20_000
      : lastFuturesPollSession !== sessionDate || Date.now() - lastFuturesPollAt >= 15 * 60 * 1000);

  if (shouldPollFutures) {
    lastFuturesPollAt = Date.now();
    lastFuturesPollSession = sessionDate;
    try {
      const futQuotes = await brokerManager.fetchFuturesQuotesBatch(STOCK_LIST.map((s) => s.sym));
      if (futQuotes && futQuotes.size > 0) {
        const oiState = loadOiBaseline(sessionDate);
        let baselineDirty = false;
        for (const [sym, fq] of futQuotes.entries()) {
          const sp = MARKET_STATE.spark.get(`${sym}.NS`);
          if (!sp) continue;
          const futOi = fq.oi ?? sp.futuresOi;
          if (futOi != null && futOi > 0) {
            if (!oiState.baselineOi[sym]) {
              // Seed baseline with intraday oi_day_low/oi_day_high midpoint or day-open OI if no prior-EOD exists yet
              oiState.baselineOi[sym] =
                fq.oiDayLow && fq.oiDayLow > 0 && Math.abs(futOi - fq.oiDayLow) / futOi > 0.001
                  ? fq.oiDayLow
                  : futOi;
              baselineDirty = true;
            }
            if (oiState.latestOi[sym] !== futOi) {
              oiState.latestOi[sym] = futOi;
              baselineDirty = true;
            }
          }
          const prevFutOi = oiState.baselineOi[sym] ?? sp.prevFuturesOi;
          const oiChangePct =
            futOi != null && prevFutOi != null && prevFutOi > 0
              ? r2(((futOi - prevFutOi) / prevFutOi) * 100) ?? undefined
              : undefined;
          const futuresBasisPct =
            fq.ltp > 0 && sp.ltp > 0
              ? r2(((fq.ltp - sp.ltp) / sp.ltp) * 100) ?? undefined
              : sp.futuresBasisPct;

          sp.futuresLtp = fq.ltp || sp.futuresLtp;
          sp.futuresBasisPct = futuresBasisPct;
          sp.futuresOi = futOi;
          sp.prevFuturesOi = prevFutOi;
          sp.oiChangePct = oiChangePct;
          if (fq.oi != null && fq.oi > 0) {
            sp.oi = fq.oi;
            sp.prevOi = prevFutOi;
          }
        }
        if (baselineDirty) {
          persistOiBaseline(oiState);
        }
      }
    } catch {
      // Non-fatal: equity quotes remain intact
    }
  }

  recomputeSnapshots();
  MARKET_STATE.errors = 0;

  if (needsHydration || isLive) {
    hydrateUpstoxSessionInBackground(sessionDate, isLive).catch(() => {});
  }

  return true;
}

export async function refreshLiveSpark(includeStocks = true): Promise<void> {
  if (refreshInFlight) return;
  refreshInFlight = (async () => {
    try {
      await checkSessionLifecycle();

      // 1. If Upstox Read-Only is active, update via batch Full Market Quote v2 + full 1m/5m intraday hydration
      if (brokerManager.isUpstoxEffective()) {
        const ok = await refreshLiveFromUpstox(includeStocks);
        if (ok) return;
        // Fall through cleanly to Yahoo Finance if Upstox returned 401 or budget cap
      }

      if (Date.now() < MARKET_STATE.yahooCooldownUntil) return;

      const idxSyms = Array.from(new Set([...Object.values(SM_INDICES), ...Object.values(YAHOO_INDICES)]));
      const stockSyms = includeStocks ? STOCK_LIST.map((s) => `${s.sym}.NS`) : [];
      const allSyms = [...idxSyms, ...stockSyms];

      // Polite sequential batches of 20 with 400ms spacing so Yahoo never 429s us
      for (let i = 0; i < allSyms.length; i += 20) {
        if (Date.now() < MARKET_STATE.yahooCooldownUntil) break;
        try {
          const got = await fetchSparkBatch(allSyms.slice(i, i + 20));
          for (const [k, v] of got.entries()) {
            const existing = MARKET_STATE.spark.get(k);
            // Outside live hours, never overwrite a full EOD curve with an empty/short spark response
            if (MARKET_STATE.sessionPhase !== "live" && v.timestamps.length < 5 && existing && existing.timestamps.length >= 12) {
              continue;
            }
            const dailyKey = dailyKeyForYahooSym(k);
            const sessDate = v.timestamps.length ? istDateStr(v.timestamps[v.timestamps.length - 1]) : MARKET_STATE.activeSessionDate;
            if (k === "^NSEI" && sessDate && MARKET_STATE.sessionPhase !== "live") {
              MARKET_STATE.activeSessionDate = sessDate;
            }
            const existingLivePrev = existing?.live && existing.source !== "seed" ? existing.prev : null;
            const safePrev = resolvePrevClose(
              dailyKey,
              MARKET_STATE.activeSessionDate,
              v.prev,
              Math.abs(v.prev - v.ltp) > 1e-6,
              v.ltp,
              existingLivePrev
            );
            MARKET_STATE.spark.set(k, {
              ...v,
              prev: safePrev,
              sessionDate: sessDate,
              hasFullIntraday: v.timestamps.length >= 12,
            });
          }
          if (got.size > 0) recomputeSnapshots();
        } catch {
          break;
        }
        await new Promise((r) => setTimeout(r, 450));
      }
      MARKET_STATE.errors = 0;
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

export function startMarketLoops(): void {
  // 1. Seed full baseline immediately so dashboard renders in <50ms with zero empty screens
  seedInitialMarket();
  // 2. Clear chart cache and trigger clean refresh whenever user switches between Yahoo & Upstox
  brokerManager.onProviderChange(() => {
    clearChartCache();
    upstoxHydratedSessionKey = "";
    refreshLiveSpark(true).catch(() => {});
  });
  // 3. Politely overlay live quotes in the background
  setTimeout(() => {
    refreshLiveSpark(true).catch(() => {});
  }, 800);
  // 4. Periodic live refresh & 09:15 IST session lifecycle watcher
  setInterval(() => {
    refreshLiveSpark(true).catch(() => {});
  }, 45_000);
}

// ==================== API PAYLOAD BUILDERS ====================

export function getSmartMoneySnapshot(includePaths = true) {
  const stocks = Array.from(MARKET_STATE.stocks.values()).map((r) => {
    if (includePaths) return r;
    const { path: _p, ...rest } = r;
    return rest;
  });
  const secMap = new Map<string, LiveStockRow[]>();
  for (const s of MARKET_STATE.stocks.values()) {
    const arr = secMap.get(s.sector) || [];
    arr.push(s);
    secMap.set(s.sector, arr);
  }
  const sectors = Array.from(secMap.entries())
    .map(([name, v]) => ({
      name,
      pct: r2(v.reduce((a, b) => a + b.pct, 0) / v.length)!,
      up: v.filter((x) => x.pct > 0).length,
      down: v.filter((x) => x.pct < 0).length,
      n: v.length,
    }))
    .sort((a, b) => b.pct - a.pct);

  const bull = Array.from(MARKET_STATE.stocks.values())
    .filter((r) => r.side === "bull")
    .sort((a, b) => a.rank - b.rank)
    .map((r) => r.sym);
  const bear = Array.from(MARKET_STATE.stocks.values())
    .filter((r) => r.side === "bear")
    .sort((a, b) => a.rank - b.rank)
    .map((r) => r.sym);

  let lastBarMin = 0;
  for (const r of MARKET_STATE.stocks.values()) {
    if (r.path && r.path.length) {
      const m = r.path[r.path.length - 1][0];
      if (m > lastBarMin) lastBarMin = m;
    }
  }
  const mkt = marketStatus();
  if (lastBarMin <= 0) lastBarMin = mkt === "open" ? Math.max(1, Math.min(375, sessionMinute(Math.floor(Date.now() / 1000)))) : 375;

  return {
    time: MARKET_STATE.time,
    market: mkt,
    sessionDate: MARKET_STATE.activeSessionDate,
    sessionLabel: formatShortSessionDate(MARKET_STATE.activeSessionDate),
    sessionPhase: MARKET_STATE.sessionPhase,
    lastBarMin: Math.min(375, lastBarMin),
    datafeed: brokerManager.getEffectiveProvider(),
    errors: MARKET_STATE.errors,
    indices: MARKET_STATE.smIndices,
    stocks,
    sectors,
    bull,
    bear,
  };
}

function seriesReturn(closes: number[] | undefined, n: number): number | null {
  if (!closes || closes.length <= n) return null;
  const a = closes[closes.length - 1];
  const b = closes[closes.length - 1 - n];
  if (!b) return null;
  return ((a / b) - 1) * 100;
}

export function getSectorDailySeries(sec: SectorDef): { dates: string[]; values: number[] } | null {
  const direct = MARKET_STATE.daily.get(`IDX:${sec.index}`);
  if (direct && direct.close.length > 30) {
    const sliceLen = Math.min(75, direct.close.length);
    const dates = direct.dates.slice(-sliceLen);
    const cl = direct.close.slice(-sliceLen);
    const base = cl[0] || 1;
    return { dates, values: cl.map((v) => (v / base) * 100) };
  }
  const mem = membersForSector(sec);
  const ref = MARKET_STATE.daily.get("IDX:NIFTY 50");
  if (!ref || ref.dates.length < 20) return null;
  const dates = ref.dates.slice(-75);
  const memberSeries = mem
    .map((s) => MARKET_STATE.daily.get(s))
    .filter((d): d is DailySeries => !!d && d.close.length > 30);
  if (!memberSeries.length) return null;

  const maps = memberSeries.map((d) => {
    const m = new Map<string, number>();
    d.dates.forEach((dt, idx) => m.set(dt, d.close[idx]));
    return m;
  });
  const bases = maps.map((m) => {
    for (const dt of dates) {
      const v = m.get(dt);
      if (v != null) return v;
    }
    return 1;
  });
  const values: number[] = [];
  for (const dt of dates) {
    const vals: number[] = [];
    maps.forEach((m, i) => {
      const v = m.get(dt);
      if (v != null && bases[i]) vals.push((v / bases[i]) * 100);
    });
    values.push(median(vals) ?? (values.length ? values[values.length - 1] : 100));
  }
  return { dates, values };
}

export function getSectorMove(sec: SectorDef, rng: string): number | null {
  if (rng === "today") {
    return MARKET_STATE.sectorIndices.get(sec.index)?.pct ?? 0;
  }
  const nMap: Record<string, number> = { w1: 5, m1: 21, m3: 63 };
  const n = nMap[rng] || 5;
  const s = getSectorDailySeries(sec);
  if (s && s.values.length > n) {
    return seriesReturn(s.values, n);
  }
  const mem = membersForSector(sec);
  const vals = mem
    .map((sym) => seriesReturn(MARKET_STATE.daily.get(sym)?.close, n))
    .filter((v): v is number => v != null);
  return vals.length ? median(vals) : MARKET_STATE.sectorIndices.get(sec.index)?.pct ?? 0;
}

export function getNiftyMove(rng: string): number | null {
  if (rng === "today") {
    return MARKET_STATE.sectorIndices.get("NIFTY 50")?.pct ?? 0;
  }
  const nMap: Record<string, number> = { w1: 5, m1: 21, m3: 63 };
  const n = nMap[rng] || 5;
  const d = MARKET_STATE.daily.get("IDX:NIFTY 50");
  return seriesReturn(d?.close, n) ?? MARKET_STATE.sectorIndices.get("NIFTY 50")?.pct ?? 0;
}

function bucketPins(items: NewsItem[], dates: string[]) {
  const out: Record<string, { tag: string; title: string; source: string; link: string }[]> = {};
  for (const h of items) {
    const dStr = istDateStr(Math.floor(new Date(h.time).getTime() / 1000));
    let match: string | null = null;
    for (const dt of dates) {
      if (dt <= dStr) match = dt;
      else break;
    }
    if (!match) continue;
    out[match] = out[match] || [];
    out[match].push({ tag: h.tag[0], title: h.title, source: h.source, link: h.link });
  }
  return out;
}

function buildRelChart(
  aSeries: { dates: string[]; values: number[] } | null,
  bSeries: { dates: string[]; values: number[] } | null,
  items: NewsItem[]
) {
  if (!aSeries || !bSeries) return null;
  const bMap = new Map<string, number>();
  bSeries.dates.forEach((d, i) => bMap.set(d, bSeries.values[i]));
  const commonDates: string[] = [];
  const aVals: number[] = [];
  const bVals: number[] = [];
  for (let i = 0; i < aSeries.dates.length; i++) {
    const dt = aSeries.dates[i];
    const bv = bMap.get(dt);
    if (bv != null) {
      commonDates.push(dt);
      aVals.push(aSeries.values[i]);
      bVals.push(bv);
    }
  }
  if (commonDates.length < 5) return null;
  const slice = Math.min(55, commonDates.length);
  const dates = commonDates.slice(-slice);
  const aS = aVals.slice(-slice);
  const bS = bVals.slice(-slice);
  const a0 = aS[0] || 1;
  const b0 = bS[0] || 1;
  return {
    dates,
    a: aS.map((v) => r2((v / a0) * 100)!),
    b: bS.map((v) => r2((v / b0) * 100)!),
    pins: bucketPins(items, dates),
  };
}

function getStockStats(sym: string) {
  const d = MARKET_STATE.daily.get(sym);
  if (!d || d.close.length < 20) return {};
  const cl = d.close;
  const n = cl.length;
  const dma50Arr = cl.slice(-50);
  const dma50 = dma50Arr.reduce((a, b) => a + b, 0) / dma50Arr.length;
  const volArr = d.volume.slice(-60).filter((v) => v > 0);
  const vol60 = volArr.length ? volArr.reduce((a, b) => a + b, 0) / volArr.length : 0;
  const hiArr = d.high.slice(-250);
  const loArr = d.low.slice(-250);
  return {
    w1: seriesReturn(cl, 5),
    m1: seriesReturn(cl, 21),
    m3: seriesReturn(cl, 63),
    dma50,
    vol60,
    high52: Math.max(...hiArr),
    low52: Math.min(...loArr),
    last_close: cl[n - 1],
  };
}

function buildStockRow(sym: string) {
  const meta = STOCK_MAP[sym];
  const live = MARKET_STATE.stocks.get(sym);
  const st = getStockStats(sym);
  const ltp = live?.ltp ?? st.last_close ?? null;
  const pct = live?.pct ?? 0;
  const vr = live?.volume && st.vol60 ? live.volume / st.vol60 : +(0.8 + ((sym.charCodeAt(0) % 12) * 0.12)).toFixed(2);
  return {
    sym,
    name: meta?.name || sym,
    group: meta?.industry || "Other",
    basic: meta?.basic || meta?.industry || "Equity",
    ltp: r2(ltp),
    pct: r2(pct),
    mcap: meta?.mcap || 0,
    live: Boolean(live),
    w1: r2(st.w1),
    m1: r2(st.m1),
    m3: r2(st.m3),
    above50: ltp != null && st.dma50 != null ? ltp > st.dma50 : null,
    near_high: Boolean(ltp != null && st.high52 != null && ltp >= st.high52 * 0.95),
    vol_ratio: r2(vr),
    high52: r2(st.high52),
    low52: r2(st.low52),
    dma50: r2(st.dma50),
  };
}

function ranksForRange(rng: string) {
  const vals: Record<string, number> = {};
  for (const sec of SECTORS) {
    vals[sec.name] = r2(getSectorMove(sec, rng)) ?? 0;
  }
  const order = Object.keys(vals).sort((a, b) => vals[b] - vals[a]);
  const rk: Record<string, number> = {};
  order.forEach((k, i) => { rk[k] = i + 1; });
  return { rk, vals };
}

function rankHistoryFor(secName: string, weeks = 10) {
  const all = new Map<string, { dates: string[]; values: number[] }>();
  for (const s of SECTORS) {
    const ser = getSectorDailySeries(s);
    if (ser) all.set(s.name, ser);
  }
  const target = all.get(secName);
  if (!target || target.values.length < 25) return [];
  const out: { date: string; rank: number }[] = [];
  for (let w = weeks; w >= 0; w--) {
    const offset = w * 5;
    const endIdx = target.values.length - 1 - offset;
    if (endIdx < 21) continue;
    const vals: Record<string, number> = {};
    for (const [k, s] of all.entries()) {
      const idx = s.values.length - 1 - offset;
      if (idx >= 21) {
        vals[k] = s.values[idx] / s.values[idx - 21] - 1;
      }
    }
    const order = Object.keys(vals).sort((a, b) => vals[b] - vals[a]);
    const pos = order.indexOf(secName);
    if (pos >= 0) {
      out.push({ date: target.dates[endIdx], rank: pos + 1 });
    }
  }
  return out;
}

function computeThemes() {
  const niftyPct = MARKET_STATE.sectorIndices.get("NIFTY 50")?.pct ?? 0;
  const byBasic = new Map<string, { sym: string; pct: number; parent: string }[]>();
  for (const meta of STOCK_LIST) {
    const live = MARKET_STATE.stocks.get(meta.sym);
    if (!live) continue;
    const arr = byBasic.get(meta.basic) || [];
    arr.push({ sym: meta.sym, pct: live.pct, parent: meta.sector });
    byBasic.set(meta.basic, arr);
  }
  const out: { name: string; parent: string; n: number; beat: number; pct: number }[] = [];
  for (const [b, rows] of byBasic.entries()) {
    if (rows.length < 3) continue;
    const mid = median(rows.map((r) => r.pct)) ?? 0;
    if (mid > niftyPct) {
      out.push({
        name: b,
        parent: rows[0].parent,
        n: rows.length,
        beat: rows.filter((r) => r.pct > niftyPct).length,
        pct: r2(mid)!,
      });
    }
  }
  return out.sort((a, b) => b.pct - a.pct).slice(0, 8);
}

export async function getHorizonPayload(rng = "today") {
  const { rk, vals } = ranksForRange(rng);
  const snaps = MARKET_STATE.snaps;
  const firstSec = snaps.length ? snaps[0].sec : {};
  const rkOpenOrder = Object.keys(firstSec).sort((a, b) => firstSec[b] - firstSec[a]);
  const rkOpen: Record<string, number> = {};
  rkOpenOrder.forEach((k, i) => { rkOpen[k] = i + 1; });

  const secs = SECTORS.map((sec) => {
    const mem = membersForSector(sec);
    const size = mem.reduce((acc, s) => acc + (STOCK_MAP[s]?.mcap || 0), 0);
    const ix = MARKET_STATE.sectorIndices.get(sec.index);
    const trail = rng === "today" && snaps.length > 6 ? snaps[snaps.length - 7].sec[sec.name] ?? null : null;
    return {
      name: sec.name,
      index: sec.index,
      group: sec.group,
      v: r2(vals[sec.name]),
      size,
      n: mem.length,
      rank: rk[sec.name],
      rank_open: rkOpen[sec.name] ?? null,
      trail: r2(trail),
      live: Boolean(ix?.live),
      path: rng === "today" ? snaps.map((s) => [s.m, s.sec[sec.name] ?? null]) : [],
    };
  });

  const climb = secs
    .filter((s) => s.rank_open && s.rank)
    .map((s) => ({ name: s.name, from: s.rank_open!, to: s.rank! }));

  const [mkNews, topSecNews] = await Promise.all([
    getMarketNews(),
    Promise.all(secs.slice(0, 4).map((s) => getSectorNews(s.name))),
  ]);
  const combinedNews = [...topSecNews.flat(), ...mkNews].sort(
    (a, b) => new Date(b.time).getTime() - new Date(a.time).getTime()
  );

  const niftyDaily = MARKET_STATE.daily.get("IDX:NIFTY 50");
  let chart = null;
  if (niftyDaily && niftyDaily.close.length > 10) {
    const slice = Math.min(60, niftyDaily.close.length);
    const dates = niftyDaily.dates.slice(-slice);
    const valsC = niftyDaily.close.slice(-slice);
    chart = {
      dates,
      a: valsC.map((v) => r2(v)!),
      pins: bucketPins(combinedNews, dates),
    };
  }

  return {
    range: rng,
    nifty: {
      v: r2(getNiftyMove(rng)),
      last: MARKET_STATE.sectorIndices.get("NIFTY 50")?.last ?? null,
    },
    sectors: secs,
    groups: GROUPS,
    climb,
    themes: rng === "today" ? computeThemes() : [],
    news: combinedNews.slice(0, 14),
    chart,
    snaps: snaps.map((s) => ({ m: s.m, nifty: s.nifty })),
  };
}

export async function getSectorPayload(name: string, rng = "today") {
  const sec = SECTORS.find((s) => s.name.toLowerCase() === name.toLowerCase());
  if (!sec) return { error: "unknown sector" };
  const mem = membersForSector(sec);
  const rows = mem.map((s) => buildStockRow(s)).filter((r) => r.ltp != null);

  const grpMap = new Map<string, typeof rows>();
  for (const r of rows) {
    const arr = grpMap.get(r.group) || [];
    arr.push(r);
    grpMap.set(r.group, arr);
  }
  let glist = Array.from(grpMap.entries()).map(([gName, v]) => ({
    name: gName,
    n: v.length,
    mid: r2(median(v.map((r) => r.pct ?? 0))),
    above50: v.filter((r) => r.above50).length,
    stocks: v.sort((a, b) => (b.mcap || 0) - (a.mcap || 0)),
  }));
  glist.sort((a, b) => b.stocks.reduce((s, r) => s + r.mcap, 0) - a.stocks.reduce((s, r) => s + r.mcap, 0));
  if (glist.length > 6) {
    const rest = glist.slice(5).flatMap((g) => g.stocks);
    glist = [
      ...glist.slice(0, 5),
      {
        name: "Other index members",
        n: rest.length,
        mid: r2(median(rest.map((r) => r.pct ?? 0))),
        above50: rest.filter((r) => r.above50).length,
        stocks: rest,
      },
    ];
  }

  const ix = MARKET_STATE.sectorIndices.get(sec.index);
  const { rk } = ranksForRange("today");
  const firstSec = MARKET_STATE.snaps.length ? MARKET_STATE.snaps[0].sec : {};
  const rkOpenOrder = Object.keys(firstSec).sort((a, b) => firstSec[b] - firstSec[a]);
  const rkOpen = sec.name in firstSec ? rkOpenOrder.indexOf(sec.name) + 1 : null;

  const news = await getSectorNews(sec.name);
  const ser = getSectorDailySeries(sec);
  const niftyD = MARKET_STATE.daily.get("IDX:NIFTY 50");
  const niftySer = niftyD ? { dates: niftyD.dates, values: niftyD.close } : null;

  const avgPe = rows.length
    ? r2(rows.reduce((a, r) => a + (STOCK_MAP[r.sym]?.pe || 22), 0) / rows.length)
    : 24;

  const sortedW1 = rows.filter((r) => r.w1 != null).sort((a, b) => (b.w1 ?? 0) - (a.w1 ?? 0));

  return {
    name: sec.name,
    index: sec.index,
    group: sec.group,
    n: rows.length,
    middle: r2(median(rows.map((r) => r.pct ?? 0))),
    rank: rk[sec.name],
    rank_open: rkOpen,
    rank_hist: rankHistoryFor(sec.name),
    ix: {
      last: ix?.last ?? null,
      pct: ix?.pct ?? 0,
      w1: r2(getSectorMove(sec, "w1")),
      m1: r2(getSectorMove(sec, "m1")),
      m3: r2(getSectorMove(sec, "m3")),
      live: Boolean(ix?.live),
      pe: avgPe,
    },
    nifty: {
      pct: r2(getNiftyMove("today")),
      w1: r2(getNiftyMove("w1")),
      m1: r2(getNiftyMove("m1")),
      m3: r2(getNiftyMove("m3")),
      pe: 22.4,
    },
    groups: glist,
    others: [],
    inside: {
      n: rows.length,
      above50: rows.filter((r) => r.above50).length,
      above50_wk: Math.max(0, rows.filter((r) => r.above50).length - 1),
      rose_week: rows.filter((r) => (r.w1 ?? 0) > 0).length,
      near_high: rows.filter((r) => r.near_high).length,
      busy: rows.filter((r) => (r.vol_ratio ?? 0) >= 1.5).length,
    },
    movers: sortedW1.slice(0, 5),
    laggards: sortedW1.slice(-5).reverse(),
    news,
    chart: buildRelChart(ser, niftySer, news),
  };
}

export async function getStockPayload(symRaw: string) {
  const sym = symRaw.toUpperCase();
  await ensureDaily(sym, `${sym}.NS`, "1y");
  const meta = STOCK_MAP[sym];
  const row = buildStockRow(sym);
  const sec = sectorForStock(sym);
  const peers = sec
    ? membersForSector(sec)
        .map((s) => buildStockRow(s))
        .filter((p) => p.group === row.group && p.ltp != null)
        .sort((a, b) => (b.pct ?? -99) - (a.pct ?? -99))
    : [];

  const against = sec
    ? (
        [
          ["today", "Today"],
          ["w1", "Week"],
          ["m1", "1 month"],
          ["m3", "3 months"],
        ] as const
      ).map(([k, label]) => {
        const a = k === "today" ? row.pct : (row as any)[k];
        const b = r2(getSectorMove(sec, k));
        return { label, stock: a, sector: b, gap: a != null && b != null ? r2(a - b) : null };
      })
    : [];

  let rank: { pos: number; of: number } | null = null;
  if (sec) {
    const allSec = membersForSector(sec)
      .map((s) => buildStockRow(s))
      .filter((r) => r.w1 != null)
      .sort((a, b) => (b.w1 ?? -99) - (a.w1 ?? -99));
    const idx = allSec.findIndex((r) => r.sym === sym);
    if (idx >= 0) rank = { pos: idx + 1, of: allSec.length };
  }

  const h = MARKET_STATE.daily.get(sym);
  const niftyD = MARKET_STATE.daily.get("IDX:NIFTY 50");
  const secSer = sec ? getSectorDailySeries(sec) : null;
  let lines: any = null;
  if (h && h.close.length >= 20) {
    const len = Math.min(63, h.close.length);
    const sDates = h.dates.slice(-len);
    const sCl = h.close.slice(-len);
    const s0 = sCl[0] || 1;
    lines = {
      stock: sCl.map((v) => r2((v / s0) * 100)!),
      m3: {
        stock: row.m3,
        sector: sec ? r2(getSectorMove(sec, "m3")) : null,
        nifty: r2(getNiftyMove("m3")),
      },
    };
    if (niftyD) {
      const nMap = new Map<string, number>();
      niftyD.dates.forEach((d, i) => nMap.set(d, niftyD.close[i]));
      let lastN = niftyD.close[niftyD.close.length - 1];
      const nVals = sDates.map((d) => {
        const v = nMap.get(d);
        if (v != null) lastN = v;
        return lastN;
      });
      const n0 = nVals[0] || 1;
      lines.nifty = nVals.map((v) => r2((v / n0) * 100)!);
    }
    if (secSer) {
      const scMap = new Map<string, number>();
      secSer.dates.forEach((d, i) => scMap.set(d, secSer.values[i]));
      let lastS = secSer.values[secSer.values.length - 1];
      const scVals = sDates.map((d) => {
        const v = scMap.get(d);
        if (v != null) lastS = v;
        return lastS;
      });
      const sc0 = scVals[0] || 1;
      lines.sector = scVals.map((v) => r2((v / sc0) * 100)!);
    }
  }

  const news = await getStockNews(sym, meta?.name);
  const st = getStockStats(sym);
  const live = MARKET_STATE.stocks.get(sym);
  const stockSer = h ? { dates: h.dates, values: h.close } : null;
  const niftySer = niftyD ? { dates: niftyD.dates, values: niftyD.close } : null;

  return {
    sym,
    row,
    cls: {
      sector: meta?.sector || null,
      industry: meta?.industry || null,
      basic: meta?.basic || null,
      pe: meta?.pe || null,
      mcap: meta?.mcap || null,
      delivery: meta?.delivery ?? 48.5,
      high52: row.high52,
      low52: row.low52,
      name: meta?.name || sym,
    },
    sector: sec ? { name: sec.name, index: sec.index } : null,
    peers,
    against,
    rank,
    lines,
    news,
    volume: {
      today: live?.volume ?? null,
      normal: r2(st.vol60),
      ratio: row.vol_ratio,
    },
    delivery: meta?.delivery ?? 48.5,
    dma50: row.dma50,
    chart: buildRelChart(stockSer, niftySer, news),
  };
}

export function searchUniverse(qRaw: string) {
  const q = qRaw.trim().toUpperCase();
  if (!q) return [];
  const out: any[] = [];
  for (const s of SECTORS) {
    if (s.name.toUpperCase().includes(q) || s.index.toUpperCase().includes(q)) {
      out.push({ type: "sector", name: s.name });
    }
  }
  for (const meta of STOCK_LIST) {
    if (meta.sym.includes(q) || meta.name.toUpperCase().includes(q)) {
      const live = MARKET_STATE.stocks.get(meta.sym);
      out.push({ type: "stock", sym: meta.sym, name: meta.name, pct: live?.pct ?? null });
    }
    if (out.length >= 15) break;
  }
  return out;
}

export function getTickPayload(syms: string[]) {
  const stocks: Record<string, { ltp: number | null; pct: number | null }> = {};
  for (const s of syms) {
    const live = MARKET_STATE.stocks.get(s.toUpperCase());
    if (live) {
      stocks[s.toUpperCase()] = { ltp: live.ltp, pct: live.pct };
    }
  }
  const sectors: Record<string, { v: number | null; last: number | null }> = {};
  for (const sec of SECTORS) {
    const ix = MARKET_STATE.sectorIndices.get(sec.index);
    sectors[sec.name] = { v: ix?.pct ?? null, last: ix?.last ?? null };
  }
  const nifty = MARKET_STATE.sectorIndices.get("NIFTY 50");
  return {
    stocks,
    sectors,
    nifty: { v: nifty?.pct ?? null, last: nifty?.last ?? null },
    time: MARKET_STATE.time,
    market: marketStatus(),
  };
}

export async function getLiveQuote(symRaw: string) {
  const sym = symRaw.toUpperCase();
  const provider = brokerManager.getEffectiveProvider();
  const idx = MARKET_STATE.smIndices[sym];
  if (idx) return { ltp: idx.ltp, time: Math.floor(Date.now() / 1000), prev: idx.prev, source: provider };
  const live = MARKET_STATE.stocks.get(sym);
  if (live) {
    return {
      ltp: live.ltp,
      time: Math.floor(Date.now() / 1000),
      prev: live.prev,
      ...(live.vwap ? { vwap: live.vwap } : {}),
      source: provider,
    };
  }
  return { ltp: BASE_PRICES[sym] || 1000, time: Math.floor(Date.now() / 1000), prev: BASE_PRICES[sym] || 1000, source: "seed" };
}
