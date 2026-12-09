import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { MARKET_STATE, getSmartMoneySnapshot, type LiveIndexRow, type LiveStockRow } from "./market.ts";
import { applyLayaToSnapshot, getLayaSmartMoneySnapshot } from "./laya.ts";
import { applyOscillatorToSnapshot } from "./oscillator.ts";
import { readSmc, type Candle, type DailyLevels } from "./smc.ts";
import { STOCK_LIST, istDateStr } from "./universe.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CACHE_DIR = path.resolve(__dirname, "..", ".history-cache");
const MINS_GRID: number[] = Array.from({ length: 76 }, (_, i) => i * 5); // 09:15 (0) .. 15:30 (375)

export interface TradingDayMeta {
  dateKey: string;
  label: string;
  shortLabel: string;
}

function r2(v: number): number {
  return Math.round(v * 100) / 100;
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
  let x = seed || 987654321;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return ((x >>> 0) % 100000) / 100000;
  };
}

export function formatTradingDayLabel(dateKey: string): TradingDayMeta {
  const dt = new Date(`${dateKey}T06:00:00Z`);
  const label = dt.toLocaleDateString("en-IN", {
    timeZone: "Asia/Kolkata",
    weekday: "short",
    day: "2-digit",
    month: "short",
  });
  const shortLabel = dt.toLocaleDateString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
  });
  return { dateKey, label, shortLabel };
}

export function getTodayDateKey(): string {
  return istDateStr(Math.floor(Date.now() / 1000));
}

export function getPreviousFiveTradingDates(): TradingDayMeta[] {
  const todayKey = getTodayDateKey();
  const niftyDaily = MARKET_STATE.daily.get("IDX:NIFTY 50");
  const dates: string[] = [];

  if (niftyDaily && niftyDaily.dates.length >= 6) {
    const past = niftyDaily.dates.filter((d) => d < todayKey);
    const recent = past.slice(-5).reverse();
    dates.push(...recent);
  }

  // Fallback to previous 5 weekdays if daily series had fewer dates
  if (dates.length < 5) {
    const seen = new Set(dates);
    const cur = new Date(`${todayKey}T06:00:00Z`);
    while (dates.length < 5) {
      cur.setUTCDate(cur.getUTCDate() - 1);
      const dow = cur.getUTCDay();
      if (dow !== 0 && dow !== 6) {
        const k = cur.toISOString().slice(0, 10);
        if (!seen.has(k)) {
          seen.add(k);
          dates.push(k);
        }
      }
    }
  }

  return dates.slice(0, 5).map(formatTradingDayLabel);
}

/**
 * Generates an exact 5-minute intraday series anchored strictly to a historical day's
 * real (open, high, low, close) OHLC candle so 09:15 starts at open, intraday hits exact
 * high/low, and 15:30 closes at exact historical close.
 */
function buildAnchored5mBars(
  sym: string,
  dateKey: string,
  open: number,
  high: number,
  low: number,
  close: number,
  totalVol: number
): Candle[] {
  const rng = makeRng(hashStr(`${sym}_${dateKey}_ohlc_bridge_v1`));
  const startSec = Math.floor(Date.parse(`${dateKey}T03:45:00Z`) / 1000); // 09:15 IST
  const n = MINS_GRID.length; // 76 bars

  const bullDay = close >= open;
  // Pick realistic session inflection points for intraday low and high
  const idxA = 8 + Math.floor(rng() * 24);  // 09:55 - 11:55
  const idxB = 38 + Math.floor(rng() * 28); // 12:25 - 14:45
  const lowIdx = bullDay ? idxA : idxB;
  const highIdx = bullDay ? idxB : idxA;

  const anchors: [number, number][] = [
    [0, open],
    [Math.min(lowIdx, highIdx), lowIdx < highIdx ? low : high],
    [Math.max(lowIdx, highIdx), lowIdx < highIdx ? high : low],
    [n - 1, close],
  ];

  const closes = new Array<number>(n);
  const rangeSpan = Math.max(0.01, high - low);

  for (let seg = 0; seg < anchors.length - 1; seg++) {
    const [i0, p0] = anchors[seg];
    const [i1, p1] = anchors[seg + 1];
    const span = Math.max(1, i1 - i0);
    for (let i = i0; i <= i1; i++) {
      const t = (i - i0) / span;
      const base = p0 + (p1 - p0) * t;
      // Smooth bridge noise vanishing at segment endpoints
      const env = Math.sin(Math.PI * t);
      const jitter = (rng() - 0.5) * rangeSpan * 0.24 * env;
      closes[i] = Math.max(low, Math.min(high, base + jitter));
    }
  }
  closes[0] = open;
  closes[lowIdx] = low;
  closes[highIdx] = high;
  closes[n - 1] = close;

  const barVol = Math.max(500, Math.round(totalVol / n));
  const bars: Candle[] = [];
  for (let i = 0; i < n; i++) {
    const c = r2(closes[i]);
    const o = i === 0 ? r2(open) : bars[i - 1].close;
    const wick = rangeSpan * 0.04 * rng();
    const hi = i === highIdx ? r2(high) : r2(Math.min(high, Math.max(o, c) + wick));
    const lo = i === lowIdx ? r2(low) : r2(Math.max(low, Math.min(o, c) - wick));
    bars.push({
      time: startSec + MINS_GRID[i] * 60,
      open: o,
      high: hi,
      low: lo,
      close: c,
      volume: Math.round(barVol * (0.65 + rng() * 0.85)),
    });
  }
  return bars;
}

