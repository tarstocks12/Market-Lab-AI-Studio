import { MARKET_STATE, getSmartMoneySnapshot, type LiveStockRow } from "./market.ts";
import { type Candle } from "./smc.ts";
import { istDateStr, sessionMinute } from "./universe.ts";
import { brokerManager } from "../server/brokers/brokerManager.ts";
import { aggregateDailyCandles, upstoxRateLimiter } from "../server/brokers/upstoxAdapter.ts";
import { readUpstoxCachedSeries } from "../server/brokers/upstoxCache.ts";

// ==================== STRICT INDICATOR CONSTANTS (2x TSI WaveTrend) ====================
// ONLY WaveTrend (n1=7, n2=18, ob=60/53, os=-60/-53), Dynamic Range-Normalized TSI
// (short=13, long=25, sig=13, normLen=100), and Higher-Timeframe X TSI crosses are used.
// All legacy PineScript signals (TB, TS, B, S, 2XB, 4XB, SYNC, +B2, POI, PXT, etc.) are discarded.

export const OSC_OB_LEVEL1 = 60;
export const OSC_OB_LEVEL2 = 53;
export const OSC_OS_LEVEL2 = -53;
export const OSC_OS_LEVEL1 = -60;

const WT_N1 = 7;
const WT_N2 = 18;
const WT_SIG = 4;

const TSI_SHORT = 13;
const TSI_LONG = 25;
const TSI_SIG = 13;
const TSI_NORM_LEN = 100;

const TEMP_CHOICE = 0.85;
const TEMP_NOUL = 0.92;

export type OscAction = "STRONG LONG" | "LONG" | "SHORT" | "STRONG SHORT" | "ABSTAIN";
export type OscRegime =
  | "Macro Pullback"
  | "Macro Reversal"
  | "X-TSI Continuation"
  | "No Headroom / Abstain";
export type OscConviction = "Institutional" | "High" | "Moderate" | "Low";
export type XTsiState =
  | "BULL_CROSS"
  | "BULL_FRESH"
  | "BULL_CONT"
  | "BEAR_CROSS"
  | "BEAR_FRESH"
  | "BEAR_CONT"
  | "NEUTRAL";

export interface OscDecision {
  action: OscAction;
  direction: "BULL" | "BEAR" | "NEUTRAL";
  regime: OscRegime;
  conviction: OscConviction;
  followThroughProb: number; // 0..100
  trapRisk: number;          // 0..100
  choiceConfidence: number;  // 0..100
  abstained: boolean;
  oscScore: number;          // tournament composite score (0..100)
  pillarsAligned: number;    // out of 5 pillars (Macro, X-TSI, Headroom, RVOL/OrderBook, SMC)
  reason: string;
  primaryRank: number | null;
  primarySide: "bull" | "bear";
  oscRank: number | null;
  rankDelta: number | null;
  variation: "ADDED" | "PROMOTED" | "HELD" | "DEMOTED" | "ABSTAINED";
  // Oscillator & Upstox internals telemetry
  xTsiState: XTsiState;
  xTsiBarsAgo: number | null;
  headroomPts: number;
  macroBias: "BULL" | "BEAR" | "NEUTRAL";
  macroScore: number;
  htfWt1: number;
  htfWt2: number;
  htfTsi: number;
  htfTsiSig: number;
  wt1_5m: number;
  wt2_5m: number;
  dailyWt1: number;
  weeklyWt1: number;
  tsi15mAligned: boolean;
  rvol: number;
  vwapDistAtr: number;
  vwapDistSigma: number;
  buildup: string;
  depthImbalance: number | null; // -100..+100 (% buy bias)
  circuitRisk: boolean;
}

export interface OscStockRow extends LiveStockRow {
  osc: OscDecision;
}

export interface WaveTrendTsiSeries {
  wt1: number[];
  wt2: number[];
  rawTsi: number[];
  rawTsiSig: number[];
  scaledTsi: number[];
  scaledTsiSig: number[];
}

export interface ChartOscillatorPayload {
  ctf: string;
  htf1: string;
  hhtf: string;
  obLevel1: number;
  obLevel2: number;
  osLevel2: number;
  osLevel1: number;
  wt1: { time: number; value: number }[];
  wt2: { time: number; value: number }[];
  htfTsi: { time: number; value: number }[];
  htfTsiSig: { time: number; value: number }[];
  htfWt1: { time: number; value: number }[];
  xTsiMarkers: {
    time: number;
    dir: "bull" | "bear";
    value: number;
    text: string;
  }[];
  summary: {
    wt1: number;
    wt2: number;
    htfWt1: number;
    htfTsi: number;
    htfTsiSig: number;
    headroomBull: number;
    headroomBear: number;
    xTsiState: XTsiState;
    xTsiBarsAgo: number | null;
  };
}

// ==================== MATH PRIMITIVES ====================

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function r2(v: number): number {
  return Math.round(v * 100) / 100;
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

function emaSeries(values: number[], period: number): number[] {
  const n = values.length;
  const out = new Array<number>(n);
  if (!n) return out;
  const alpha = 2 / (Math.max(1, period) + 1);
  let prev = values[0];
  out[0] = prev;
  for (let i = 1; i < n; i++) {
    prev = alpha * values[i] + (1 - alpha) * prev;
    out[i] = prev;
  }
  return out;
}

function smaSeries(values: number[], period: number): number[] {
  const n = values.length;
  const out = new Array<number>(n);
  if (!n) return out;
  const p = Math.max(1, period);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += values[i];
    if (i >= p) sum -= values[i - p];
    out[i] = sum / Math.min(i + 1, p);
  }
  return out;
}

function calcAtr14(candles: Candle[]): number {
  const n = candles.length;
  if (n < 2) return Math.max(0.5, (candles[0]?.close || 100) * 0.015);
  const start = Math.max(1, n - 18);
  const trs: number[] = [];
  for (let i = start; i < n; i++) {
    const c = candles[i];
    const pc = candles[i - 1].close;
    trs.push(Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc)));
  }
  const slice = trs.slice(-14);
  const avg = slice.reduce((a, b) => a + b, 0) / Math.max(1, slice.length);
  return Math.max(candles[n - 1].close * 0.005, avg);
}

// ==================== EXACT WAVETREND + DYNAMIC NORMALIZED TSI ====================

/**
 * Exact PineScript v6 translation of:
 *  - wt_calc(n1=7, n2=18, EMA smoothing, wt2=SMA(wt1, 4))
 *  - Dynamic Range-Normalized TSI (short=13, long=25, sig=13, normLen=100)
 * Zero legacy signals are computed or emitted.
 */
export function computeWaveTrendAndTsi(candles: Candle[]): WaveTrendTsiSeries {
  const n = candles.length;
  if (!n) {
    return { wt1: [], wt2: [], rawTsi: [], rawTsiSig: [], scaledTsi: [], scaledTsiSig: [] };
  }

  // 1. WaveTrend (n1 = 7, n2 = 18, EMA)
  const ap = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    ap[i] = (candles[i].high + candles[i].low + candles[i].close) / 3;
  }
  const esa = emaSeries(ap, WT_N1);
  const absDiff = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    absDiff[i] = Math.abs(ap[i] - esa[i]);
  }
  const d = emaSeries(absDiff, WT_N1);
  const ci = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    ci[i] = (ap[i] - esa[i]) / (0.015 * Math.max(d[i], 1e-6));
  }
  const wt1 = emaSeries(ci, WT_N2);
  const wt2 = smaSeries(wt1, WT_SIG);

  // 2. TSI (short = 13, long = 25, sig = 13)
  const pc = new Array<number>(n);
  const absPc = new Array<number>(n);
  pc[0] = 0;
  absPc[0] = 0;
  for (let i = 1; i < n; i++) {
    const diff = candles[i].close - candles[i - 1].close;
    pc[i] = diff;
    absPc[i] = Math.abs(diff);
  }
  const num = emaSeries(emaSeries(pc, TSI_LONG), TSI_SHORT);
  const den = emaSeries(emaSeries(absPc, TSI_LONG), TSI_SHORT);
  const rawTsi = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    rawTsi[i] = den[i] > 1e-9 ? (num[i] / den[i]) * 100 : 0;
  }
  const rawTsiSig = emaSeries(rawTsi, TSI_SIG);

  // 3. Zero-anchored dynamic scaling over rolling tsiNormLen = 100 bars
  const scaledTsi = new Array<number>(n);
  const scaledTsiSig = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const start = Math.max(0, i - TSI_NORM_LEN + 1);
    let tsiHi = -Infinity;
    let tsiLo = Infinity;
    let wtHi = -Infinity;
    let wtLo = Infinity;
    for (let j = start; j <= i; j++) {
      const rt = rawTsi[j];
      const wv = wt1[j];
      if (rt > tsiHi) tsiHi = rt;
      if (rt < tsiLo) tsiLo = rt;
      if (wv > wtHi) wtHi = wv;
      if (wv < wtLo) wtLo = wv;
    }
    const tsiRange = Math.max(tsiHi - tsiLo, 1e-6);
    const wtRange = Math.max(wtHi - wtLo, 1e-6);
    const scaleRatio = clamp(wtRange / tsiRange, 0.25, 4.0);
    scaledTsi[i] = rawTsi[i] * scaleRatio;
    scaledTsiSig[i] = rawTsiSig[i] * scaleRatio;
  }

  return { wt1, wt2, rawTsi, rawTsiSig, scaledTsi, scaledTsiSig };
}

