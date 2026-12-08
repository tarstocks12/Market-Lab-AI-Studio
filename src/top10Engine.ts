import {
  MARKET_STATE,
  formatShortSessionDate,
  saveDailySeries,
  type DailySeries,
} from "./market.ts";
import {
  STOCK_LIST,
  istDateStr,
  marketStatus,
  type StockMeta,
} from "./universe.ts";
import { readSmc, type Candle, type DailyLevels } from "./smc.ts";
import { brokerManager } from "../server/brokers/brokerManager.ts";
import { aggregateDailyCandles } from "../server/brokers/upstoxAdapter.ts";
import { readUpstoxCachedSeries } from "../server/brokers/upstoxCache.ts";

export type Top10EngineMode = "combined" | "laya" | "smc_momentum";
export type Top10Direction = "BULL" | "BEAR";
export type Top10Regime = "Trend Continuation" | "Pullback Entry" | "Reversal Turn";
export type Top10Conviction = "Institutional" | "High" | "Moderate";

export interface Top10Alert {
  rank: number;
  sym: string;
  name: string;
  sector: string;
  direction: Top10Direction;
  setupScore: number;
  regime: Top10Regime;
  conviction: Top10Conviction;
  ltp: number;
  entryClose: number;
  prevClose: number;
  dayPct: number;
  volRatio: number;
  atr14: number;
  atrPct: number;
  stopLoss: number;
  targetPrice: number;
  riskReward: number;
  emaAlignment: string;
  weeklyTrend: "BULL" | "BEAR" | "NEUTRAL";
  rsi14: number;
  wt1: number;
  wt2: number;
  distEma20Atr: number;
  rs5d: number;
  rs21d: number;
  sectorRs5d: number;
  smcStruct: string | null;
  smcZone: string | null;
  liqTag: string | null;
  followThroughProb: number;
  trapRisk: number;
  choiceConfidence: number;
  pillarsAligned: number;
  signalSummary: string;
  signalDate: string;
  triggerTime: string;
}

export interface Top10EvaluationResult {
  signalDate: string;
  signalDateLabel: string;
  forecastLabel: string;
  market: "open" | "pre-open" | "closed";
  sessionPhase: string;
  engineMode: Top10EngineMode;
  datafeed: string;
  generatedAt: string;
  universeScanned: number;
  qualifiedBull: number;
  qualifiedBear: number;
  abstainedCount: number;
  bullAlerts: Top10Alert[];
  bearAlerts: Top10Alert[];
}

export interface Top10RankedCandidates {
  signalDate: string;
  universeScanned: number;
  qualifiedBull: number;
  qualifiedBear: number;
  abstainedCount: number;
  bullCandidates: Top10Alert[];
  bearCandidates: Top10Alert[];
}

const TEMP_CHOICE = 0.85;
const TEMP_NOUL = 0.92;
const PICKS_PER_SIDE = 10;

let cachedDailyPreloadedAt = 0;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function r2(v: number): number {
  return Math.round(v * 100) / 100;
}

function median(arr: number[]): number {
  if (!arr.length) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function sigmoidWithTemp(logit: number, temp: number): number {
  const z = clamp(logit / Math.max(0.05, temp), -12, 12);
  return 1 / (1 + Math.exp(-z));
}

function softmaxWithTemp<T extends string>(logits: Record<T, number>, temp: number): Record<T, number> {
  const keys = Object.keys(logits) as T[];
  const safeT = Math.max(0.05, temp);
  const scaled = keys.map((k) => logits[k] / safeT);
  const maxL = Math.max(...scaled);
  const exps = scaled.map((v) => Math.exp(v - maxL));
  const sum = exps.reduce((a, b) => a + b, 0) || 1;
  const out = {} as Record<T, number>;
  keys.forEach((k, i) => {
    out[k] = exps[i] / sum;
  });
  return out;
}

export function parseTop10EngineMode(raw: unknown): Top10EngineMode {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "laya" || s === "laya_calibrated") return "laya";
  if (s === "smc" || s === "smc_momentum") return "smc_momentum";
  return "combined";
}

/**
 * Synchronously loads any disk-cached Upstox 1D daily series into MARKET_STATE.daily
 * with zero API calls so both live Top 10 and the 30-day walk-forward audit use real exchange OHLCV.
 */
