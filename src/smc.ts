import { formatIstHm, istDateStr } from "./universe.ts";

export interface Candle {
  time: number; // unix seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface DailyLevels {
  pdh: number;
  pdl: number;
  pdc: number;
  range: number;
}

export interface SmcStructEvent {
  time: number;
  type: "BOS" | "CHoCH";
  dir: "bull" | "bear";
  level: number;
}

export interface SmcZone {
  time: number;
  dir: 1 | -1;
  lo: number;
  hi: number;
  dist_pct: number;
  tested?: boolean;
  status?: string;
}

export interface SmcRead {
  price: number;
  vwap: number | null;
  buyers_pct: number | null;
  structure: {
    last: { type: "BOS" | "CHoCH"; dir: "bull" | "bear"; level: number; time: string } | null;
    breaks_today: number;
  };
  order_blocks: SmcZone[];
  fvgs: SmcZone[];
  liquidity: {
    pdh: number | null;
    pdl: number | null;
    or_hi: number | null;
    or_lo: number | null;
    swept: string[];
  };
  events: { time: string; text: string }[];
  chart: {
    events: SmcStructEvent[];
    obs: (SmcZone & { end: null })[];
    fvgs: SmcZone[];
    vwap: { time: number; value: number }[];
  };
}

function r2(x: number): number {
  return Math.round(x * 100) / 100;
}