/**
 * Dynamic HTF / HHTF mapping matching get_htf / get_hhtf in the PineScript spec:
 *  - 1m  -> HTF1: 15m (plus optional 5m), HHTF: 60m + 1d
 *  - 5m  -> HTF1: 60m (1H), Macro HHTF: 1d (plus 1w)
 *  - 15m -> HTF1: 60m (1H), Macro HHTF: 1d
 *  - 60m -> HTF1: 1d (1D),  Macro HHTF: 1w
 *  - 1d  -> HTF1: 1w (1W),  Macro HHTF: 1M
 */
export function getHtfMapping(ctf: string): { htf1: string; hhtf: string } {
  switch (ctf) {
    case "1m":
      return { htf1: "15m", hhtf: "60m" };
    case "5m":
      return { htf1: "60m", hhtf: "1d" };
    case "15m":
      return { htf1: "60m", hhtf: "1d" };
    case "60m":
    case "1H":
      return { htf1: "1d", hhtf: "1w" };
    case "1d":
    case "1D":
    default:
      return { htf1: "1w", hhtf: "1M" };
  }
}

/**
 * Detects genuine X TSI cross (htf1_scaled_tsi crossing htf1_scaled_tsi_sig) strictly
 * within the last 0..3 HTF1 bars (with rising/falling spread confirmation), or tracks
 * ongoing directional continuation.
 */
export function detectXTsiCross(
  scaledTsi: number[],
  scaledTsiSig: number[],
  maxFreshBars = 3
): { state: XTsiState; barsAgo: number | null; spread: number; spreadRising: boolean } {
  const n = scaledTsi.length;
  if (n < 3) {
    return { state: "NEUTRAL", barsAgo: null, spread: 0, spreadRising: false };
  }
  const last = n - 1;
  const spreadNow = scaledTsi[last] - scaledTsiSig[last];
  const spreadPrev = scaledTsi[last - 1] - scaledTsiSig[last - 1];
  const spreadRising = spreadNow >= spreadPrev - 0.15;
  const spreadFalling = spreadNow <= spreadPrev + 0.15;

  // Scan back up to maxFreshBars for the most recent cross
  let bullCrossAgo: number | null = null;
  let bearCrossAgo: number | null = null;
  const limit = Math.min(maxFreshBars, last - 1);
  for (let ago = 0; ago <= limit; ago++) {
    const idx = last - ago;
    const prev = idx - 1;
    const prevDiff = scaledTsi[prev] - scaledTsiSig[prev];
    const currDiff = scaledTsi[idx] - scaledTsiSig[idx];
    if (bullCrossAgo === null && prevDiff <= 0 && currDiff > 0) {
      bullCrossAgo = ago;
    }
    if (bearCrossAgo === null && prevDiff >= 0 && currDiff < 0) {
      bearCrossAgo = ago;
    }
  }

  if (bullCrossAgo !== null && spreadNow > 0 && (bullCrossAgo === 0 || spreadRising)) {
    return {
      state: bullCrossAgo === 0 ? "BULL_CROSS" : "BULL_FRESH",
      barsAgo: bullCrossAgo,
      spread: r2(spreadNow),
      spreadRising,
    };
  }
  if (bearCrossAgo !== null && spreadNow < 0 && (bearCrossAgo === 0 || spreadFalling)) {
    return {
      state: bearCrossAgo === 0 ? "BEAR_CROSS" : "BEAR_FRESH",
      barsAgo: bearCrossAgo,
      spread: r2(spreadNow),
      spreadRising: false,
    };
  }
  if (spreadNow > 0.35) {
    return { state: "BULL_CONT", barsAgo: null, spread: r2(spreadNow), spreadRising };
  }
  if (spreadNow < -0.35) {
    return { state: "BEAR_CONT", barsAgo: null, spread: r2(spreadNow), spreadRising: false };
  }
  return { state: "NEUTRAL", barsAgo: null, spread: r2(spreadNow), spreadRising: false };
}

// ==================== INTRADAY / HTF CANDLE RESAMPLING & WARM-UP ====================

/**
 * Resamples fine intraday candles (1m or 5m) into NSE-aligned buckets (5m, 15m, or 60m)
 * anchored to NSE 09:15 IST open (09:15, 10:15, 11:15, 12:15, 13:15, 14:15, 15:15 for 60m).
 */