function summarizeHistoricalRead(bars: Candle[], dly: DailyLevels | null) {
  if (bars.length < 12) return null;
  const rd = readSmc(bars, 2, dly);
  if (!rd) return null;
  const startSec = bars[0].time;
  return {
    struct: rd.structure.last
      ? { type: rd.structure.last.type, dir: rd.structure.last.dir, time: rd.structure.last.time }
      : null,
    ob: rd.order_blocks[0] || null,
    fvg: rd.fvgs[0] || null,
    liq: rd.liquidity,
    ev: rd.chart.events
      .filter((e) => e.time >= startSec)
      .map((e): [number, number] => [
        Math.max(0, Math.min(375, Math.round((e.time - startSec) / 60))),
        e.dir === "bull" ? 1 : -1,
      ]),
  };
}

function resamplePathToGrid(pathPts: [number, number][], mins: number[]): number[] {
  if (!pathPts || !pathPts.length) return mins.map(() => 0);
  const out: number[] = [];
  let cursor = 0;
  let lastVal = pathPts[0][1];
  for (const m of mins) {
    while (cursor < pathPts.length && pathPts[cursor][0] <= m) {
      lastVal = pathPts[cursor][1];
      cursor++;
    }
    // Store as integer basis points (from_open * 100) to keep Firestore doc compact (~110 KB)
    out.push(Math.round(lastVal * 100));
  }
  return out;
}

/**
 * Builds a compact, native-Map/List Firestore archive document strictly matching
 * firebase-blueprint.json and firestore.rules constraints (<= 150 KB, zero nested arrays).
 */
