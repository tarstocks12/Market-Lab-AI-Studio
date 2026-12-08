import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import type { Candle } from "../../src/smc.ts";
import { istDateStr } from "../../src/universe.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CACHE_ROOT = path.resolve(__dirname, "..", "..", ".upstox-cache");
const CANDLE_DIR = path.join(CACHE_ROOT, "candles");

export type DataSourceTag = "upstox_readonly";

export interface CachedCandleSeries {
  source: DataSourceTag;
  sym: string;
  tf: string;
  instrumentKey: string;
  updatedAt: number;
  lastDateKey: string;
  candles: Candle[];
}

export const UPSTOX_CACHE_TTL_MS: Record<string, number> = {
  "1m": 2 * 60 * 1000,   // 2 min
  "5m": 4 * 60 * 1000,   // >= 4 min
  "15m": 8 * 60 * 1000,  // 8 min
  "60m": 15 * 60 * 1000, // >= 15 min (1H)
  "1d": 60 * 60 * 1000,  // >= 60 min (1D)
  "1w": 60 * 60 * 1000,
  "1M": 60 * 60 * 1000,
};

const MEM_CACHE = new Map<string, CachedCandleSeries>();

function ensureDirs(): void {
  if (!fs.existsSync(CANDLE_DIR)) {
    fs.mkdirSync(CANDLE_DIR, { recursive: true });
  }
}

function safeCacheFile(sym: string, tf: string): string {
  const cleanSym = sym.toUpperCase().replace(/[^A-Z0-9_-]/g, "_");
  const cleanTf = tf.replace(/[^a-zA-Z0-9_-]/g, "_");
  const resolved = path.resolve(CANDLE_DIR, `upstox_${cleanSym}_${cleanTf}.json`);
  if (!resolved.startsWith(CANDLE_DIR + path.sep)) {
    throw new Error("Invalid cache path");
  }
  return resolved;
}

export function getUpstoxCacheRoot(): string {
  if (!fs.existsSync(CACHE_ROOT)) {
    fs.mkdirSync(CACHE_ROOT, { recursive: true });
  }
  return CACHE_ROOT;
}

export function readUpstoxCachedSeries(sym: string, tf: string): CachedCandleSeries | null {
  const key = `${sym.toUpperCase()}|${tf}`;
  const mem = MEM_CACHE.get(key);
  if (mem && mem.source === "upstox_readonly") {
    return mem;
  }
  try {
    const filePath = safeCacheFile(sym, tf);
    if (!fs.existsSync(filePath)) return null;
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as CachedCandleSeries;
    // Strict source isolation: never return non-Upstox series from this cache
    if (!raw || raw.source !== "upstox_readonly" || !Array.isArray(raw.candles)) {
      return null;
    }
    MEM_CACHE.set(key, raw);
    return raw;
  } catch {
    return null;
  }
}

export function isUpstoxCacheFresh(series: CachedCandleSeries | null, tf: string): boolean {
  if (!series || series.source !== "upstox_readonly" || !series.candles.length) return false;
  const ttl = UPSTOX_CACHE_TTL_MS[tf] ?? 4 * 60 * 1000;
  return Date.now() - series.updatedAt < ttl;
}

export function mergeAndWriteUpstoxSeries(
  sym: string,
  tf: string,
  instrumentKey: string,
  incomingCandles: Candle[],
  existing?: CachedCandleSeries | null
): CachedCandleSeries {
  const byTime = new Map<number, Candle>();
  if (existing && existing.source === "upstox_readonly" && Array.isArray(existing.candles)) {
    for (const c of existing.candles) {
      if (Number.isFinite(c.time) && Number.isFinite(c.close)) {
        byTime.set(c.time, c);
      }
    }
  }
  for (const c of incomingCandles) {
    if (Number.isFinite(c.time) && Number.isFinite(c.close)) {
      byTime.set(c.time, c);
    }
  }

  const merged = Array.from(byTime.values()).sort((a, b) => a.time - b.time);
  const lastDateKey = merged.length ? istDateStr(merged[merged.length - 1].time) : "";
  const record: CachedCandleSeries = {
    source: "upstox_readonly",
    sym: sym.toUpperCase(),
    tf,
    instrumentKey,
    updatedAt: Date.now(),
    lastDateKey,
    candles: merged,
  };

  const key = `${sym.toUpperCase()}|${tf}`;
  MEM_CACHE.set(key, record);

  try {
    ensureDirs();
    const filePath = safeCacheFile(sym, tf);
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(record), "utf8");
    fs.renameSync(tmpPath, filePath);
  } catch {
    // Non-fatal: keep in-memory cache even if disk write fails
  }

  return record;
}

export function clearUpstoxMemoryCache(): void {
  MEM_CACHE.clear();
}