export function resampleIntradayCandles(candles: Candle[], bucketMinutes: number): Candle[] {
  if (!candles.length) return [];
  const buckets = new Map<number, Candle>();
  for (const c of candles) {
    const mins = sessionMinute(c.time);
    const dStr = istDateStr(c.time);
    const sessionStartSec = Math.floor(Date.parse(`${dStr}T03:45:00Z`) / 1000);
    const clampedMin = clamp(mins, 0, 375);
    const bIdx = Math.floor(clampedMin / bucketMinutes);
    const bTime = sessionStartSec + bIdx * bucketMinutes * 60;
    const ex = buckets.get(bTime);
    if (!ex) {
      buckets.set(bTime, {
        time: bTime,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume || 0,
      });
    } else {
      ex.high = Math.max(ex.high, c.high);
      ex.low = Math.min(ex.low, c.low);
      ex.close = c.close;
      ex.volume += c.volume || 0;
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.time - b.time);
}

/**
 * Deterministic OHLC-anchored 1H (7 NSE bars/day) warm-up bridge from real historical daily candles
 * used strictly when multi-day 60m disk cache is not yet hydrated for a symbol, so EMA/TSI
 * warm-up over 100 bars reflects real historical price structure with 0 extra API calls.
 */
function synthesizeHourlyFromDaily(dailyCandles: Candle[]): Candle[] {
  const out: Candle[] = [];
  const offsetsMin = [0, 60, 120, 180, 240, 300, 360]; // 09:15..15:15 IST
  for (const dc of dailyCandles) {
    const dStr = istDateStr(dc.time);
    const startSec = Math.floor(Date.parse(`${dStr}T03:45:00Z`) / 1000);
    const bull = dc.close >= dc.open;
    const wps = bull
      ? [
          dc.open,
          dc.open + (dc.low - dc.open) * 0.75,
          dc.low,
          dc.low + (dc.high - dc.low) * 0.45,
          dc.low + (dc.high - dc.low) * 0.82,
          dc.high,
          dc.close,
        ]
      : [
          dc.open,
          dc.open + (dc.high - dc.open) * 0.75,
          dc.high,
          dc.high - (dc.high - dc.low) * 0.45,
          dc.high - (dc.high - dc.low) * 0.82,
          dc.low,
          dc.close,
        ];
    const barVol = Math.max(100, Math.round((dc.volume || 0) / 7));
    for (let k = 0; k < 7; k++) {
      const o = k === 0 ? dc.open : wps[k - 1];
      const c = wps[k];
      const hi = k === (bull ? 5 : 2) ? dc.high : Math.max(o, c);
      const lo = k === (bull ? 2 : 5) ? dc.low : Math.min(o, c);
      out.push({
        time: startSec + offsetsMin[k] * 60,
        open: r2(o),
        high: r2(hi),
        low: r2(lo),
        close: r2(c),
        volume: barVol,
      });
    }
  }
  return out;
}

/**
 * Extracts today's (or historical snapshot's) real 5m OHLCV bars for a stock row.
 */
function buildSession5mCandles(s: LiveStockRow, dateKey: string): Candle[] {
  const startSec = Math.floor(Date.parse(`${dateKey}T03:45:00Z`) / 1000);
  const sp = MARKET_STATE.spark.get(`${s.sym}.NS`);

  // Prefer live/EOD SparkEntry when evaluating current session (carries real per-bar Upstox volumes)
  if (
    sp &&
    sp.sessionDate === dateKey &&
    sp.timestamps.length >= 6 &&
    sp.closes.length === sp.timestamps.length
  ) {
    const raw: Candle[] = [];
    for (let i = 0; i < sp.timestamps.length; i++) {
      const c = sp.closes[i];
      if (!Number.isFinite(c) || c <= 0) continue;
      const o = sp.opens?.[i] ?? (i > 0 ? sp.closes[i - 1] : sp.open || c);
      const h = sp.highs?.[i] ?? Math.max(o, c);
      const l = sp.lows?.[i] ?? Math.min(o, c);
      const v = sp.volumes?.[i] ?? 0;
      raw.push({ time: sp.timestamps[i], open: o, high: h, low: l, close: c, volume: v });
    }
    if (raw.length >= 4) {
      return resampleIntradayCandles(raw, 5);
    }
  }

  // Fallback to snapshot's own 5m OHLC bars array
  if (s.bars && s.bars.length >= 2) {
    const n = s.bars.length;
    const avgVol = Math.max(100, Math.round((s.volume || 0) / n));
    return s.bars.map((b, i) => ({
      time: startSec + i * 300,
      open: b[0],
      high: b[1],
      low: b[2],
      close: b[3],
      volume: avgVol,
    }));
  }

  return [
    {
      time: startSec,
      open: s.open || s.ltp,
      high: s.high || s.ltp,
      low: s.low || s.ltp,
      close: s.ltp,
      volume: s.volume || 0,
    },
  ];
}

function getCausalDailyForOsc(
  sym: string,
  s: LiveStockRow,
  asOfDate?: string
): { candles: Candle[]; dates: string[] } {
  const daily = MARKET_STATE.daily.get(sym);
  if (!daily || !daily.candles.length) {
    return { candles: [], dates: [] };
  }

  if (asOfDate) {
    let endIdx = -1;
    for (let i = daily.dates.length - 1; i >= 0; i--) {
      if (daily.dates[i] <= asOfDate) {
        endIdx = i;
        break;
      }
    }
    if (endIdx < 0) return { candles: [], dates: [] };
    return {
      candles: daily.candles.slice(0, endIdx + 1),
      dates: daily.dates.slice(0, endIdx + 1),
    };
  }

  const candles = daily.candles.slice();
  const dates = daily.dates.slice();
  const sp = MARKET_STATE.spark.get(`${sym}.NS`);
  const activeDate = sp?.sessionDate || MARKET_STATE.activeSessionDate;
  const lastDate = dates[dates.length - 1];
  if (activeDate && s.ltp > 0 && s.open > 0) {
    const todayBar: Candle = {
      time: sp?.time || Math.floor(Date.parse(`${activeDate}T10:00:00Z`) / 1000),
      open: s.open,
      high: Math.max(s.high || s.ltp, s.open, s.ltp),
      low: Math.min(s.low || s.ltp, s.open, s.ltp),
      close: s.ltp,
      volume: s.volume > 0 ? s.volume : candles[candles.length - 1]?.volume || 0,
    };
    if (activeDate > lastDate) {
      candles.push(todayBar);
      dates.push(activeDate);
    } else if (activeDate === lastDate) {
      candles[candles.length - 1] = todayBar;
    }
  }
  return { candles, dates };
}

/**
 * Builds causally stitched 1H (HTF1) candles up to `dateKey` using:
 *  1. Real disk-cached Upstox 60m candles (0 API calls) whenever available, OR
 *  2. Real daily-OHLC-anchored hourly warm-up from the prior 18 real trading sessions,
 *  3. Overlaid with the current/historical session's real 5m->60m resampled candles.
 */
function buildCausal1HCandles(
  sym: string,
  session5m: Candle[],
  priorDaily: Candle[],
  dateKey: string
): Candle[] {
  const session1h = resampleIntradayCandles(session5m, 60);
  const byTime = new Map<number, Candle>();

  // 1. Check real Upstox 60m disk cache first (strictly <= dateKey)
  const cached60 = readUpstoxCachedSeries(sym, "60m");
  let priorCount = 0;
  if (cached60 && cached60.candles.length >= 25) {
    for (const c of cached60.candles) {
      const d = istDateStr(c.time);
      if (d < dateKey) {
        byTime.set(c.time, c);
        priorCount++;
      }
    }
  }

  // 2. If cached 60m has < 35 prior bars, warm up from real prior daily OHLCV (last 18 trading days)
  if (priorCount < 35 && priorDaily.length >= 5) {
    const warm = synthesizeHourlyFromDaily(priorDaily.slice(-18));
    for (const c of warm) {
      if (!byTime.has(c.time)) {
        byTime.set(c.time, c);
      }
    }
  }

  // 3. Overlay current session's real resampled 1H bars
  for (const c of session1h) {
    byTime.set(c.time, c);
  }

  return Array.from(byTime.values())
    .sort((a, b) => a.time - b.time)
    .slice(-160);
}

/**
 * Builds causally stitched 5m (CTF) candles with a clean prior-session warm-up so WaveTrend(7,18)
 * and dynamic TSI scaling are already settled right from 09:15 open.
 */
function buildCausal5mCandles(
  sym: string,
  session5m: Candle[],
  priorDaily: Candle[],
  dateKey: string
): Candle[] {
  const byTime = new Map<number, Candle>();
  const cached5m = readUpstoxCachedSeries(sym, "5m");
  let priorCount = 0;
  if (cached5m && cached5m.candles.length >= 40) {
    for (const c of cached5m.candles) {
      if (istDateStr(c.time) < dateKey) {
        byTime.set(c.time, c);
        priorCount++;
      }
    }
  }
  if (priorCount < 30 && priorDaily.length >= 2) {
    // Minimal 2-day OHLC warm-up bridged smoothly to prior close
    const warmHours = synthesizeHourlyFromDaily(priorDaily.slice(-3));
    for (const h of warmHours) {
      if (!byTime.has(h.time)) byTime.set(h.time, h);
    }
  }
  for (const c of session5m) {
    byTime.set(c.time, c);
  }
  return Array.from(byTime.values())
    .sort((a, b) => a.time - b.time)
    .slice(-220);
}

// ==================== BUDGET-SAFE BACKGROUND 60M HYDRATION ====================

let osc60mHydrationInFlight: Promise<void> | null = null;
let osc60mLastRunAt = 0;

function hydrateTopMovers60mInBackground(syms: string[]): void {
  if (osc60mHydrationInFlight) return;
  if (!brokerManager.isUpstoxEffective()) return;
  if (Date.now() - osc60mLastRunAt < 10 * 60 * 1000) return;

  const missing = syms.filter((sym) => {
    const c = readUpstoxCachedSeries(sym, "60m");
    return !c || c.candles.length < 40 || Date.now() - c.updatedAt > 60 * 60 * 1000;
  });
  if (!missing.length) {
    osc60mLastRunAt = Date.now();
    return;
  }

  osc60mLastRunAt = Date.now();
  osc60mHydrationInFlight = (async () => {
    try {
      for (const sym of missing.slice(0, 35)) {
        if (!brokerManager.isUpstoxEffective()) break;
        const budget = upstoxRateLimiter.getBudgetStats();
        // Strictly preserve shared-token reserve for live quotes & BackTestAlgo
        if (budget.remaining30m <= 100) break;
        try {
          await brokerManager.fetchCandles(sym, "60m", 45);
        } catch {
          // Non-fatal
        }
      }
    } finally {
      osc60mHydrationInFlight = null;
    }
  })();
}

// ==================== CORE MACRO-WEIGHTED X-TSI SCORING ENGINE ====================

function computeIntradayVwapMetrics(
  bars5m: Candle[],
  ltp: number,
  atr14: number,
  quoteVwap?: number
): { vwap: number; distAtr: number; distSigma: number } {
  let pvSum = 0;
  let vSum = 0;
  const typicals: number[] = [];
  for (const b of bars5m) {
    const tp = (b.high + b.low + b.close) / 3;
    const v = Math.max(1, b.volume || 1);
    pvSum += tp * v;
    vSum += v;
    typicals.push(tp);
  }
  const calcVwap = vSum > 0 ? pvSum / vSum : ltp;
  const vwap = quoteVwap && quoteVwap > 0 ? quoteVwap : calcVwap;

  // Intraday VWAP standard deviation (σ)
  let varSum = 0;
  for (const tp of typicals) {
    const diff = tp - vwap;
    varSum += diff * diff;
  }
  const sigma = Math.max(vwap * 0.0025, Math.sqrt(varSum / Math.max(1, typicals.length)));
  const distAtr = (ltp - vwap) / Math.max(0.01, atr14);
  const distSigma = (ltp - vwap) / sigma;

  return { vwap: r2(vwap), distAtr: r2(distAtr), distSigma: r2(distSigma) };
}

function evaluateOscillatorForStock(
  s: LiveStockRow,
  sectorPctMap: Map<string, number>,
  niftyPct: number,
  dateKey: string,
  asOfDate?: string
): OscDecision {
  const sp = !asOfDate ? MARKET_STATE.spark.get(`${s.sym}.NS`) : undefined;
  const session5m = buildSession5mCandles(s, dateKey);
  const { candles: dailyCandles } = getCausalDailyForOsc(s.sym, s, asOfDate);

  // Separate strictly prior daily candles from today's bar for clean intraday warm-up
  const priorDaily = dailyCandles.filter((c) => istDateStr(c.time) < dateKey);
  const atr14 = calcAtr14(dailyCandles.length >= 2 ? dailyCandles : session5m);

  // 1. Compute CTF (5m), Optional 15m, HTF1 (1H / 60m), Macro 1D, and Macro 1W oscillators
  const ctf5m = buildCausal5mCandles(s.sym, session5m, priorDaily, dateKey);
  const htf1h = buildCausal1HCandles(s.sym, session5m, priorDaily, dateKey);
  const ctf15m = resampleIntradayCandles(ctf5m, 15);
  const weeklyCandles = aggregateDailyCandles(dailyCandles, "1w");

  const osc5m = computeWaveTrendAndTsi(ctf5m);
  const osc15m = computeWaveTrendAndTsi(ctf15m);
  const osc1h = computeWaveTrendAndTsi(htf1h);
  const osc1d = computeWaveTrendAndTsi(dailyCandles);
  const osc1w = computeWaveTrendAndTsi(weeklyCandles);

  const last5 = osc5m.wt1.length - 1;
  const wt1_5m = last5 >= 0 ? osc5m.wt1[last5] : 0;
  const wt2_5m = last5 >= 0 ? osc5m.wt2[last5] : 0;

  const last15 = osc15m.scaledTsi.length - 1;
  const tsi15mBull = last15 >= 0 && osc15m.scaledTsi[last15] > osc15m.scaledTsiSig[last15];
  const tsi15mBear = last15 >= 0 && osc15m.scaledTsi[last15] < osc15m.scaledTsiSig[last15];

  const last1h = osc1h.wt1.length - 1;
  const htfWt1 = last1h >= 0 ? osc1h.wt1[last1h] : 0;
  const htfWt2 = last1h >= 0 ? osc1h.wt2[last1h] : 0;
  const htfTsi = last1h >= 0 ? osc1h.scaledTsi[last1h] : 0;
  const htfTsiSig = last1h >= 0 ? osc1h.scaledTsiSig[last1h] : 0;

  // Recent 8-bar HTF1 pullback depth (checks whether 1H actually pulled back before crossing!)
  const lookStart = Math.max(0, last1h - 7);
  let minHtfWtRecent = htfWt1;
  let maxHtfWtRecent = htfWt1;
  let minHtfTsiRecent = htfTsi;
  let maxHtfTsiRecent = htfTsi;
  for (let i = lookStart; i <= last1h; i++) {
    if (osc1h.wt1[i] < minHtfWtRecent) minHtfWtRecent = osc1h.wt1[i];
    if (osc1h.wt1[i] > maxHtfWtRecent) maxHtfWtRecent = osc1h.wt1[i];
    if (osc1h.scaledTsi[i] < minHtfTsiRecent) minHtfTsiRecent = osc1h.scaledTsi[i];
    if (osc1h.scaledTsi[i] > maxHtfTsiRecent) maxHtfTsiRecent = osc1h.scaledTsi[i];
  }

  // ONLY indicator trigger: X TSI (HTF1 scaled_tsi crossing scaled_tsi_sig)
  const xTsi = detectXTsiCross(osc1h.scaledTsi, osc1h.scaledTsiSig, 3);

  // 2. Macro Trend Anchor (Highest Weight ~35-40%): 1D + 1W WaveTrend + 1D TSI + 20EMA/50SMA/200SMA + Sector Tailwind
  const last1d = osc1d.wt1.length - 1;
  const dailyWt1 = last1d >= 0 ? osc1d.wt1[last1d] : 0;
  const dailyWt2 = last1d >= 0 ? osc1d.wt2[last1d] : 0;
  const dailyTsi = last1d >= 0 ? osc1d.scaledTsi[last1d] : 0;
  const dailyTsiSig = last1d >= 0 ? osc1d.scaledTsiSig[last1d] : 0;

  const last1w = osc1w.wt1.length - 1;
  const weeklyWt1 = last1w >= 0 ? osc1w.wt1[last1w] : 0;
  const weeklyWt2 = last1w >= 0 ? osc1w.wt2[last1w] : 0;

  const closes1d = dailyCandles.map((c) => c.close);
  const ema20Arr = closes1d.length >= 20 ? emaSeries(closes1d, 20) : [];
  const ema20 = ema20Arr.length ? ema20Arr[ema20Arr.length - 1] : s.ltp;
  const sma50 =
    closes1d.length >= 50
      ? closes1d.slice(-50).reduce((a, b) => a + b, 0) / 50
      : closes1d.length
        ? closes1d.reduce((a, b) => a + b, 0) / closes1d.length
        : s.ltp;
  const sma200 =
    closes1d.length >= 200
      ? closes1d.slice(-200).reduce((a, b) => a + b, 0) / 200
      : sma50;

  const secPct = sectorPctMap.get(s.sector) ?? 0;
  const secRel = secPct - niftyPct;

  // Macro Bull vs Bear structural tally
  let macroBullPts = 0;
  let macroBearPts = 0;
  if (s.ltp > ema20) macroBullPts += 14; else macroBearPts += 14;
  if (s.ltp > sma50) macroBullPts += 20; else macroBearPts += 20;
  if (s.ltp > sma200) macroBullPts += 12; else macroBearPts += 12;
  if (dailyWt1 > dailyWt2) macroBullPts += 16; else macroBearPts += 16;
  if (dailyTsi > dailyTsiSig) macroBullPts += 14; else macroBearPts += 14;
  if (weeklyWt1 > weeklyWt2) macroBullPts += 14; else macroBearPts += 14;
  if (secRel > 0.15) macroBullPts += 10;
  else if (secRel < -0.15) macroBearPts += 10;

  const macroBias: "BULL" | "BEAR" | "NEUTRAL" =
    macroBullPts >= 60 ? "BULL" : macroBearPts >= 60 ? "BEAR" : "NEUTRAL";

  // Trade candidate side follows the primary intraday tape side (matches Smart Money bull/bear split
  // while scoring strictly via X-TSI + Macro + Headroom)
  const isBull = s.from_open > 0;
  const macroScore = isBull ? macroBullPts : macroBearPts;
  const macroAligned = isBull
    ? s.ltp > sma50 && (dailyWt1 > dailyWt2 || dailyTsi > dailyTsiSig)
    : s.ltp < sma50 && (dailyWt1 < dailyWt2 || dailyTsi < dailyTsiSig);
  const macroWeeklyAligned = isBull ? weeklyWt1 > weeklyWt2 : weeklyWt1 < weeklyWt2;
  const macroAgainst = isBull
    ? macroBias === "BEAR" && !macroAligned
    : macroBias === "BULL" && !macroAligned;
  const sectorAligned = isBull ? secPct > niftyPct - 0.1 : secPct < niftyPct + 0.1;
  const sectorConflict = isBull ? secPct < -0.55 : secPct > 0.55;

  // 3. Fair Oscillator Headroom Gate (Mandatory Anti-Chase Filter)
  const bullHeadroom = OSC_OB_LEVEL2 - Math.max(wt1_5m, htfWt1, htfTsi);
  const bearHeadroom = Math.min(wt1_5m, htfWt1, htfTsi) - OSC_OS_LEVEL2;
  const headroomPts = r2(isBull ? bullHeadroom : bearHeadroom);

  // Hard Exhaustion / No-Headroom Rejection Rules (exact prompt thresholds)
  const noHeadroomHard = isBull
    ? htfWt1 > 32 || htfTsi > 30 || wt1_5m > 42 || bullHeadroom < 15
    : htfWt1 < -32 || htfTsi < -30 || wt1_5m < -42 || bearHeadroom < 15;

  // Ideal pullback runway sweet spot: htfWt1 / htfTsi in [-45, +15] (bull) or [-15, +45] (bear)
  const inSweetSpot = isBull
    ? htfWt1 >= -45 && htfWt1 <= 15 && htfTsi >= -45 && htfTsi <= 15 && bullHeadroom >= 35
    : htfWt1 <= 45 && htfWt1 >= -15 && htfTsi <= 45 && htfTsi >= -15 && bearHeadroom >= 35;

  const pulledBackIntoReset = isBull
    ? minHtfWtRecent <= 8 || minHtfTsiRecent <= 6
    : maxHtfWtRecent >= -8 || maxHtfTsiRecent >= -6;

  // VWAP Price Headroom Check (from Upstox 5m volume / quote average_price)
  const vwapM = computeIntradayVwapMetrics(session5m, s.ltp, atr14, sp?.vwap ?? s.vwap);
  const vwapChasing = isBull
    ? vwapM.distAtr > 2.0 || vwapM.distSigma > 1.8
    : vwapM.distAtr < -2.0 || vwapM.distSigma < -1.8;

  // 4. Upstox Live Internals: RVOL (time-of-day normalized), SMC, OI Buildup, Order Book, Circuit Check
  const avgVol20 =
    priorDaily.length >= 5
      ? priorDaily.slice(-20).reduce((a, c) => a + (c.volume || 0), 0) / Math.min(20, priorDaily.length)
      : Math.max(1, s.volume || 1);
  const sessProgress =
    !asOfDate && MARKET_STATE.sessionPhase === "live"
      ? clamp((sessionMinute(Math.floor(Date.now() / 1000)) + 5) / 375, 0.12, 1.0)
      : 1.0;
  const expectedVol = Math.max(1, avgVol20 * sessProgress);
  const rvol = r2(clamp((s.volume || 0) / expectedVol, 0.15, 6.0));

  const struct = s.read?.struct || null;
  const ob = s.read?.ob || null;
  const fvg = s.read?.fvg || null;
  const liq = s.liq || [];
  const structAligned = Boolean(
    struct && ((isBull && struct.dir === "bull") || (!isBull && struct.dir === "bear"))
  );
  const structConflict = Boolean(
    struct && ((isBull && struct.dir === "bear") || (!isBull && struct.dir === "bull"))
  );
  const isChochAligned = Boolean(structAligned && struct?.type === "CHoCH");
  const obSupport = Boolean(
    ob && ((isBull && ob.dir > 0 && ob.dist_pct <= 0.4) || (!isBull && ob.dir < 0 && ob.dist_pct >= -0.4))
  );
  const fvgSupport = Boolean(fvg && ((isBull && fvg.dir > 0) || (!isBull && fvg.dir < 0)));
  const liqSweepAligned = isBull ? liq.includes("PDL") || liq.includes("PDH") : liq.includes("PDH") || liq.includes("PDL");
  const smcStrong = structAligned || obSupport || fvgSupport || liqSweepAligned;

  // Order book buy/sell depth imbalance from Upstox Full Market Quote v2
  let depthImbalance: number | null = null;
  if (sp?.totalBuyQty != null && sp?.totalSellQty != null && sp.totalBuyQty + sp.totalSellQty > 0) {
    depthImbalance = r2(((sp.totalBuyQty - sp.totalSellQty) / (sp.totalBuyQty + sp.totalSellQty)) * 100);
  }
  const depthAligned =
    depthImbalance != null && ((isBull && depthImbalance >= 8) || (!isBull && depthImbalance <= -8));
  const depthConflict =
    depthImbalance != null && ((isBull && depthImbalance <= -18) || (!isBull && depthImbalance >= 18));

  // Futures OI buildup (when OI present on Upstox quote) or price+volume flow classification
  let buildup = "Neutral";
  if (sp?.oi != null && sp?.prevOi != null && sp.prevOi > 0) {
    const oiUp = sp.oi >= sp.prevOi;
    if (s.pct >= 0) buildup = oiUp ? "Long Buildup" : "Short Covering";
    else buildup = oiUp ? "Short Buildup" : "Long Unwinding";
  } else if (rvol >= 1.25) {
    buildup = isBull ? "Long Accumulation" : "Short Distribution";
  } else if (rvol < 0.8) {
    buildup = isBull ? "Low-Vol Drift" : "Weak Drift";
  }

  // Circuit-limit safety check (avoid setups trapped within 0.8% of UC/LC)
  const nearUC = Boolean(sp?.upperCircuit && sp.upperCircuit > 0 && (sp.upperCircuit - s.ltp) / s.ltp < 0.008);
  const nearLC = Boolean(sp?.lowerCircuit && sp.lowerCircuit > 0 && (s.ltp - sp.lowerCircuit) / s.ltp < 0.008);
  const circuitRisk = (isBull && nearUC) || (!isBull && nearLC);

  // 5. X TSI Trigger Alignment + Pullback vs. Reversal Classification
  const xTsiFresh = isBull
    ? xTsi.state === "BULL_CROSS" || xTsi.state === "BULL_FRESH"
    : xTsi.state === "BEAR_CROSS" || xTsi.state === "BEAR_FRESH";
  const xTsiCont = isBull ? xTsi.state === "BULL_CONT" : xTsi.state === "BEAR_CONT";
  const xTsiAligned = xTsiFresh || xTsiCont;
  const xTsiAgainst = isBull
    ? xTsi.state === "BEAR_CROSS" || xTsi.state === "BEAR_FRESH"
    : xTsi.state === "BULL_CROSS" || xTsi.state === "BULL_FRESH";
  const tsi15mAligned = isBull ? tsi15mBull : tsi15mBear;
  const wt5mAligned = isBull ? wt1_5m >= wt2_5m - 1.5 : wt1_5m <= wt2_5m + 1.5;

  // Strict Counter-Macro Reversal Gate:
  // If X TSI fires against the 1D trend, require 1D stretched (wt1 <= -35 or >= +35)
  // AND SMC CHoCH / liquidity sweep / untested OB-FVG AND strong RVOL >= 1.5x.
  const dailyStretchedForReversal = isBull ? dailyWt1 <= -35 : dailyWt1 >= 35;
  const reversalStructureOk = isChochAligned || liqSweepAligned || obSupport || fvgSupport;
  const validMacroReversal =
    macroAgainst &&
    xTsiFresh &&
    dailyStretchedForReversal &&
    reversalStructureOk &&
    rvol >= 1.5 &&
    !noHeadroomHard;

  const counterMacroRejected = macroAgainst && !validMacroReversal;

  // Pullback setup (highest priority)
  const validMacroPullback =
    macroAligned &&
    xTsiAligned &&
    pulledBackIntoReset &&
    !noHeadroomHard;

  // 5 Independent Evidence Pillars
  const pMacro = macroAligned || validMacroReversal;
  const pXTsi = xTsiFresh || (xTsiCont && tsi15mAligned);
  const pHeadroom = !noHeadroomHard && !vwapChasing && headroomPts >= 22;
  const pVolBook = rvol >= 1.2 || depthAligned;
  const pSmc = smcStrong && !structConflict;
  const pillarsAligned =
    (pMacro ? 1 : 0) +
    (pXTsi ? 1 : 0) +
    (pHeadroom ? 1 : 0) +
    (pVolBook ? 1 : 0) +
    (pSmc ? 1 : 0);

  // 6. Regime Softmax + Calibrated Follow-Through & Trap Risk
  const regimeLogits: Record<OscRegime, number> = {
    "Macro Pullback":
      -0.35 +
      (validMacroPullback ? 1.85 : macroAligned ? 0.65 : -1.1) +
      (xTsiFresh ? 1.15 : xTsiCont ? 0.35 : -0.8) +
      (inSweetSpot ? 0.85 : headroomPts >= 25 ? 0.35 : -0.9) +
      (macroWeeklyAligned ? 0.45 : -0.2) +
      (sectorAligned ? 0.35 : -0.25) -
      (noHeadroomHard ? 2.6 : 0) -
      (vwapChasing ? 0.9 : 0),
    "Macro Reversal":
      -0.85 +
      (validMacroReversal ? 2.35 : -1.4) +
      (isChochAligned ? 0.85 : 0) +
      (rvol >= 1.5 ? 0.65 : -0.4) -
      (noHeadroomHard ? 2.4 : 0),
    "X-TSI Continuation":
      -0.45 +
      (macroAligned ? 0.8 : -0.7) +
      (xTsiAligned ? 0.9 : -0.9) +
      (tsi15mAligned && wt5mAligned ? 0.5 : -0.25) +
      (rvol >= 1.3 ? 0.45 : -0.15) -
      (noHeadroomHard ? 2.5 : 0) -
      (vwapChasing ? 0.85 : 0),
    "No Headroom / Abstain":
      -0.25 +
      (noHeadroomHard ? 2.9 : -0.4) +
      (counterMacroRejected ? 2.1 : -0.25) +
      (xTsiAgainst ? 1.35 : 0) +
      (vwapChasing ? 1.1 : -0.2) +
      (circuitRisk ? 1.8 : 0) +
      (structConflict ? 0.85 : -0.25) +
      (pillarsAligned <= 1 ? 1.35 : pillarsAligned === 2 ? 0.35 : -0.65),
  };

  const probs = softmaxWithTemp(regimeLogits, TEMP_CHOICE);
  let regime: OscRegime = "No Headroom / Abstain";
  let bestProb = -1;
  for (const k of Object.keys(probs) as OscRegime[]) {
    if (probs[k] > bestProb) {
      bestProb = probs[k];
      regime = k;
    }
  }

  const ftLogit =
    -0.45 +
    ((macroScore - 50) / 50) * 1.15 + // Heavy macro weight
    (xTsiFresh ? 1.05 : xTsiCont ? 0.45 : xTsiAgainst ? -1.1 : -0.35) +
    (inSweetSpot ? 0.75 : headroomPts >= 25 ? 0.35 : headroomPts < 15 ? -1.3 : -0.35) +
    (validMacroPullback ? 0.65 : validMacroReversal ? 0.55 : 0) +
    (rvol >= 1.5 ? 0.55 : rvol >= 1.3 ? 0.35 : rvol < 0.75 ? -0.35 : 0) +
    (smcStrong ? 0.4 : structConflict ? -0.75 : 0) +
    (sectorAligned ? 0.35 : sectorConflict ? -0.5 : 0) +
    (depthAligned ? 0.25 : depthConflict ? -0.35 : 0) -
    (noHeadroomHard ? 1.45 : 0) -
    (vwapChasing ? 0.8 : 0) -
    (counterMacroRejected ? 1.15 : 0);

  const trapLogit =
    -0.6 +
    (noHeadroomHard ? 1.85 : headroomPts < 22 ? 0.65 : -0.45) +
    (vwapChasing ? 1.05 : -0.2) +
    (counterMacroRejected ? 1.45 : -0.3) +
    (xTsiAgainst ? 1.05 : xTsiFresh ? -0.55 : 0) +
    (structConflict ? 0.9 : -0.25) +
    (sectorConflict ? 0.65 : -0.2) +
    (depthConflict ? 0.45 : 0) +
    (circuitRisk ? 1.5 : 0);

  const followThroughProb = Math.round(sigmoidWithTemp(ftLogit, TEMP_NOUL) * 100);
  // Hard exhaustion spike: guarantee trapRisk >= 60% when noHeadroomHard triggers
  const rawTrap = Math.round(sigmoidWithTemp(trapLogit, TEMP_NOUL) * 100);
  const trapRisk = noHeadroomHard ? Math.max(62, rawTrap) : rawTrap;
  const choiceConfidence = Math.round(bestProb * 100);

  // Mandatory Honest Abstain Gate
  const shouldAbstain =
    noHeadroomHard ||
    counterMacroRejected ||
    circuitRisk ||
    xTsiAgainst ||
    regime === "No Headroom / Abstain" ||
    trapRisk >= 58 ||
    followThroughProb < 50 ||
    pillarsAligned <= 1;

  let action: OscAction = "ABSTAIN";
  let conviction: OscConviction = "Low";
  if (!shouldAbstain) {
    if (isBull) {
      action = followThroughProb >= 72 && trapRisk <= 34 ? "STRONG LONG" : "LONG";
    } else {
      action = followThroughProb >= 72 && trapRisk <= 34 ? "STRONG SHORT" : "SHORT";
    }
    if (followThroughProb >= 76 && trapRisk <= 28 && pillarsAligned >= 4) {
      conviction = "Institutional";
    } else if (followThroughProb >= 66 && trapRisk <= 38) {
      conviction = "High";
    } else if (followThroughProb >= 56) {
      conviction = "Moderate";
    }
  } else {
    regime = "No Headroom / Abstain";
  }

  // Composite Macro-Weighted Oscillator Score (0..100):
  //  - 38% Macro Trend Anchor (1D + 1W WT + 1D TSI + 20/50/200 MA + Sector Tailwind)
  //  - 24% X-TSI Trigger Quality (Fresh HTF1 cross + 15m/5m confirmation)
  //  - 18% Oscillator & VWAP Headroom Runway
  //  - 20% Upstox RVOL / OrderBook / SMC Confirmation + Calibrated FT
  const xTsiScore = xTsiFresh ? (xTsi.barsAgo === 0 ? 96 : 88) : xTsiCont ? 64 : xTsiAgainst ? 15 : 35;
  const headroomScore = clamp((headroomPts / 55) * 100, 0, 100) - (vwapChasing ? 25 : 0);
  const internalsScore = clamp(
    50 +
      (rvol >= 1.5 ? 24 : rvol >= 1.3 ? 16 : rvol < 0.8 ? -12 : 4) +
      (smcStrong ? 16 : structConflict ? -18 : 0) +
      (depthAligned ? 10 : depthConflict ? -10 : 0),
    5,
    100
  );

  const oscScore = shouldAbstain
    ? r2(followThroughProb * 0.22)
    : r2(
        clamp(
          macroScore * 0.38 +
            xTsiScore * 0.24 +
            clamp(headroomScore, 0, 100) * 0.18 +
            (internalsScore * 0.5 + followThroughProb * 0.5) * 0.2 +
            (validMacroPullback ? 4.5 : validMacroReversal ? 2.5 : 0) -
            (vwapChasing ? 6 : 0),
          5,
          99.5
        )
      );

  // Concise human-readable reason string
  const reasons: string[] = [];
  if (shouldAbstain) {
    if (noHeadroomHard) {
      reasons.push(`no headroom (1H WT ${r2(htfWt1)} · 1H TSI ${r2(htfTsi)} · ${headroomPts}pts left)`);
    }
    if (counterMacroRejected) {
      reasons.push(`counter-macro (${macroBias} 1D trend, daily WT ${r2(dailyWt1)})`);
    }
    if (vwapChasing) reasons.push(`chasing VWAP (${vwapM.distAtr > 0 ? "+" : ""}${vwapM.distAtr} ATR)`);
    if (xTsiAgainst) reasons.push(`HTF1 X-TSI opposes move`);
    if (circuitRisk) reasons.push("near circuit limit");
    if (structConflict) reasons.push(`SMC conflict (${struct?.type} ${struct?.dir})`);
    if (!reasons.length) reasons.push("insufficient macro + X-TSI confluence");
  } else {
    const xLbl = xTsiFresh
      ? `1H X-TSI ${isBull ? "↑" : "↓"} (${xTsi.barsAgo === 0 ? "fresh" : `${xTsi.barsAgo}b`})`
      : `1H TSI ${isBull ? "↑" : "↓"}`;
    reasons.push(xLbl);
    reasons.push(`Macro ${macroBias} (${macroScore}%)`);
    reasons.push(`${headroomPts}pts runway`);
    if (rvol >= 1.3) reasons.push(`RVOL ${rvol}×`);
    if (structAligned) reasons.push(`${struct?.type} ${struct?.dir === "bull" ? "↑" : "↓"}`);
  }

  return {
    action,
    direction: shouldAbstain ? "NEUTRAL" : isBull ? "BULL" : "BEAR",
    regime,
    conviction,
    followThroughProb,
    trapRisk,
    choiceConfidence,
    abstained: shouldAbstain,
    oscScore,
    pillarsAligned,
    reason: shouldAbstain
      ? `Abstain: ${reasons.join(" · ")}`
      : `${regime}: ${reasons.join(" · ")}`,
    primaryRank: s.rank,
    primarySide: s.side,
    oscRank: null,
    rankDelta: null,
    variation: shouldAbstain ? "ABSTAINED" : "HELD",
    xTsiState: xTsi.state,
    xTsiBarsAgo: xTsi.barsAgo,
    headroomPts,
    macroBias,
    macroScore,
    htfWt1: r2(htfWt1),
    htfWt2: r2(htfWt2),
    htfTsi: r2(htfTsi),
    htfTsiSig: r2(htfTsiSig),
    wt1_5m: r2(wt1_5m),
    wt2_5m: r2(wt2_5m),
    dailyWt1: r2(dailyWt1),
    weeklyWt1: r2(weeklyWt1),
    tsi15mAligned,
    rvol,
    vwapDistAtr: vwapM.distAtr,
    vwapDistSigma: vwapM.distSigma,
    buildup,
    depthImbalance,
    circuitRisk,
  };
}

// ==================== 2-ROUND TOURNAMENT SNAPSHOT WRAPPER (1:1 WITH LAYA) ====================

export function applyOscillatorToSnapshot(base: any, includePaths = true, asOfDate?: string) {
  const niftyPct = base?.indices?.NIFTY?.pct ?? MARKET_STATE.sectorIndices.get("NIFTY 50")?.pct ?? 0;
  const sectorPctMap = new Map<string, number>();
  for (const sec of base.sectors || []) {
    sectorPctMap.set(sec.name, sec.pct);
  }

  const dateKey =
    asOfDate ||
    base.dateKey ||
    base.sessionDate ||
    MARKET_STATE.activeSessionDate ||
    istDateStr(Math.floor(Date.now() / 1000));

  const primaryBullTop20 = new Set<string>((base.bull || []).slice(0, 20));
  const primaryBearTop20 = new Set<string>((base.bear || []).slice(0, 20));

  // Kick off budget-safe background 60m hydration for top movers on live snapshots
  if (!asOfDate) {
    const top40 = [...(base.bull || []).slice(0, 20), ...(base.bear || []).slice(0, 20)];
    hydrateTopMovers60mInBackground(top40);
  }

  const evaluated: OscStockRow[] = (base.stocks as LiveStockRow[]).map((s) => {
    const decision = evaluateOscillatorForStock(s, sectorPctMap, niftyPct, dateKey, asOfDate);
    return {
      ...s,
      osc: decision,
    };
  });

  // 2-Round Tournament (identical to Laya Intel):
  // Round 1: Qualified non-abstained stocks ordered by Macro-Weighted X-TSI oscScore
  // Round 2: Abstained stocks placed after finalists so waterfall preserves full market breadth
  const bullQualified = evaluated
    .filter((s) => s.from_open > 0 && !s.osc.abstained)
    .sort((a, b) => b.osc.oscScore - a.osc.oscScore);
  const bullAbstained = evaluated
    .filter((s) => s.from_open > 0 && s.osc.abstained)
    .sort((a, b) => b.osc.followThroughProb - a.osc.followThroughProb);

  const bearQualified = evaluated
    .filter((s) => s.from_open <= 0 && !s.osc.abstained)
    .sort((a, b) => b.osc.oscScore - a.osc.oscScore);
  const bearAbstained = evaluated
    .filter((s) => s.from_open <= 0 && s.osc.abstained)
    .sort((a, b) => b.osc.followThroughProb - a.osc.followThroughProb);

  const bullOrdered = [...bullQualified, ...bullAbstained];
  const bearOrdered = [...bearQualified, ...bearAbstained];

  const assignRanks = (arr: OscStockRow[], side: "bull" | "bear", pTop20: Set<string>) => {
    arr.forEach((s, idx) => {
      const newRank = idx + 1;
      const oldRank = s.osc.primaryRank ?? newRank;
      s.side = side;
      s.rank = newRank;
      s.osc.oscRank = newRank;
      s.osc.rankDelta = oldRank - newRank;
      if (s.osc.abstained) {
        s.osc.variation = "ABSTAINED";
      } else if (newRank <= 20 && !pTop20.has(s.sym)) {
        s.osc.variation = "ADDED";
      } else if (oldRank - newRank >= 3) {
        s.osc.variation = "PROMOTED";
      } else if (newRank - oldRank >= 3) {
        s.osc.variation = "DEMOTED";
      } else {
        s.osc.variation = "HELD";
      }
    });
  };
  assignRanks(bullOrdered, "bull", primaryBullTop20);
  assignRanks(bearOrdered, "bear", primaryBearTop20);

  const oscBullTop20Syms = new Set(bullOrdered.slice(0, 20).map((s) => s.sym));
  const oscBearTop20Syms = new Set(bearOrdered.slice(0, 20).map((s) => s.sym));

  const bullAdded = bullOrdered.slice(0, 20).filter((s) => !primaryBullTop20.has(s.sym));
  const bullDropped = evaluated
    .filter((s) => primaryBullTop20.has(s.sym) && !oscBullTop20Syms.has(s.sym))
    .sort((a, b) => (a.osc.primaryRank ?? 99) - (b.osc.primaryRank ?? 99));

  const bearAdded = bearOrdered.slice(0, 20).filter((s) => !primaryBearTop20.has(s.sym));
  const bearDropped = evaluated
    .filter((s) => primaryBearTop20.has(s.sym) && !oscBearTop20Syms.has(s.sym))
    .sort((a, b) => (a.osc.primaryRank ?? 99) - (b.osc.primaryRank ?? 99));

  const avgHeadroomBull = bullQualified.length
    ? r2(bullQualified.slice(0, 20).reduce((a, s) => a + s.osc.headroomPts, 0) / Math.min(20, bullQualified.length))
    : 0;
  const avgHeadroomBear = bearQualified.length
    ? r2(bearQualified.slice(0, 20).reduce((a, s) => a + s.osc.headroomPts, 0) / Math.min(20, bearQualified.length))
    : 0;
  const freshXTsiCount = evaluated.filter(
    (s) =>
      !s.osc.abstained &&
      (s.osc.xTsiState === "BULL_CROSS" ||
        s.osc.xTsiState === "BULL_FRESH" ||
        s.osc.xTsiState === "BEAR_CROSS" ||
        s.osc.xTsiState === "BEAR_FRESH")
  ).length;

  const outStocks = includePaths
    ? evaluated
    : evaluated.map((r) => {
        const { path: _p, ...rest } = r;
        return rest;
      });

  const mapDiff = (s: OscStockRow) => ({
    sym: s.sym,
    oscRank: s.rank,
    primaryRank: s.osc.primaryRank,
    action: s.osc.action,
    ft: s.osc.followThroughProb,
    trap: s.osc.trapRisk,
    abstained: s.osc.abstained,
    headroom: s.osc.headroomPts,
    macroBias: s.osc.macroBias,
    xTsiState: s.osc.xTsiState,
    reason: s.osc.reason,
  });

  return {
    ...base,
    engine: "oscillator",
    stocks: outStocks,
    bull: bullOrdered.map((s) => s.sym),
    bear: bearOrdered.map((s) => s.sym),
    osc_meta: {
      model: "Macro-Weighted X-TSI Reversal & Pullback Engine (WT 7/18 + Norm TSI 13/25)",
      bullQualified: bullQualified.length,
      bullAbstained: bullAbstained.length,
      bearQualified: bearQualified.length,
      bearAbstained: bearAbstained.length,
      bullOverlapCount: 20 - bullAdded.length,
      bearOverlapCount: 20 - bearAdded.length,
      avgHeadroomBull,
      avgHeadroomBear,
      freshXTsiCount,
      bullAdded: bullAdded.map(mapDiff),
      bullDropped: bullDropped.map(mapDiff),
      bearAdded: bearAdded.map(mapDiff),
      bearDropped: bearDropped.map(mapDiff),
    },
  };
}

export function getOscillatorSmartMoneySnapshot(includePaths = true) {
  const base = getSmartMoneySnapshot(true);
  return applyOscillatorToSnapshot(base, includePaths);
}

// ==================== CHART SUB-PANE PAYLOAD (2x TSI WaveTrend) ====================

/**
 * Computes synced 2x TSI WaveTrend sub-pane series for the chart modal:
 *  - CTF WaveTrend (wt1, wt2)
 *  - HTF1 Dynamic Range-Normalized TSI (scaled_tsi, scaled_tsi_sig) & htf1_wt1 projected causally onto CTF bars
 *  - X TSI cross markers ONLY (no legacy signals)
 *  - Headroom reference levels (±53, ±60)
 */
export async function buildChartOscillatorSeries(
  symRaw: string,
  ctfRaw: string,
  ctfCandles: Candle[]
): Promise<ChartOscillatorPayload | null> {
  if (!ctfCandles || ctfCandles.length < 15) return null;
  const sym = symRaw.toUpperCase();
  const ctf = ["1m", "5m", "15m", "60m", "1d"].includes(ctfRaw) ? ctfRaw : "5m";
  const { htf1, hhtf } = getHtfMapping(ctf);

  const ctfOsc = computeWaveTrendAndTsi(ctfCandles);

  // Resolve HTF1 candles cleanly (preferring direct resampling or cached Upstox series to save quota)
  let htfCandles: Candle[] = [];
  if (ctf === "1m") {
    htfCandles = resampleIntradayCandles(ctfCandles, 15);
  } else if (ctf === "5m" || ctf === "15m") {
    const cached60 = readUpstoxCachedSeries(sym, "60m");
    if (cached60 && cached60.candles.length >= 25) {
      // Stitch cached 60m with resampled latest session bars
      const resampled = resampleIntradayCandles(ctfCandles, 60);
      const map = new Map<number, Candle>();
      for (const c of cached60.candles) map.set(c.time, c);
      for (const c of resampled) map.set(c.time, c);
      htfCandles = Array.from(map.values()).sort((a, b) => a.time - b.time);
    } else if (brokerManager.isUpstoxEffective() && upstoxRateLimiter.getBudgetStats().remaining30m > 80) {
      try {
        const up60 = await brokerManager.fetchCandles(sym, "60m", 45);
        if (up60 && up60.candles.length >= 20) htfCandles = up60.candles;
      } catch {
        // fallback below
      }
    }
    if (htfCandles.length < 20) {
      const resampled = resampleIntradayCandles(ctfCandles, 60);
      const daily = MARKET_STATE.daily.get(sym) || MARKET_STATE.daily.get(`IDX:${sym === "NIFTY" ? "NIFTY 50" : sym === "BANKNIFTY" ? "NIFTY BANK" : sym}`);
      if (daily && daily.candles.length >= 10 && resampled.length) {
        const firstDate = istDateStr(resampled[0].time);
        const warm = synthesizeHourlyFromDaily(daily.candles.filter((c) => istDateStr(c.time) < firstDate).slice(-15));
        const map = new Map<number, Candle>();
        for (const c of warm) map.set(c.time, c);
        for (const c of resampled) map.set(c.time, c);
        htfCandles = Array.from(map.values()).sort((a, b) => a.time - b.time);
      } else {
        htfCandles = resampled;
      }
    }
  } else if (ctf === "60m") {
    const dailyKey = sym === "NIFTY" ? "IDX:NIFTY 50" : sym === "BANKNIFTY" ? "IDX:NIFTY BANK" : sym === "SENSEX" ? "IDX:SENSEX" : sym;
    const daily = MARKET_STATE.daily.get(dailyKey);
    htfCandles = daily && daily.candles.length >= 20 ? daily.candles : aggregateDailyCandles(ctfCandles, "1w");
  } else {
    // ctf === "1d" -> htf1 === "1w"
    htfCandles = aggregateDailyCandles(ctfCandles, "1w");
  }

  const htfOsc = computeWaveTrendAndTsi(htfCandles.length >= 10 ? htfCandles : ctfCandles);
  const effectiveHtf = htfCandles.length >= 10 ? htfCandles : ctfCandles;

  // Step-project HTF1 scaled_tsi, scaled_tsi_sig, and wt1 onto CTF timestamps strictly causally (h.time <= c.time)
  const wt1Arr: { time: number; value: number }[] = [];
  const wt2Arr: { time: number; value: number }[] = [];
  const htfTsiArr: { time: number; value: number }[] = [];
  const htfTsiSigArr: { time: number; value: number }[] = [];
  const htfWt1Arr: { time: number; value: number }[] = [];
  const xTsiMarkers: { time: number; dir: "bull" | "bear"; value: number; text: string }[] = [];

  let hIdx = 0;
  let lastCrossHIdx = -1;

  for (let i = 0; i < ctfCandles.length; i++) {
    const t = ctfCandles[i].time;
    while (hIdx + 1 < effectiveHtf.length && effectiveHtf[hIdx + 1].time <= t) {
      hIdx++;
    }
    const hTsi = htfOsc.scaledTsi[hIdx] ?? 0;
    const hSig = htfOsc.scaledTsiSig[hIdx] ?? 0;
    const hWt = htfOsc.wt1[hIdx] ?? 0;

    wt1Arr.push({ time: t, value: r2(ctfOsc.wt1[i]) });
    wt2Arr.push({ time: t, value: r2(ctfOsc.wt2[i]) });
    htfTsiArr.push({ time: t, value: r2(hTsi) });
    htfTsiSigArr.push({ time: t, value: r2(hSig) });
    htfWt1Arr.push({ time: t, value: r2(hWt) });

    // Emit X TSI marker once per genuine HTF1 cross bar
    if (hIdx > 0 && hIdx !== lastCrossHIdx) {
      const prevDiff = (htfOsc.scaledTsi[hIdx - 1] ?? 0) - (htfOsc.scaledTsiSig[hIdx - 1] ?? 0);
      const currDiff = hTsi - hSig;
      if (prevDiff <= 0 && currDiff > 0) {
        xTsiMarkers.push({ time: t, dir: "bull", value: r2(hTsi), text: "X TSI ↑" });
        lastCrossHIdx = hIdx;
      } else if (prevDiff >= 0 && currDiff < 0) {
        xTsiMarkers.push({ time: t, dir: "bear", value: r2(hTsi), text: "X TSI ↓" });
        lastCrossHIdx = hIdx;
      }
    }
  }

  const lastC = wt1Arr.length - 1;
  const lastWt1 = wt1Arr[lastC]?.value ?? 0;
  const lastWt2 = wt2Arr[lastC]?.value ?? 0;
  const lastHtfWt1 = htfWt1Arr[lastC]?.value ?? 0;
  const lastHtfTsi = htfTsiArr[lastC]?.value ?? 0;
  const lastHtfSig = htfTsiSigArr[lastC]?.value ?? 0;
  const xState = detectXTsiCross(htfOsc.scaledTsi, htfOsc.scaledTsiSig, 3);

  return {
    ctf,
    htf1,
    hhtf,
    obLevel1: OSC_OB_LEVEL1,
    obLevel2: OSC_OB_LEVEL2,
    osLevel2: OSC_OS_LEVEL2,
    osLevel1: OSC_OS_LEVEL1,
    wt1: wt1Arr,
    wt2: wt2Arr,
    htfTsi: htfTsiArr,
    htfTsiSig: htfTsiSigArr,
    htfWt1: htfWt1Arr,
    xTsiMarkers,
    summary: {
      wt1: lastWt1,
      wt2: lastWt2,
      htfWt1: lastHtfWt1,
      htfTsi: lastHtfTsi,
      htfTsiSig: lastHtfSig,
      headroomBull: r2(OSC_OB_LEVEL2 - Math.max(lastWt1, lastHtfWt1, lastHtfTsi)),
      headroomBear: r2(Math.min(lastWt1, lastHtfWt1, lastHtfTsi) - OSC_OS_LEVEL2),
      xTsiState: xState.state,
      xTsiBarsAgo: xState.barsAgo,
    },
  };
}