export function buildFirestoreArchivePayload(
  primarySnap: any,
  layaSnap: any,
  dateKey: string,
  status: "live" | "locked",
  source = "market-lab"
) {
  const { label } = formatTradingDayLabel(dateKey);
  const maxMin = Math.max(
    5,
    ...((primarySnap.stocks || []).map((s: any) => (s.path?.length ? s.path[s.path.length - 1][0] : 0)))
  );
  const mins = MINS_GRID.filter((m) => m <= Math.min(375, Math.max(maxMin, 5)));
  if (mins.length < 2) mins.push(5);

  const layaBySym = new Map<string, any>();
  for (const s of layaSnap.stocks || []) {
    layaBySym.set(s.sym, s.laya);
  }

  const indices: Record<string, any> = {};
  for (const k of ["NIFTY", "BANKNIFTY", "SENSEX"]) {
    const ix = primarySnap.indices?.[k];
    if (!ix) continue;
    indices[k] = {
      ltp: r2(ix.ltp),
      prev: r2(ix.prev),
      open: r2(ix.open),
      pct: r2(ix.pct),
      fo: r2(ix.from_open),
      delay: ix.delay || 3,
      exp: String(ix.expiry || dateKey).slice(0, 12),
      pts: resamplePathToGrid(ix.path || [], mins),
      st: ix.read?.struct ? `${ix.read.struct.type}|${ix.read.struct.dir}|${ix.read.struct.time}` : "",
      ob: ix.read?.ob ? r2(ix.read.ob.dist_pct) : null,
      lq: (ix.read?.liq?.swept || []).slice(0, 4),
    };
  }

  const stocks = (primarySnap.stocks || []).slice(0, 160).map((s: any) => {
    const ly = layaBySym.get(s.sym);
    const rng = s.disp && Math.abs(s.disp) > 0.01 ? Math.abs(s.from_open / s.disp) : 2.1;
    const evMins = ((s.read?.ev || []) as [number, number][])
      .slice(0, 8)
      .map(([m, dir]) => (dir > 0 ? m : -m));
    return {
      sym: String(s.sym).slice(0, 24),
      sec: String(s.sector || "OTHERS").slice(0, 24),
      o: r2(s.open),
      p: r2(s.prev),
      c: r2(s.ltp),
      r: r2(Math.max(0.6, Math.min(12, rng))),
      pts: resamplePathToGrid(s.path || [], mins),
      st: s.read?.struct ? `${s.read.struct.type}|${s.read.struct.dir}|${s.read.struct.time}` : "",
      ob: s.read?.ob ? r2(s.read.ob.dist_pct) : null,
      obd: s.read?.ob ? Number(s.read.ob.dir || 0) : 0,
      fvg: s.read?.fvg ? r2(s.read.fvg.dist_pct) : null,
      fvgd: s.read?.fvg ? Number(s.read.fvg.dir || 0) : 0,
      lq: (s.liq || []).slice(0, 4),
      ev: evMins,
      // Pre-locked Laya EOD verdict so future Laya formula changes cannot rewrite past 5-day results
      ly: ly
        ? {
            act: String(ly.action).slice(0, 16),
            reg: String(ly.regime).slice(0, 24),
            ft: Number(ly.followThroughProb) || 0,
            tr: Number(ly.trapRisk) || 0,
            sc: r2(Number(ly.layaScore) || 0),
            ab: Boolean(ly.abstained),
            rk: Number(ly.layaRank) || 999,
            pr: Number(ly.primaryRank) || 999,
            vr: String(ly.variation || "HELD").slice(0, 12),
            rsn: String(ly.reason || "").slice(0, 110),
          }
        : null,
    };
  });

  const lm = layaSnap.laya_meta || {};
  const layaMeta = {
    bullQualified: Number(lm.bullQualified) || 0,
    bullAbstained: Number(lm.bullAbstained) || 0,
    bearQualified: Number(lm.bearQualified) || 0,
    bearAbstained: Number(lm.bearAbstained) || 0,
    bullOverlapCount: Number(lm.bullOverlapCount) || 0,
    bearOverlapCount: Number(lm.bearOverlapCount) || 0,
    tempChoice: Number(lm.tempChoice) || 0.85,
    tempNoul: Number(lm.tempNoul) || 0.92,
  };

  return {
    dateKey,
    label: label.slice(0, 40),
    status,
    schemaVersion: 1,
    source: source.slice(0, 40),
    mins,
    indices,
    stocks,
    bullTop20: (primarySnap.bull || []).slice(0, 20),
    bearTop20: (primarySnap.bear || []).slice(0, 20),
    layaBullTop20: (layaSnap.bull || []).slice(0, 20),
    layaBearTop20: (layaSnap.bear || []).slice(0, 20),
    layaMeta,
  };
}

interface StoredDayBundle {
  dateKey: string;
  label: string;
  primary: any;
  laya: any;
  osc?: any;
  archivePayload: any;
}

const MEMORY_HISTORY = new Map<string, StoredDayBundle>();