export function readSmc(candles: Candle[], w = 2, daily?: DailyLevels | null): SmcRead | null {
  if (!candles || candles.length < Math.max(12, 2 * w + 3)) return null;
  const n = candles.length;
  const lastCandle = candles[n - 1];
  const price = lastCandle.close;
  const todayStr = istDateStr(lastCandle.time);
  const todayCandles = candles.filter((c) => istDateStr(c.time) === todayStr);
  const firstTodayTime = todayCandles.length ? todayCandles[0].time : candles[0].time;

  // 1. Swing highs & lows
  const sh: { i: number; px: number; time: number }[] = [];
  const sl: { i: number; px: number; time: number }[] = [];
  for (let i = w; i < n - w; i++) {
    let isH = true;
    let isL = true;
    for (let k = i - w; k <= i + w; k++) {
      if (k === i) continue;
      if (candles[k].high >= candles[i].high) isH = false;
      if (candles[k].low <= candles[i].low) isL = false;
    }
    if (isH) sh.push({ i, px: candles[i].high, time: candles[i].time });
    if (isL) sl.push({ i, px: candles[i].low, time: candles[i].time });
  }

  // 2. BOS & CHoCH structure breaks
  const structEvents: SmcStructEvent[] = [];
  let trend: "bull" | "bear" | null = null;
  let lastH: { i: number; px: number } | null = null;
  let lastL: { i: number; px: number } | null = null;
  let hiPtr = 0;
  let loPtr = 0;
  let brokenH = -1;
  let brokenL = -1;

  const obsRaw: { i: number; time: number; dir: 1 | -1; lo: number; hi: number }[] = [];

  for (let i = 0; i < n; i++) {
    while (hiPtr < sh.length && sh[hiPtr].i + w <= i) {
      lastH = sh[hiPtr++];
    }
    while (loPtr < sl.length && sl[loPtr].i + w <= i) {
      lastL = sl[loPtr++];
    }
    const c = candles[i];
    if (lastH && brokenH !== lastH.i && c.close > lastH.px) {
      const type: "BOS" | "CHoCH" = trend === "bear" ? "CHoCH" : "BOS";
      trend = "bull";
      brokenH = lastH.i;
      structEvents.push({ time: c.time, type, dir: "bull", level: r2(lastH.px) });
      // Find last bearish candle before the impulse for bullish OB
      for (let j = i - 1; j >= Math.max(0, i - 8); j--) {
        if (candles[j].close < candles[j].open) {
          obsRaw.push({ i: j, time: candles[j].time, dir: 1, lo: r2(candles[j].low), hi: r2(candles[j].high) });
          break;
        }
      }
    } else if (lastL && brokenL !== lastL.i && c.close < lastL.px) {
      const type: "BOS" | "CHoCH" = trend === "bull" ? "CHoCH" : "BOS";
      trend = "bear";
      brokenL = lastL.i;
      structEvents.push({ time: c.time, type, dir: "bear", level: r2(lastL.px) });
      // Find last bullish candle before the impulse for bearish OB
      for (let j = i - 1; j >= Math.max(0, i - 8); j--) {
        if (candles[j].close > candles[j].open) {
          obsRaw.push({ i: j, time: candles[j].time, dir: -1, lo: r2(candles[j].low), hi: r2(candles[j].high) });
          break;
        }
      }
    }
  }

  // Filter active order blocks
  const obs: SmcZone[] = [];
  for (const ob of obsRaw.slice(-16)) {
    let invalidated = false;
    let tested = false;
    for (let k = ob.i + 2; k < n; k++) {
      const ck = candles[k];
      if (ob.dir > 0) {
        if (ck.close < ob.lo) { invalidated = true; break; }
        if (ck.low <= ob.hi) tested = true;
      } else {
        if (ck.close > ob.hi) { invalidated = true; break; }
        if (ck.high >= ob.lo) tested = true;
      }
    }
    if (!invalidated) {
      const mid = (ob.lo + ob.hi) / 2;
      obs.push({
        time: ob.time,
        dir: ob.dir,
        lo: ob.lo,
        hi: ob.hi,
        tested,
        dist_pct: r2(((mid / price) - 1) * 100),
      });
    }
  }
  const activeObs = obs.slice(-6);

  // 3. Fair Value Gaps (3-bar imbalances)
  const fvgs: SmcZone[] = [];
  const startFvg = Math.max(2, n - 120);
  for (let i = startFvg; i < n; i++) {
    const c0 = candles[i - 2];
    const c2 = candles[i];
    if (c2.low > c0.high && (c2.low - c0.high) / price > 0.0008) {
      const lo = r2(c0.high);
      const hi = r2(c2.low);
      let status = "open";
      for (let k = i + 1; k < n; k++) {
        if (candles[k].low <= lo) { status = "filled"; break; }
        if (candles[k].low <= hi) status = "part-filled";
      }
      if (status !== "filled") {
        fvgs.push({ time: candles[i - 1].time, dir: 1, lo, hi, status, dist_pct: r2((((lo + hi) / 2 / price) - 1) * 100) });
      }
    } else if (c2.high < c0.low && (c0.low - c2.high) / price > 0.0008) {
      const lo = r2(c2.high);
      const hi = r2(c0.low);
      let status = "open";
      for (let k = i + 1; k < n; k++) {
        if (candles[k].high >= hi) { status = "filled"; break; }
        if (candles[k].high >= lo) status = "part-filled";
      }
      if (status !== "filled") {
        fvgs.push({ time: candles[i - 1].time, dir: -1, lo, hi, status, dist_pct: r2((((lo + hi) / 2 / price) - 1) * 100) });
      }
    }
  }
  const activeFvgs = fvgs.slice(-8);

  // 4. VWAP & buyers % (for today's candles)
  let cumPV = 0;
  let cumV = 0;
  let upVol = 0;
  const vwapArr: { time: number; value: number }[] = [];
  for (const c of todayCandles) {
    const vol = c.volume || 0;
    const tp = (c.high + c.low + c.close) / 3;
    cumPV += tp * vol;
    cumV += vol;
    if (c.close >= c.open) upVol += vol;
    if (cumV > 0) {
      vwapArr.push({ time: c.time, value: r2(cumPV / cumV) });
    }
  }
  const vwapVal = vwapArr.length ? vwapArr[vwapArr.length - 1].value : null;
  const buyersPct = cumV > 0 ? Math.round((upVol / cumV) * 100) : null;

  // 5. Liquidity: PDH, PDL, Opening Range (first 3 bars of today), Sweeps
  let pdh: number | null = daily ? r2(daily.pdh) : null;
  let pdl: number | null = daily ? r2(daily.pdl) : null;
  if (pdh == null) {
    const prevCandles = candles.filter((c) => istDateStr(c.time) !== todayStr);
    if (prevCandles.length) {
      const prevDay = istDateStr(prevCandles[prevCandles.length - 1].time);
      const pd = prevCandles.filter((c) => istDateStr(c.time) === prevDay);
      pdh = r2(Math.max(...pd.map((c) => c.high)));
      pdl = r2(Math.min(...pd.map((c) => c.low)));
    }
  }
  const orBars = todayCandles.slice(0, 3);
  const orHi = orBars.length ? r2(Math.max(...orBars.map((c) => c.high))) : null;
  const orLo = orBars.length ? r2(Math.min(...orBars.map((c) => c.low))) : null;
  const todayHi = todayCandles.length ? Math.max(...todayCandles.map((c) => c.high)) : price;
  const todayLo = todayCandles.length ? Math.min(...todayCandles.map((c) => c.low)) : price;
  const swept: string[] = [];
  if (pdh != null && todayHi > pdh) swept.push("PDH");
  if (pdl != null && todayLo < pdl) swept.push("PDL");

  // 6. Event timeline for today
  const todayStruct = structEvents.filter((e) => e.time >= firstTodayTime);
  const lastEv = structEvents.length ? structEvents[structEvents.length - 1] : null;
  const timeline: { time: string; text: string }[] = todayStruct.slice(-10).map((e) => ({
    time: formatIstHm(e.time),
    text: `${e.type} ${e.dir === "bull" ? "up" : "down"} @ ${e.level}`,
  }));
  if (swept.length && todayCandles.length) {
    timeline.unshift({
      time: formatIstHm(todayCandles[0].time),
      text: `Liquidity swept: ${swept.join(", ")}`,
    });
  }

  return {
    price: r2(price),
    vwap: vwapVal,
    buyers_pct: buyersPct,
    structure: {
      last: lastEv
        ? { type: lastEv.type, dir: lastEv.dir, level: lastEv.level, time: formatIstHm(lastEv.time) }
        : null,
      breaks_today: todayStruct.length,
    },
    order_blocks: activeObs.slice().reverse(),
    fvgs: activeFvgs.slice().reverse(),
    liquidity: {
      pdh,
      pdl,
      or_hi: orHi,
      or_lo: orLo,
      swept,
    },
    events: timeline.slice(-16),
    chart: {
      events: structEvents.slice(-40),
      obs: activeObs.map((z) => ({ ...z, end: null })),
      fvgs: activeFvgs,
      vwap: vwapArr,
    },
  };
}