export function preloadCachedUpstoxDaily(force = false): void {
  if (!force && Date.now() - cachedDailyPreloadedAt < 120_000) return;
  cachedDailyPreloadedAt = Date.now();

  const niftyCur = MARKET_STATE.daily.get("IDX:NIFTY 50");
  if (!niftyCur || !niftyCur.live || niftyCur.source !== "upstox_readonly" || niftyCur.candles.length < 110) {
    const cachedNifty = readUpstoxCachedSeries("NIFTY", "1d");
    if (cachedNifty && cachedNifty.candles.length >= 25 && cachedNifty.candles.length > (niftyCur?.source === "upstox_readonly" ? niftyCur.candles.length : 0)) {
      saveDailySeries("IDX:NIFTY 50", cachedNifty.candles, true, "upstox_readonly");
    }
  }

  for (const meta of STOCK_LIST) {
    const cur = MARKET_STATE.daily.get(meta.sym);
    if (cur && cur.live && cur.source === "upstox_readonly" && cur.candles.length >= 110) continue;
    const cached = readUpstoxCachedSeries(meta.sym, "1d");
    if (cached && cached.candles.length >= 25 && cached.candles.length > (cur?.source === "upstox_readonly" ? cur.candles.length : 0)) {
      saveDailySeries(meta.sym, cached.candles, true, "upstox_readonly");
    }
  }
}

/**
 * Returns a strictly causal slice of daily candles for `key`.
 * - If `asOfDate` is supplied: strictly candles with date <= `asOfDate` (ZERO look-ahead).
 * - If `asOfDate` is omitted (live/EOD): uses all daily candles and appends today's active spark bar
 *   if `MARKET_STATE.spark` already has a newer trading date than the settled 1D series.
 */
export function getCausalDailyCandles(
  dailyKey: string,
  sparkKey: string | null,
  asOfDate?: string
): { candles: Candle[]; dates: string[] } | null {
  const series: DailySeries | undefined = MARKET_STATE.daily.get(dailyKey);
  if (!series || !series.candles.length) return null;

  if (asOfDate) {
    // Strictly causal slice: NEVER inspect any bar with date > asOfDate
    let endIdx = -1;
    for (let i = series.dates.length - 1; i >= 0; i--) {
      if (series.dates[i] <= asOfDate) {
        endIdx = i;
        break;
      }
    }
    if (endIdx < 20) return null;
    return {
      candles: series.candles.slice(0, endIdx + 1),
      dates: series.dates.slice(0, endIdx + 1),
    };
  }

  // Live / EOD mode: clone and optionally append today's active session candle from MARKET_STATE.spark
  const candles = series.candles.slice();
  const dates = series.dates.slice();
  if (sparkKey) {
    const sp = MARKET_STATE.spark.get(sparkKey);
    const activeDate = sp?.sessionDate || MARKET_STATE.activeSessionDate;
    const lastDate = dates[dates.length - 1];
    if (sp && sp.ltp > 0 && sp.open > 0 && activeDate) {
      const todayBar: Candle = {
        time: sp.time || Math.floor(Date.parse(`${activeDate}T10:00:00Z`) / 1000),
        open: sp.open,
        high: Math.max(sp.high || sp.ltp, sp.open, sp.ltp),
        low: Math.min(sp.low || sp.ltp, sp.open, sp.ltp),
        close: sp.ltp,
        volume: sp.volume && sp.volume > 0 ? sp.volume : (candles[candles.length - 1]?.volume || 0),
      };
      if (activeDate > lastDate) {
        candles.push(todayBar);
        dates.push(activeDate);
      } else if (activeDate === lastDate) {
        candles[candles.length - 1] = todayBar;
      }
    }
  }

  if (candles.length < 21) return null;
  return { candles, dates };
}