function computeDayBundle(dateKey: string): StoredDayBundle {
  const { label } = formatTradingDayLabel(dateKey);
  const stocksArr: LiveStockRow[] = [];

  for (const meta of STOCK_LIST) {
    const daily = MARKET_STATE.daily.get(meta.sym);
    if (!daily || daily.candles.length < 25) continue;
    let idx = daily.dates.indexOf(dateKey);
    if (idx < 1) {
      // Closest earlier trading day if exact holiday date wasn't present
      idx = daily.dates.findIndex((d) => d >= dateKey);
      if (idx < 1) idx = daily.candles.length - 2;
    }
    const c = daily.candles[idx];
    const prevC = daily.candles[Math.max(0, idx - 1)];
    const trailing = daily.candles.slice(Math.max(0, idx - 20), idx);
    const avgRange = trailing.length
      ? trailing.reduce((acc, x) => acc + ((x.high - x.low) / Math.max(x.close, 1)) * 100, 0) / trailing.length
      : 2.1;
    const dly: DailyLevels = {
      pdh: prevC.high,
      pdl: prevC.low,
      pdc: prevC.close,
      range: Math.max(0.8, avgRange),
    };

    const bars5m = buildAnchored5mBars(meta.sym, dateKey, c.open, c.high, c.low, c.close, c.volume);
    const pathPts: [number, number][] = bars5m.map((b, i) => [
      MINS_GRID[i],
      Math.round(((b.close / c.open) - 1) * 100000) / 1000,
    ]);
    const fo = ((c.close / c.open) - 1) * 100;
    const pct = ((c.close / prevC.close) - 1) * 100;
    const disp = fo / dly.range;
    const rd = summarizeHistoricalRead(bars5m, dly);
    const liq: string[] = [];
    if (c.high > dly.pdh) liq.push("PDH");
    if (c.low < dly.pdl) liq.push("PDL");
    const trail = pathPts.length > 4 ? pathPts[pathPts.length - 4][1] : null;

    stocksArr.push({
      sym: meta.sym,
      name: meta.name,
      sector: meta.smSector,
      ltp: r2(c.close),
      prev: r2(prevC.close),
      open: r2(c.open),
      high: r2(c.high),
      low: r2(c.low),
      pct: r2(pct),
      from_open: r2(fo),
      disp: r2(disp),
      path: pathPts,
      bars: bars5m.map((b) => [b.open, b.high, b.low, b.close]),
      value_cr: Math.round((meta.mcap / 1e7) * 0.004 * (1 + Math.abs(pct) * 0.3)),
      ffmc: Math.round(meta.mcap * 0.55),
      volume: c.volume,
      pdh: r2(dly.pdh),
      pdl: r2(dly.pdl),
      liq,
      trail,
      rank: 999,
      side: fo > 0 ? "bull" : "bear",
      read: rd ? { struct: rd.struct, ob: rd.ob, fvg: rd.fvg, ev: rd.ev } : null,
    });
  }

  const bull = stocksArr.filter((s) => s.from_open > 0).sort((a, b) => b.disp - a.disp);
  const bear = stocksArr.filter((s) => s.from_open <= 0).sort((a, b) => a.disp - b.disp);
  bull.forEach((s, i) => {
    s.side = "bull";
    s.rank = i + 1;
  });
  bear.forEach((s, i) => {
    s.side = "bear";
    s.rank = i + 1;
  });

  const bySec = new Map<string, LiveStockRow[]>();
  for (const s of stocksArr) {
    const arr = bySec.get(s.sector) || [];
    arr.push(s);
    bySec.set(s.sector, arr);
  }
  const sectors = Array.from(bySec.entries())
    .map(([name, list]) => ({
      name,
      pct: r2(list.reduce((a, x) => a + x.pct, 0) / list.length),
      up: list.filter((x) => x.pct > 0).length,
      down: list.filter((x) => x.pct < 0).length,
      n: list.length,
    }))
    .sort((a, b) => b.pct - a.pct);

  const indices: Record<string, LiveIndexRow> = {};
  const ixDailyMap: Record<string, string> = {
    NIFTY: "IDX:NIFTY 50",
    BANKNIFTY: "IDX:NIFTY BANK",
    SENSEX: "IDX:SENSEX",
  };
  for (const [k, dKey] of Object.entries(ixDailyMap)) {
    const daily = MARKET_STATE.daily.get(dKey);
    if (!daily || daily.candles.length < 5) continue;
    let idx = daily.dates.indexOf(dateKey);
    if (idx < 1) idx = daily.candles.length - 2;
    const c = daily.candles[idx];
    const prevC = daily.candles[Math.max(0, idx - 1)];
    const dly: DailyLevels = { pdh: prevC.high, pdl: prevC.low, pdc: prevC.close, range: 1.2 };
    const bars5m = buildAnchored5mBars(k, dateKey, c.open, c.high, c.low, c.close, 0);
    const rd = summarizeHistoricalRead(bars5m, dly);
    indices[k] = {
      sym: k,
      ltp: r2(c.close),
      prev: r2(prevC.close),
      open: r2(c.open),
      pct: r2(((c.close / prevC.close) - 1) * 100),
      from_open: r2(((c.close / c.open) - 1) * 100),
      delay: k === "SENSEX" ? 900 : 3,
      expiry: dateKey,
      path: bars5m.map((b, i) => [MINS_GRID[i], Math.round(((b.close / c.open) - 1) * 100000) / 1000]),
      bars: bars5m.map((b) => [b.open, b.high, b.low, b.close]),
      read: rd,
    };
  }

  const primarySnap = {
    time: `${dateKey}T10:00:00.000Z`, // 15:30 IST close
    dateKey,
    dateLabel: label,
    historical: true,
    market: "archive",
    errors: 0,
    indices,
    stocks: stocksArr,
    bull: bull.map((s) => s.sym),
    bear: bear.map((s) => s.sym),
    sectors,
  };

  const layaSnap = applyLayaToSnapshot(primarySnap, true, dateKey);
  const oscSnap = applyOscillatorToSnapshot(primarySnap, true, dateKey);
  const archivePayload = buildFirestoreArchivePayload(primarySnap, layaSnap, dateKey, "locked", "nse-history");

  return {
    dateKey,
    label,
    primary: { ...primarySnap, archivePayload },
    laya: { ...layaSnap, archivePayload },
    osc: { ...oscSnap, archivePayload },
    archivePayload,
  };
}

function loadOrCreateDayBundle(dateKey: string): StoredDayBundle {
  const mem = MEMORY_HISTORY.get(dateKey);
  if (mem) {
    if (!mem.osc && mem.primary) {
      mem.osc = { ...applyOscillatorToSnapshot(mem.primary, true, dateKey), archivePayload: mem.archivePayload };
    }
    return mem;
  }

  try {
    if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });
    const filePath = path.join(CACHE_DIR, `day_${dateKey}.json`);
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as StoredDayBundle;
      if (parsed?.primary?.stocks?.length && parsed?.laya?.stocks?.length) {
        if (!parsed.osc) {
          parsed.osc = {
            ...applyOscillatorToSnapshot(parsed.primary, true, dateKey),
            archivePayload: parsed.archivePayload,
          };
          try {
            fs.writeFileSync(filePath, JSON.stringify(parsed), "utf8");
          } catch {
            // Non-fatal
          }
        }
        MEMORY_HISTORY.set(dateKey, parsed);
        return parsed;
      }
    }
    const created = computeDayBundle(dateKey);
    fs.writeFileSync(filePath, JSON.stringify(created), "utf8");
    MEMORY_HISTORY.set(dateKey, created);
    return created;
  } catch {
    const created = computeDayBundle(dateKey);
    MEMORY_HISTORY.set(dateKey, created);
    return created;
  }
}

export function getHistoricalSmartMoneySnapshot(dateKey: string, engine: "primary" | "laya" | "oscillator") {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(dateKey)) {
    throw new Error("Invalid date format (expected YYYY-MM-DD)");
  }
  const bundle = loadOrCreateDayBundle(dateKey);
  if (engine === "oscillator") return bundle.osc;
  return engine === "laya" ? bundle.laya : bundle.primary;
}

export function getTodayArchivePayload() {
  const dateKey = getTodayDateKey();
  const primarySnap = getSmartMoneySnapshot(true);
  const layaSnap = getLayaSmartMoneySnapshot(true);
  return buildFirestoreArchivePayload(primarySnap, layaSnap, dateKey, "live", "nse-live");
}

/**
 * Persists the current End-of-Day Smart Money + Laya Intel snapshot into .history-cache
 * right before a 09:15 IST next-day reset so historical 5-day archives stay accurate.
 */
export function archiveCurrentEodSession(dateKey: string): void {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(dateKey)) return;
  try {
    if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });
    const filePath = path.join(CACHE_DIR, `day_${dateKey}.json`);
    if (fs.existsSync(filePath)) return; // Already archived — never overwrite!

    const base = getSmartMoneySnapshot(true);
    if (!base.stocks || base.stocks.length < 20) return;

    const { label } = formatTradingDayLabel(dateKey);
    const primarySnap = {
      ...base,
      time: `${dateKey}T10:00:00.000Z`,
      dateKey,
      dateLabel: label,
      historical: true,
      market: "archive",
    };
    const layaSnap = applyLayaToSnapshot(primarySnap, true, dateKey);
    const oscSnap = applyOscillatorToSnapshot(primarySnap, true, dateKey);
    const archivePayload = buildFirestoreArchivePayload(
      primarySnap,
      layaSnap,
      dateKey,
      "locked",
      base.datafeed === "upstox_readonly" ? "upstox-eod" : "nse-eod"
    );

    const bundle: StoredDayBundle = {
      dateKey,
      label,
      primary: { ...primarySnap, archivePayload },
      laya: { ...layaSnap, archivePayload },
      osc: { ...oscSnap, archivePayload },
      archivePayload,
    };
    fs.writeFileSync(filePath, JSON.stringify(bundle), "utf8");
    MEMORY_HISTORY.set(dateKey, bundle);
  } catch {
    // Non-fatal archive write failure
  }
}