function calcEmaSeries(values: number[], period: number): number[] {
  const n = values.length;
  const out = new Array<number>(n);
  if (!n) return out;
  const k = 2 / (period + 1);
  let ema = values[0];
  out[0] = ema;
  for (let i = 1; i < n; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

function calcAtr14(candles: Candle[]): number {
  const n = candles.length;
  if (n < 2) return Math.max(0.5, (candles[0]?.close || 100) * 0.015);
  const trs: number[] = [];
  const start = Math.max(1, n - 20);
  for (let i = start; i < n; i++) {
    const c = candles[i];
    const pc = candles[i - 1].close;
    const tr = Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
    trs.push(tr);
  }
  const slice = trs.slice(-14);
  const avg = slice.reduce((a, b) => a + b, 0) / Math.max(1, slice.length);
  return Math.max(candles[n - 1].close * 0.005, avg);
}

function calcRsi14(closes: number[]): number {
  const n = closes.length;
  if (n < 15) return 50;
  let gain = 0;
  let loss = 0;
  const start = Math.max(1, n - 28);
  for (let i = start; i < start + 14 && i < n; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) gain += d;
    else loss -= d;
  }
  let avgG = gain / 14;
  let avgL = loss / 14;
  for (let i = start + 14; i < n; i++) {
    const d = closes[i] - closes[i - 1];
    avgG = (avgG * 13 + (d > 0 ? d : 0)) / 14;
    avgL = (avgL * 13 + (d < 0 ? -d : 0)) / 14;
  }
  if (avgL < 1e-9) return 100;
  const rs = avgG / avgL;
  return 100 - 100 / (1 + rs);
}

/**
 * Classic causal WaveTrend oscillator (LazyBear parameters n1=10, n2=21).
 */
function calcWaveTrend(candles: Candle[]): { wt1: number; wt2: number; prevWt1: number; prevWt2: number } {
  const n = candles.length;
  if (n < 25) return { wt1: 0, wt2: 0, prevWt1: 0, prevWt2: 0 };
  const hlc3 = candles.map((c) => (c.high + c.low + c.close) / 3);
  const esa = calcEmaSeries(hlc3, 10);
  const absDiff = hlc3.map((v, i) => Math.abs(v - esa[i]));
  const d = calcEmaSeries(absDiff, 10);
  const ci = hlc3.map((v, i) => (d[i] > 1e-6 ? (v - esa[i]) / (0.015 * d[i]) : 0));
  const wt1Arr = calcEmaSeries(ci, 21);
  const wt2Arr = wt1Arr.map((_, i) => {
    const from = Math.max(0, i - 3);
    let sum = 0;
    for (let j = from; j <= i; j++) sum += wt1Arr[j];
    return sum / (i - from + 1);
  });
  return {
    wt1: wt1Arr[n - 1],
    wt2: wt2Arr[n - 1],
    prevWt1: wt1Arr[n - 2],
    prevWt2: wt2Arr[n - 2],
  };
}

function pctReturn(closes: number[], lookback: number): number {
  const n = closes.length;
  if (n <= lookback) return 0;
  const base = closes[n - 1 - lookback];
  if (!base || base <= 0) return 0;
  return ((closes[n - 1] / base) - 1) * 100;
}

function buildIntraday5mCandlesForLive(sym: string): Candle[] {
  const sp = MARKET_STATE.spark.get(`${sym}.NS`);
  if (!sp || !sp.timestamps || sp.timestamps.length < 15) return [];
  const buckets = new Map<number, Candle>();
  for (let i = 0; i < sp.timestamps.length; i++) {
    const t = sp.timestamps[i];
    const c = sp.closes[i];
    if (!Number.isFinite(c) || c <= 0) continue;
    const o = sp.opens && Number.isFinite(sp.opens[i]) && sp.opens[i] > 0 ? sp.opens[i] : c;
    const h = sp.highs && Number.isFinite(sp.highs[i]) && sp.highs[i] > 0 ? Math.max(sp.highs[i], o, c) : Math.max(o, c);
    const l = sp.lows && Number.isFinite(sp.lows[i]) && sp.lows[i] > 0 ? Math.min(sp.lows[i], o, c) : Math.min(o, c);
    const v = sp.volumes && Number.isFinite(sp.volumes[i]) ? Math.max(0, sp.volumes[i]) : 0;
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
  return Array.from(buckets.values()).sort((a, b) => a.time - b.time);
}

/**
 * Core strictly-causal multi-factor evaluation across all symbols in STOCK_LIST.
 * - Live / EOD: pass `asOfDate = undefined`
 * - Walk-forward audit: pass `asOfDate = D[k-1]` (zero look-ahead guaranteed)
 */
export function evaluateTop10Candidates(
  engineMode: Top10EngineMode = "combined",
  asOfDate?: string
): Top10RankedCandidates {
  preloadCachedUpstoxDaily();

  const niftyData = getCausalDailyCandles("IDX:NIFTY 50", asOfDate ? null : "^NSEI", asOfDate);
  const niftyCloses = niftyData ? niftyData.candles.map((c) => c.close) : [];
  const niftyRet5d = pctReturn(niftyCloses, 5);
  const niftyRet21d = pctReturn(niftyCloses, 21);

  const effectiveSignalDate =
    asOfDate ||
    (niftyData ? niftyData.dates[niftyData.dates.length - 1] : MARKET_STATE.activeSessionDate);

  // Pre-slice causal candles for every stock once and compute causal sector 5D returns
  const stockSlices = new Map<string, { meta: StockMeta; candles: Candle[]; dates: string[]; ret5d: number; ret21d: number }>();
  const sectorRet5dBuckets = new Map<string, number[]>();

  for (const meta of STOCK_LIST) {
    const sliced = getCausalDailyCandles(meta.sym, asOfDate ? null : `${meta.sym}.NS`, asOfDate);
    if (!sliced || sliced.candles.length < 25) continue;
    // If auditing a specific date, ensure the stock actually traded within 2 days of asOfDate
    const lastBarDate = sliced.dates[sliced.dates.length - 1];
    if (asOfDate && lastBarDate !== asOfDate) {
      const gapDays = (Date.parse(`${asOfDate}T00:00:00Z`) - Date.parse(`${lastBarDate}T00:00:00Z`)) / 86_400_000;
      if (gapDays > 4) continue;
    }
    const cl = sliced.candles.map((c) => c.close);
    const ret5d = pctReturn(cl, 5);
    const ret21d = pctReturn(cl, 21);
    stockSlices.set(meta.sym, { meta, candles: sliced.candles, dates: sliced.dates, ret5d, ret21d });

    const arr = sectorRet5dBuckets.get(meta.smSector) || [];
    arr.push(ret5d);
    sectorRet5dBuckets.set(meta.smSector, arr);
  }

  const sectorRsMap = new Map<string, number>();
  for (const [sec, vals] of sectorRet5dBuckets.entries()) {
    sectorRsMap.set(sec, median(vals) - niftyRet5d);
  }

  const isLiveRun = !asOfDate;
  const triggerTime = isLiveRun
    ? MARKET_STATE.sessionPhase === "live"
      ? new Date().toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" }) + " IST"
      : "15:30 IST · EOD"
    : "15:30 IST · EOD";

  const bullRaw: Top10Alert[] = [];
  const bearRaw: Top10Alert[] = [];
  let abstainedCount = 0;

  for (const { meta, candles, dates, ret5d, ret21d } of stockSlices.values()) {
    const n = candles.length;
    const last = candles[n - 1];
    const prev = candles[n - 2];
    if (!last || !prev || last.close <= 0 || prev.close <= 0) continue;

    const closes = candles.map((c) => c.close);
    const ema20Arr = calcEmaSeries(closes, 20);
    const ema50Arr = calcEmaSeries(closes, 50);
    const ema200Arr = calcEmaSeries(closes, Math.min(200, Math.max(50, n - 1)));

    const ema20 = ema20Arr[n - 1];
    const ema20Prev = ema20Arr[n - 2];
    const ema50 = ema50Arr[n - 1];
    const ema200 = ema200Arr[n - 1];
    const atr14 = calcAtr14(candles);
    const atrPct = (atr14 / last.close) * 100;
    const rsi14 = calcRsi14(closes);
    const { wt1, wt2, prevWt1, prevWt2 } = calcWaveTrend(candles);
    const distEma20Atr = (last.close - ema20) / Math.max(atr14, 0.01);
    const dayPct = ((last.close / prev.close) - 1) * 100;

    // 1. Weekly (1W) resampled strictly from causal 1D slice
    const weekly = aggregateDailyCandles(candles, "1w");
    let weeklyTrend: "BULL" | "BEAR" | "NEUTRAL" = "NEUTRAL";
    let weeklyRsi = 50;
    if (weekly.length >= 12) {
      const wCloses = weekly.map((c) => c.close);
      const wEma10 = calcEmaSeries(wCloses, 10).at(-1)!;
      const wEma20 = calcEmaSeries(wCloses, 20).at(-1)!;
      const wLast = wCloses[wCloses.length - 1];
      weeklyRsi = calcRsi14(wCloses);
      if (wLast > wEma10 && wEma10 >= wEma20 * 0.995) weeklyTrend = "BULL";
      else if (wLast < wEma10 && wEma10 <= wEma20 * 1.005) weeklyTrend = "BEAR";
    }

    // 2. Volume & Relative Volume (RVOL)
    const priorVols = candles
      .slice(Math.max(0, n - 21), n - 1)
      .map((c) => c.volume)
      .filter((v) => Number.isFinite(v) && v > 0);
    const avgVol20 = priorVols.length ? priorVols.reduce((a, b) => a + b, 0) / priorVols.length : 0;
    const volRatio = avgVol20 > 0 && last.volume > 0 ? last.volume / avgVol20 : 1.0;

    const barRange = Math.max(0.01, last.high - last.low);
    const closePosInBar = (last.close - last.low) / barRange; // 0 = low, 1 = high
    const bullBarAccum = closePosInBar >= 0.58 && last.close >= last.open * 0.997;
    const bearBarDistrib = closePosInBar <= 0.42 && last.close <= last.open * 1.003;

    // 3. SMC & Liquidity Position (w = 3 to prevent minor late-day ticks from inverting trends)
    const prevDayLevels: DailyLevels = {
      pdh: prev.high,
      pdl: prev.low,
      pdc: prev.close,
      range: atrPct,
    };
    const smcDaily = readSmc(candles.slice(-90), 3, prevDayLevels);
    const live5m = isLiveRun ? buildIntraday5mCandlesForLive(meta.sym) : [];
    const smcIntra = live5m.length >= 16 ? readSmc(live5m, 3, prevDayLevels) : null;
    const primarySmc = smcIntra || smcDaily;

    const struct = primarySmc?.structure.last || smcDaily?.structure.last || null;
    const ob = primarySmc?.order_blocks[0] || smcDaily?.order_blocks[0] || null;
    const fvg = primarySmc?.fvgs[0] || smcDaily?.fvgs[0] || null;

    // PDH / PDL sweep + hold vs rejection
    const pdhSweepHold = last.high > prev.high && last.close >= prev.high * 0.998;
    const pdhSweepReject = last.high > prev.high && last.close < prev.high * 0.996 && closePosInBar < 0.48;
    const pdlSweepReclaim = last.low < prev.low && last.close > prev.low * 1.002 && closePosInBar > 0.52;
    const pdlSweepBreak = last.low < prev.low && last.close <= prev.low * 1.002;

    let liqTag: string | null = null;
    if (pdhSweepHold && pdlSweepReclaim) liqTag = "PDH + PDL sweep";
    else if (pdhSweepHold) liqTag = "PDH breakout hold";
    else if (pdhSweepReject) liqTag = "PDH sweep reject";
    else if (pdlSweepReclaim) liqTag = "PDL sweep reclaim";
    else if (pdlSweepBreak) liqTag = "PDL breakdown";
    else if (primarySmc?.liquidity.swept.length) liqTag = `${primarySmc.liquidity.swept.join(" + ")} swept`;

    // 4. Relative Strength vs Nifty & Sector Tailwind
    const rs5d = ret5d - niftyRet5d;
    const rs21d = ret21d - niftyRet21d;
    const sectorRs5d = sectorRsMap.get(meta.smSector) ?? 0;

    // 5. Evaluate BOTH directional edges causally, then choose ONE unambiguous direction
    const emaBullStack = last.close > ema20 && ema20 > ema50 && ema50 > ema200;
    const emaBullPartial = last.close > ema20 && (ema20 > ema20Prev || last.close > ema50);
    const emaBearStack = last.close < ema20 && ema20 < ema50 && ema50 < ema200;
    const emaBearPartial = last.close < ema20 && (ema20 < ema20Prev || last.close < ema50);

    const wtBullCross = wt1 > wt2 && prevWt1 <= prevWt2 && wt1 < 35;
    const wtBearCross = wt1 < wt2 && prevWt1 >= prevWt2 && wt1 > -35;
    const wtBullMom = wt1 > wt2 && wt1 > -50 && wt1 < 55;
    const wtBearMom = wt1 < wt2 && wt1 < 50 && wt1 > -55;

    const bullExhausted = distEma20Atr > 3.5 || (rsi14 > 78 && wt1 > 65) || dayPct > 9.5;
    const bearExhausted = distEma20Atr < -3.5 || (rsi14 < 22 && wt1 < -65) || dayPct < -9.5;

    // Directional Pillar Scores (0..100 each)
    const calcSideMetrics = (dir: Top10Direction) => {
      const isBull = dir === "BULL";
      const exhausted = isBull ? bullExhausted : bearExhausted;

      // Factor 1: MTF Momentum & Mean-Reversion Balance (0..100)
      let mtf = 42;
      if (isBull) {
        if (emaBullStack) mtf += 24;
        else if (emaBullPartial) mtf += 14;
        else if (last.close < ema50 && last.close < ema20) mtf -= 14;
        if (weeklyTrend === "BULL") mtf += 14;
        else if (weeklyTrend === "BEAR") mtf -= 10;
        if (rsi14 >= 50 && rsi14 <= 69) mtf += 10;
        else if (rsi14 >= 38 && rsi14 < 50 && wtBullCross) mtf += 9;
        else if (rsi14 > 74) mtf -= 12;
        if (wtBullCross) mtf += 10;
        else if (wtBullMom) mtf += 6;
        else if (wt1 < wt2) mtf -= 7;
        // Ideal pullback distance to EMA20: 0.1 to 2.0 ATR
        if (distEma20Atr >= -0.35 && distEma20Atr <= 2.1) mtf += 6;
        else if (distEma20Atr > 2.75) mtf -= 12;
      } else {
        if (emaBearStack) mtf += 24;
        else if (emaBearPartial) mtf += 14;
        else if (last.close > ema50 && last.close > ema20) mtf -= 14;
        if (weeklyTrend === "BEAR") mtf += 14;
        else if (weeklyTrend === "BULL") mtf -= 10;
        if (rsi14 <= 50 && rsi14 >= 31) mtf += 10;
        else if (rsi14 > 50 && rsi14 <= 62 && wtBearCross) mtf += 9;
        else if (rsi14 < 26) mtf -= 12;
        if (wtBearCross) mtf += 10;
        else if (wtBearMom) mtf += 6;
        else if (wt1 > wt2) mtf -= 7;
        if (distEma20Atr <= 0.35 && distEma20Atr >= -2.1) mtf += 6;
        else if (distEma20Atr < -2.75) mtf -= 12;
      }
      mtf = clamp(mtf, 5, 100);

      // Factor 2: Volume & RVOL (0..100)
      let volSc = 45;
      const barAligned = isBull ? bullBarAccum : bearBarDistrib;
      const barOpposite = isBull ? bearBarDistrib : bullBarAccum;
      if (volRatio >= 1.8 && barAligned) volSc = 92;
      else if (volRatio >= 1.3 && barAligned) volSc = 80;
      else if (volRatio >= 1.05 && barAligned) volSc = 66;
      else if (barAligned) volSc = 56;
      else if (volRatio >= 1.4 && barOpposite) volSc = 22;
      else if (barOpposite) volSc = 32;

      // Factor 3: SMC & Liquidity (0..100)
      let smcSc = 46;
      const structAligned = Boolean(struct && ((isBull && struct.dir === "bull") || (!isBull && struct.dir === "bear")));
      const structConflict = Boolean(struct && ((isBull && struct.dir === "bear") || (!isBull && struct.dir === "bull")));
      if (structAligned) smcSc += struct?.type === "CHoCH" ? 20 : 18;
      else if (structConflict) smcSc -= 16;

      const obSupport = Boolean(
        ob &&
          ((isBull && ob.dir > 0 && ob.dist_pct <= 0.5 && ob.dist_pct >= -4.5) ||
            (!isBull && ob.dir < 0 && ob.dist_pct >= -0.5 && ob.dist_pct <= 4.5))
      );
      const fvgSupport = Boolean(
        fvg &&
          ((isBull && fvg.dir > 0 && Math.abs(fvg.dist_pct) <= 4.0) ||
            (!isBull && fvg.dir < 0 && Math.abs(fvg.dist_pct) <= 4.0))
      );
      if (obSupport) smcSc += ob?.tested === false ? 15 : 10;
      if (fvgSupport) smcSc += 10;

      const liqAligned = isBull ? (pdhSweepHold || pdlSweepReclaim) : (pdlSweepBreak || pdhSweepReject);
      const liqAgainst = isBull ? pdhSweepReject : pdlSweepReclaim;
      if (liqAligned) smcSc += 14;
      else if (liqAgainst) smcSc -= 14;
      smcSc = clamp(smcSc, 5, 100);

      // Factor 4: Relative Strength vs Nifty & Sector Tailwind (0..100)
      const dirRs5 = isBull ? rs5d : -rs5d;
      const dirRs21 = isBull ? rs21d : -rs21d;
      const dirSecRs = isBull ? sectorRs5d : -sectorRs5d;
      let rsSc = 48;
      rsSc += clamp(dirRs5 * 4.5, -18, 22);
      rsSc += clamp(dirRs21 * 1.8, -14, 16);
      rsSc += clamp(dirSecRs * 5.0, -14, 16);
      rsSc = clamp(rsSc, 5, 100);

      // 5 independent evidence pillars count
      const pMtf = mtf >= 64;
      const pVol = volSc >= 62;
      const pSmc = structAligned || obSupport || fvgSupport || liqAligned;
      const pRs = dirRs5 > 0.35 || dirRs21 > 1.0;
      const pSec = dirSecRs > -0.15;
      const pillarsAligned = (pMtf ? 1 : 0) + (pVol ? 1 : 0) + (pSmc ? 1 : 0) + (pRs ? 1 : 0) + (pSec ? 1 : 0);

      // Factor 5: Laya RLCD Calibrated Heads (Follow-Through %, Trap Risk %, Choice Confidence %)
      const regimeLogits: Record<Top10Regime | "Chop / Abstain", number> = {
        "Trend Continuation":
          -0.35 +
          (mtf >= 72 ? 1.15 : mtf >= 58 ? 0.45 : -0.75) +
          (structAligned && struct?.type === "BOS" ? 0.75 : 0) +
          (dirRs5 > 0.5 ? 0.5 : -0.25) +
          (volSc >= 66 ? 0.45 : -0.2) -
          (exhausted ? 1.6 : 0),
        "Pullback Entry":
          -0.45 +
          ((isBull ? emaBullPartial : emaBearPartial) ? 0.75 : -0.5) +
          (Math.abs(distEma20Atr) <= 1.25 ? 0.85 : -0.35) +
          (obSupport || fvgSupport ? 0.85 : -0.2) +
          (dirSecRs > 0 ? 0.35 : -0.2) -
          (exhausted ? 1.2 : 0),
        "Reversal Turn":
          -0.65 +
          ((isBull ? pdlSweepReclaim || wtBullCross : pdhSweepReject || wtBearCross) ? 1.3 : -0.65) +
          (structAligned && struct?.type === "CHoCH" ? 0.95 : -0.2) +
          (volSc >= 64 ? 0.4 : -0.2) -
          (exhausted ? 1.0 : 0),
        "Chop / Abstain":
          -0.25 +
          (structConflict ? 1.05 : -0.3) +
          (exhausted ? 1.85 : 0) +
          (barOpposite ? 0.75 : -0.25) +
          (pillarsAligned <= 1 ? 1.35 : pillarsAligned === 2 ? 0.45 : -0.7) +
          (Math.abs(dayPct) < 0.15 && volRatio < 0.85 ? 0.65 : 0),
      };

      const probs = softmaxWithTemp(regimeLogits, TEMP_CHOICE);
      let topRegime: Top10Regime | "Chop / Abstain" = "Chop / Abstain";
      let bestProb = -1;
      for (const k of Object.keys(probs) as (Top10Regime | "Chop / Abstain")[]) {
        if (probs[k] > bestProb) {
          bestProb = probs[k];
          topRegime = k;
        }
      }

      const ftLogit =
        -0.55 +
        (mtf - 50) * 0.032 +
        (volSc - 50) * 0.018 +
        (smcSc - 50) * 0.022 +
        (rsSc - 50) * 0.02 +
        (pillarsAligned >= 4 ? 0.65 : pillarsAligned === 3 ? 0.25 : -0.55) -
        (exhausted ? 1.45 : 0);

      const trapLogit =
        -0.5 +
        (structConflict ? 0.95 : -0.3) +
        (exhausted ? 1.75 : 0) +
        (barOpposite ? 0.85 : -0.3) +
        (dirSecRs < -0.8 ? 0.65 : -0.2) +
        (pillarsAligned <= 1 ? 1.0 : pillarsAligned >= 4 ? -0.55 : 0) +
        (Math.abs(distEma20Atr) > 2.6 ? 0.75 : 0);

      const followThroughProb = Math.round(sigmoidWithTemp(ftLogit, TEMP_NOUL) * 100);
      const trapRisk = Math.round(sigmoidWithTemp(trapLogit, TEMP_NOUL) * 100);
      const choiceConfidence = Math.round(bestProb * 100);

      // Engine-mode specific composite setupScore (0..100)
      let setupScore = 0;
      if (engineMode === "laya") {
        setupScore =
          followThroughProb * 0.42 +
          (100 - trapRisk) * 0.28 +
          choiceConfidence * 0.14 +
          mtf * 0.1 +
          rsSc * 0.06;
      } else if (engineMode === "smc_momentum") {
        setupScore =
          smcSc * 0.34 +
          volSc * 0.22 +
          rsSc * 0.22 +
          mtf * 0.14 +
          followThroughProb * 0.08;
      } else {
        // Combined Multi-Factor (35% MTF + 15% RVOL + 20% SMC + 15% RS/Sector + 15% Laya)
        const layaBlend = followThroughProb * 0.62 + (100 - trapRisk) * 0.38;
        setupScore = mtf * 0.35 + volSc * 0.15 + smcSc * 0.20 + rsSc * 0.15 + layaBlend * 0.15;
      }
      setupScore = r2(clamp(setupScore, 1, 99.5));

      const abstained =
        exhausted ||
        topRegime === "Chop / Abstain" ||
        pillarsAligned <= 1 ||
        trapRisk >= (engineMode === "laya" ? 50 : 58) ||
        followThroughProb < (engineMode === "laya" ? 54 : 48) ||
        setupScore < 52;

      return {
        dir,
        setupScore,
        mtf,
        volSc,
        smcSc,
        rsSc,
        pillarsAligned,
        followThroughProb,
        trapRisk,
        choiceConfidence,
        regime: (topRegime === "Chop / Abstain" ? "Pullback Entry" : topRegime) as Top10Regime,
        abstained,
        structAligned,
        obSupport,
        fvgSupport,
        liqAligned,
      };
    };

    const bullM = calcSideMetrics("BULL");
    const bearM = calcSideMetrics("BEAR");

    // Unambiguous single direction per symbol: pick strictly stronger side, abstain if conflicting or weak
    const chosen = bullM.setupScore >= bearM.setupScore ? bullM : bearM;
    const other = chosen.dir === "BULL" ? bearM : bullM;
    const edgeGap = chosen.setupScore - other.setupScore;

    if (chosen.abstained || edgeGap < 4.5) {
      abstainedCount++;
      continue;
    }

    const isBull = chosen.dir === "BULL";
    const entryClose = r2(last.close);
    const slDist = Math.max(atr14 * 1.45, entryClose * 0.01);
    const tgtDist = Math.max(atr14 * 2.9, slDist * 1.9);
    const stopLoss = r2(isBull ? Math.max(0.5, entryClose - slDist) : entryClose + slDist);
    const targetPrice = r2(isBull ? entryClose + tgtDist : Math.max(0.5, entryClose - tgtDist));
    const riskReward = r2(Math.abs(targetPrice - entryClose) / Math.max(0.01, Math.abs(entryClose - stopLoss)));

    const emaAlignment = isBull
      ? emaBullStack
        ? "EMA 20>50>200"
        : last.close > ema20
          ? "Above EMA20"
          : "Reclaim EMA20"
      : emaBearStack
        ? "EMA 20<50<200"
        : last.close < ema20
          ? "Below EMA20"
          : "Reject EMA20";

    const smcStruct = struct ? `${struct.type} ${struct.dir === "bull" ? "↑" : "↓"}` : null;
    const smcZone = ob
      ? `OB ${Math.abs(ob.dist_pct).toFixed(1)}% ${ob.dist_pct < 0 ? "below" : "above"}`
      : fvg
        ? `FVG ${Math.abs(fvg.dist_pct).toFixed(1)}% ${fvg.dist_pct < 0 ? "below" : "above"}`
        : null;

    const conviction: Top10Conviction =
      chosen.followThroughProb >= 74 && chosen.trapRisk <= 30 && chosen.pillarsAligned >= 4
        ? "Institutional"
        : chosen.followThroughProb >= 64 && chosen.trapRisk <= 40
          ? "High"
          : "Moderate";

    const ctxParts: string[] = [emaAlignment];
    if (weeklyTrend !== "NEUTRAL") ctxParts.push(`1W ${weeklyTrend === "BULL" ? "↑" : "↓"}`);
    if (smcStruct) ctxParts.push(smcStruct);
    if (liqTag) ctxParts.push(liqTag);
    if (Math.abs(rs5d) >= 0.8) ctxParts.push(`RS5D ${rs5d > 0 ? "+" : ""}${rs5d.toFixed(1)}%`);

    const alert: Top10Alert = {
      rank: 0,
      sym: meta.sym,
      name: meta.name,
      sector: meta.smSector,
      direction: chosen.dir,
      setupScore: chosen.setupScore,
      regime: chosen.regime,
      conviction,
      ltp: entryClose,
      entryClose,
      prevClose: r2(prev.close),
      dayPct: r2(dayPct),
      volRatio: r2(volRatio),
      atr14: r2(atr14),
      atrPct: r2(atrPct),
      stopLoss,
      targetPrice,
      riskReward,
      emaAlignment,
      weeklyTrend,
      rsi14: r2(rsi14),
      wt1: r2(wt1),
      wt2: r2(wt2),
      distEma20Atr: r2(distEma20Atr),
      rs5d: r2(rs5d),
      rs21d: r2(rs21d),
      sectorRs5d: r2(sectorRs5d),
      smcStruct,
      smcZone,
      liqTag,
      followThroughProb: chosen.followThroughProb,
      trapRisk: chosen.trapRisk,
      choiceConfidence: chosen.choiceConfidence,
      pillarsAligned: chosen.pillarsAligned,
      signalSummary: ctxParts.join(" · "),
      signalDate: dates[dates.length - 1] || effectiveSignalDate,
      triggerTime,
    };

    if (isBull) bullRaw.push(alert);
    else bearRaw.push(alert);
  }

  const sortAlerts = (a: Top10Alert, b: Top10Alert) => {
    if (b.setupScore !== a.setupScore) return b.setupScore - a.setupScore;
    if (b.followThroughProb !== a.followThroughProb) return b.followThroughProb - a.followThroughProb;
    return a.trapRisk - b.trapRisk;
  };

  bullRaw.sort(sortAlerts);
  bearRaw.sort(sortAlerts);

  bullRaw.forEach((a, i) => { a.rank = i + 1; });
  bearRaw.forEach((a, i) => { a.rank = i + 1; });

  return {
    signalDate: effectiveSignalDate,
    universeScanned: stockSlices.size,
    qualifiedBull: bullRaw.length,
    qualifiedBear: bearRaw.length,
    abstainedCount,
    bullCandidates: bullRaw,
    bearCandidates: bearRaw,
  };
}

export function getTop10LivePayload(engineMode: Top10EngineMode = "combined"): Top10EvaluationResult {
  const res = evaluateTop10Candidates(engineMode);
  const mkt = marketStatus();
  const shortDate = formatShortSessionDate(res.signalDate);
  const forecastLabel =
    mkt === "open"
      ? `Live Intraday Preview: ${shortDate}`
      : `Forecasting Next Session from EOD: ${shortDate}`;

  return {
    signalDate: res.signalDate,
    signalDateLabel: shortDate,
    forecastLabel,
    market: mkt,
    sessionPhase: MARKET_STATE.sessionPhase,
    engineMode,
    datafeed: brokerManager.getEffectiveProvider(),
    generatedAt: new Date().toISOString(),
    universeScanned: res.universeScanned,
    qualifiedBull: res.qualifiedBull,
    qualifiedBear: res.qualifiedBear,
    abstainedCount: res.abstainedCount,
    bullAlerts: res.bullCandidates.slice(0, PICKS_PER_SIDE),
    bearAlerts: res.bearCandidates.slice(0, PICKS_PER_SIDE),
  };
}

export { istDateStr };
