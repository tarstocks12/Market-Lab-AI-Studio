import fs from "fs";
import path from "path";
import zlib from "zlib";
import type { Candle } from "../../src/smc.ts";
import { istDateStr, sessionMinute } from "../../src/universe.ts";
import {
  getUpstoxCacheRoot,
  isUpstoxCacheFresh,
  mergeAndWriteUpstoxSeries,
  readUpstoxCachedSeries,
} from "./upstoxCache.ts";

// ==================== CONSTANTS & INDEX MAPPINGS ====================

const UPSTOX_API_BASE = "https://api.upstox.com";
const UPSTOX_NSE_INSTRUMENTS_URL =
  "https://assets.upstox.com/market-quote/instruments/exchange/NSE.json.gz";
const INSTRUMENT_CACHE_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

// Shared-token half-budget hard limits (account limits: 50/s, 500/m, 2000/30m)
// Conservatively reserves >55% of Upstox quota for concurrent sibling app (BackTestAlgo) + buffer.
export const UPSTOX_BUDGET_CAPS = {
  maxPerSecond: 2,
  minSpacingMs: 450,
  maxConcurrency: 2,
  maxPerMinute: 160,
  maxPer30Min: 850,
  backoffScheduleMs: [1500, 3000, 6000] as const,
};

export const UPSTOX_INDEX_KEYS: Record<string, string> = {
  NIFTY: "NSE_INDEX|Nifty 50",
  "NIFTY 50": "NSE_INDEX|Nifty 50",
  "IDX:NIFTY 50": "NSE_INDEX|Nifty 50",
  "^NSEI": "NSE_INDEX|Nifty 50",

  BANKNIFTY: "NSE_INDEX|Nifty Bank",
  "NIFTY BANK": "NSE_INDEX|Nifty Bank",
  "IDX:NIFTY BANK": "NSE_INDEX|Nifty Bank",
  "^NSEBANK": "NSE_INDEX|Nifty Bank",

  FINNIFTY: "NSE_INDEX|Nifty Fin Service",
  "NIFTY FINANCIAL SERVICES": "NSE_INDEX|Nifty Fin Service",
  "IDX:NIFTY FINANCIAL SERVICES": "NSE_INDEX|Nifty Fin Service",
  "NIFTY_FIN_SERVICE.NS": "NSE_INDEX|Nifty Fin Service",

  MIDCPNIFTY: "NSE_INDEX|NIFTY MID SELECT",
  INDIAVIX: "NSE_INDEX|India VIX",

  "NIFTY IT": "NSE_INDEX|Nifty IT",
  "IDX:NIFTY IT": "NSE_INDEX|Nifty IT",
  "^CNXIT": "NSE_INDEX|Nifty IT",

  "NIFTY AUTO": "NSE_INDEX|Nifty Auto",
  "IDX:NIFTY AUTO": "NSE_INDEX|Nifty Auto",
  "^CNXAUTO": "NSE_INDEX|Nifty Auto",

  "NIFTY PHARMA": "NSE_INDEX|Nifty Pharma",
  "IDX:NIFTY PHARMA": "NSE_INDEX|Nifty Pharma",
  "^CNXPHARMA": "NSE_INDEX|Nifty Pharma",

  "NIFTY FMCG": "NSE_INDEX|Nifty FMCG",
  "IDX:NIFTY FMCG": "NSE_INDEX|Nifty FMCG",
  "^CNXFMCG": "NSE_INDEX|Nifty FMCG",

  "NIFTY METAL": "NSE_INDEX|Nifty Metal",
  "IDX:NIFTY METAL": "NSE_INDEX|Nifty Metal",
  "^CNXMETAL": "NSE_INDEX|Nifty Metal",

  "NIFTY REALTY": "NSE_INDEX|Nifty Realty",
  "IDX:NIFTY REALTY": "NSE_INDEX|Nifty Realty",
  "^CNXREALTY": "NSE_INDEX|Nifty Realty",

  "NIFTY ENERGY": "NSE_INDEX|Nifty Energy",
  "IDX:NIFTY ENERGY": "NSE_INDEX|Nifty Energy",
  "^CNXENERGY": "NSE_INDEX|Nifty Energy",

  "NIFTY PSU BANK": "NSE_INDEX|Nifty PSU Bank",
  "IDX:NIFTY PSU BANK": "NSE_INDEX|Nifty PSU Bank",
  "^CNXPSUBANK": "NSE_INDEX|Nifty PSU Bank",

  "NIFTY MEDIA": "NSE_INDEX|Nifty Media",
  "IDX:NIFTY MEDIA": "NSE_INDEX|Nifty Media",
  "^CNXMEDIA": "NSE_INDEX|Nifty Media",

  "NIFTY INFRASTRUCTURE": "NSE_INDEX|Nifty Infra",
  "IDX:NIFTY INFRASTRUCTURE": "NSE_INDEX|Nifty Infra",
  "^CNXINFRA": "NSE_INDEX|Nifty Infra",

  "NIFTY HEALTHCARE INDEX": "NSE_INDEX|Nifty Healthcare",
  "IDX:NIFTY HEALTHCARE INDEX": "NSE_INDEX|Nifty Healthcare",
  "NIFTY_HEALTHCARE.NS": "NSE_INDEX|Nifty Healthcare",

  "NIFTY CONSUMER DURABLES": "NSE_INDEX|Nifty Consr Durbl",
  "IDX:NIFTY CONSUMER DURABLES": "NSE_INDEX|Nifty Consr Durbl",
  "NIFTY_CONSR_DURBL.NS": "NSE_INDEX|Nifty Consr Durbl",

  SENSEX: "BSE_INDEX|SENSEX",
  "IDX:SENSEX": "BSE_INDEX|SENSEX",
  "^BSESN": "BSE_INDEX|SENSEX",
};

// ==================== ERROR CLASSES ====================

export class UpstoxAuthError extends Error {
  readonly statusCode: number;
  constructor(message = "Upstox access token rejected or expired (HTTP 401)", statusCode = 401) {
    super(message);
    this.name = "UpstoxAuthError";
    this.statusCode = statusCode;
  }
}

export class UpstoxBudgetExceededError extends Error {
  readonly windowName: "1m" | "30m";
  readonly retryAfterMs: number;
  constructor(windowName: "1m" | "30m", retryAfterMs: number) {
    super(`Upstox shared-token ${windowName} rate budget reached (retry in ${Math.ceil(retryAfterMs / 1000)}s)`);
    this.name = "UpstoxBudgetExceededError";
    this.windowName = windowName;
    this.retryAfterMs = retryAfterMs;
  }
}

export class UpstoxRateLimitError extends Error {
  constructor(message = "Upstox HTTP 429 Too Many Requests") {
    super(message);
    this.name = "UpstoxRateLimitError";
  }
}

// ==================== TYPES ====================

export type TokenSource = "session" | "env" | "none";

export interface UpstoxBudgetStats {
  requestsLast1s: number;
  maxPer1s: number;
  minSpacingMs: number;
  maxConcurrency: number;
  requestsLast1m: number;
  maxPer1m: number;
  requestsLast30m: number;
  maxPer30m: number;
  remaining30m: number;
  utilizationPct: number;
  pausedUntil: number | null;
  consecutive429s: number;
  total429s: number;
  queuedCount: number;
  inFlightCount: number;
  cacheHits: number;
  cacheMisses: number;
  totalRequests: number;
}

export interface UpstoxFullQuote {
  symbol: string;
  instrumentKey: string;
  ltp: number;
  open: number;
  high: number;
  low: number;
  prevClose: number;
  prevCloseValid: boolean; // false when EOD settlement sets ohlc.close === ltp and net_change === 0
  volume: number;
  vwap: number; // average_price from Upstox Full Market Quote v2
  netChange: number;
  timestamp: number; // Unix seconds
  totalBuyQty?: number;
  totalSellQty?: number;
  oi?: number;
  oiDayHigh?: number;
  oiDayLow?: number;
  upperCircuit?: number;
  lowerCircuit?: number;
  bid1?: number;
  ask1?: number;
  spreadPct?: number;
}

export interface UpstoxVerificationResult {
  ok: boolean;
  symbol: string;
  instrumentKey: string;
  ltp: number;
  open: number;
  high: number;
  low: number;
  prevClose: number;
  timestamp: number;
  latencyMs: number;
  error?: string;
}

// ==================== SHARED-TOKEN 3-WINDOW RATE LIMITER ====================

interface QueuedTask<T> {
  fn: () => Promise<T>;
  resolve: (v: T) => void;
  reject: (err: unknown) => void;
}

export class UpstoxRateLimiter {
  private readonly timestamps: number[] = []; // timestamps (ms) of requests in the last 30 min
  private readonly queue: QueuedTask<any>[] = [];
  private activeWorkers = 0;
  private lastDispatchAt = 0;
  private pausedUntil = 0;
  private consecutive429s = 0;
  private total429s = 0;
  private cacheHits = 0;
  private cacheMisses = 0;
  private totalRequests = 0;
  private pumpScheduled = false;

  recordCacheHit(): void {
    this.cacheHits++;
  }

  recordCacheMiss(): void {
    this.cacheMisses++;
  }

  private prune(now: number): void {
    const cutoff30m = now - 30 * 60 * 1000;
    while (this.timestamps.length > 0 && this.timestamps[0] < cutoff30m) {
      this.timestamps.shift();
    }
  }

  private countSince(now: number, windowMs: number): number {
    const cutoff = now - windowMs;
    let c = 0;
    for (let i = this.timestamps.length - 1; i >= 0; i--) {
      if (this.timestamps[i] >= cutoff) c++;
      else break;
    }
    return c;
  }

  getBudgetStats(): UpstoxBudgetStats {
    const now = Date.now();
    this.prune(now);
    const requestsLast1s = this.countSince(now, 1000);
    const requestsLast1m = this.countSince(now, 60 * 1000);
    const requestsLast30m = this.timestamps.length;
    const remaining30m = Math.max(0, UPSTOX_BUDGET_CAPS.maxPer30Min - requestsLast30m);
    const utilizationPct = Math.min(
      100,
      Math.round((requestsLast30m / UPSTOX_BUDGET_CAPS.maxPer30Min) * 1000) / 10
    );

    return {
      requestsLast1s,
      maxPer1s: UPSTOX_BUDGET_CAPS.maxPerSecond,
      minSpacingMs: UPSTOX_BUDGET_CAPS.minSpacingMs,
      maxConcurrency: UPSTOX_BUDGET_CAPS.maxConcurrency,
      requestsLast1m,
      maxPer1m: UPSTOX_BUDGET_CAPS.maxPerMinute,
      requestsLast30m,
      maxPer30m: UPSTOX_BUDGET_CAPS.maxPer30Min,
      remaining30m,
      utilizationPct,
      pausedUntil: this.pausedUntil > now ? this.pausedUntil : null,
      consecutive429s: this.consecutive429s,
      total429s: this.total429s,
      queuedCount: this.queue.length,
      inFlightCount: this.activeWorkers,
      cacheHits: this.cacheHits,
      cacheMisses: this.cacheMisses,
      totalRequests: this.totalRequests,
    };
  }

  /**
   * Computes wait time (ms) before the next slot is safe, or throws UpstoxBudgetExceededError
   * if the 30-min shared cap has been reached (preventing starvation of the sibling app).
   */
  private computeNextSlotDelayMs(now: number): number {
    this.prune(now);

    // 1. Hard 30-min cap: fail fast so sibling app keeps its >55% share
    if (this.timestamps.length >= UPSTOX_BUDGET_CAPS.maxPer30Min) {
      const oldest = this.timestamps[0];
      const retryAfterMs = Math.max(1000, oldest + 30 * 60 * 1000 - now);
      throw new UpstoxBudgetExceededError("30m", retryAfterMs);
    }

    let waitMs = 0;

    // 2. Respect active 429 exponential backoff pause
    if (this.pausedUntil > now) {
      waitMs = Math.max(waitMs, this.pausedUntil - now);
    }

    // 3. Hard 1-min cap (160 req/min)
    const count1m = this.countSince(now, 60 * 1000);
    if (count1m >= UPSTOX_BUDGET_CAPS.maxPerMinute) {
      const idx = this.timestamps.length - UPSTOX_BUDGET_CAPS.maxPerMinute;
      const oldest1m = this.timestamps[Math.max(0, idx)];
      const retryAfterMs = Math.max(500, oldest1m + 60 * 1000 - now);
      if (retryAfterMs > 12_000) {
        throw new UpstoxBudgetExceededError("1m", retryAfterMs);
      }
      waitMs = Math.max(waitMs, retryAfterMs);
    }

    // 4. Hard 1-sec cap (2 req/sec)
    const count1s = this.countSince(now, 1000);
    if (count1s >= UPSTOX_BUDGET_CAPS.maxPerSecond) {
      const idx = this.timestamps.length - UPSTOX_BUDGET_CAPS.maxPerSecond;
      const oldest1s = this.timestamps[Math.max(0, idx)];
      waitMs = Math.max(waitMs, Math.max(50, oldest1s + 1005 - now));
    }

    // 5. Minimum 450ms inter-request spacing
    const sinceLast = now - this.lastDispatchAt;
    if (sinceLast < UPSTOX_BUDGET_CAPS.minSpacingMs) {
      waitMs = Math.max(waitMs, UPSTOX_BUDGET_CAPS.minSpacingMs - sinceLast);
    }

    return waitMs;
  }

  private schedulePump(delayMs: number): void {
    if (this.pumpScheduled) return;
    this.pumpScheduled = true;
    setTimeout(() => {
      this.pumpScheduled = false;
      this.pump();
    }, Math.max(10, delayMs));
  }

  private pump(): void {
    while (this.queue.length > 0 && this.activeWorkers < UPSTOX_BUDGET_CAPS.maxConcurrency) {
      const now = Date.now();
      let delayMs = 0;
      try {
        delayMs = this.computeNextSlotDelayMs(now);
      } catch (budgetErr) {
        const nextTask = this.queue.shift();
        nextTask?.reject(budgetErr);
        continue;
      }

      if (delayMs > 0) {
        this.schedulePump(delayMs);
        return;
      }

      const task = this.queue.shift();
      if (!task) return;

      this.activeWorkers++;
      this.lastDispatchAt = now;
      this.timestamps.push(now);
      this.totalRequests++;

      task
        .fn()
        .then((res) => {
          this.consecutive429s = 0;
          task.resolve(res);
        })
        .catch((err) => {
          task.reject(err);
        })
        .finally(() => {
          this.activeWorkers--;
          this.pump();
        });
    }
  }

  register429(): number {
    this.total429s++;
    const idx = Math.min(this.consecutive429s, UPSTOX_BUDGET_CAPS.backoffScheduleMs.length - 1);
    const backoffMs = UPSTOX_BUDGET_CAPS.backoffScheduleMs[idx];
    this.consecutive429s++;
    this.pausedUntil = Math.max(this.pausedUntil, Date.now() + backoffMs);
    return backoffMs;
  }

  schedule<T>(fn: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.queue.push({ fn, resolve, reject });
      this.pump();
    });
  }
}

export const upstoxRateLimiter = new UpstoxRateLimiter();

// ==================== TOKEN HELPERS (SERVER-SIDE ONLY) ====================

let runtimeUpstoxToken = "";

export function maskUpstoxToken(token: string | null | undefined): string | null {
  const clean = (token || "").trim();
  if (!clean) return null;
  if (clean.length <= 4) return "****";
  return `****${clean.slice(-4)}`;
}

export function getEnvUpstoxToken(): string {
  const direct = (process.env.UPSTOX_ACCESS_TOKEN || "").trim();
  if (direct) return direct;
  const prov = (process.env.MARKET_DATA_PROVIDER || "").trim().toLowerCase();
  if (prov === "upstox" || prov === "upstox_readonly") {
    return (process.env.MARKET_DATA_ACCESS_TOKEN || "").trim();
  }
  return "";
}

export function getActiveUpstoxToken(): { token: string; source: TokenSource } {
  if (runtimeUpstoxToken) {
    return { token: runtimeUpstoxToken, source: "session" };
  }
  const envTok = getEnvUpstoxToken();
  if (envTok) {
    return { token: envTok, source: "env" };
  }
  return { token: "", source: "none" };
}

export function setRuntimeUpstoxToken(token: string): void {
  const clean = token.trim();
  if (!clean || clean.length > 4096 || /[\r\n\s]/.test(clean)) {
    throw new Error("Invalid Upstox access token format");
  }
  runtimeUpstoxToken = clean;
}

export function clearRuntimeUpstoxToken(): void {
  runtimeUpstoxToken = "";
}

// ==================== INSTRUMENT MASTER RESOLUTION (12h CACHE) ====================

const INSTRUMENT_CACHE_VERSION = 2;

interface InstrumentCacheFile {
  version?: number;
  fetchedAt: number;
  eqMap: Record<string, string>;    // trading_symbol -> instrument_key (NSE_EQ|ISIN)
  indexMap?: Record<string, string>; // normalized index name -> instrument_key (NSE_INDEX|...)
  futMap?: Record<string, string>;   // underlying_symbol -> nearest active NSE_FO|... FUT key
}

let instrumentMap: Map<string, string> | null = null;
let indexInstrumentMap: Map<string, string> | null = null;
let futuresInstrumentMap: Map<string, string> | null = null;
let instrumentFetchedAt = 0;
let instrumentLoadPromise: Promise<Map<string, string>> | null = null;

function instrumentCacheFilePath(): string {
  return path.join(getUpstoxCacheRoot(), "nse_instruments.json");
}

function normalizeIdxKey(s: string): string {
  return s.toUpperCase().replace(/\s+/g, " ").trim();
}

function loadInstrumentsFromDisk(): Map<string, string> | null {
  try {
    const fp = instrumentCacheFilePath();
    if (!fs.existsSync(fp)) return null;
    const raw = JSON.parse(fs.readFileSync(fp, "utf8")) as InstrumentCacheFile;
    if (
      !raw ||
      raw.version !== INSTRUMENT_CACHE_VERSION ||
      !raw.eqMap ||
      !raw.indexMap ||
      !raw.futMap ||
      Date.now() - raw.fetchedAt > INSTRUMENT_CACHE_TTL_MS
    ) {
      return null;
    }
    const m = new Map<string, string>(Object.entries(raw.eqMap));
    instrumentMap = m;
    indexInstrumentMap = new Map<string, string>(Object.entries(raw.indexMap));
    futuresInstrumentMap = new Map<string, string>(Object.entries(raw.futMap));
    instrumentFetchedAt = raw.fetchedAt;
    return m;
  } catch {
    return null;
  }
}

function parseExpiryMs(exp: unknown): number {
  if (typeof exp === "number" && Number.isFinite(exp)) {
    return exp > 1e12 ? exp : exp * 1000;
  }
  if (typeof exp === "string" && exp.trim()) {
    const num = Number(exp);
    if (Number.isFinite(num) && num > 1e8) return num > 1e12 ? num : num * 1000;
    const ms = Date.parse(exp.trim());
    if (Number.isFinite(ms)) return ms;
  }
  return 0;
}

function registerSectorAliases(idxMap: Map<string, string>, idxObj: Record<string, string>): void {
  // Dynamically map all 20 SECTORS index names (including Defence, Tourism, Chemicals, Cap Markets, Cement, Telecom)
  const sectorMatchers: Array<[string, RegExp[]]> = [
    ["NIFTY INDIA DEFENCE", [/^NIFTY IND(IA)? DEFENCE$/i, /DEFENCE/i]],
    ["NIFTY INDIA TOURISM", [/^NIFTY IND(IA)? TOURISM$/i, /TOURISM/i]],
    ["NIFTY CHEMICALS", [/^NIFTY CHEMICALS?$/i, /CHEMICAL/i]],
    ["NIFTY CAPITAL MARKETS", [/^NIFTY CAP(ITAL)? ?M(AR)?K(E)?TS?$/i, /CAPITAL MARKET/i]],
    ["NIFTY CEMENT", [/^NIFTY (INDIA )?CEMENT$/i, /CEMENT/i]],
    ["NIFTY TELECOM", [/^NIFTY (INDIA )?TELECOM/i, /TELECOM/i]],
    ["NIFTY ENERGY", [/^NIFTY ENERGY$/i]],
    ["NIFTY INFRASTRUCTURE", [/^NIFTY INFRA/i]],
    ["NIFTY CONSUMER DURABLES", [/^NIFTY CONS(UME)?R DUR(A)?BL/i]],
    ["NIFTY METAL", [/^NIFTY METAL$/i]],
    ["NIFTY AUTO", [/^NIFTY AUTO$/i]],
    ["NIFTY PSU BANK", [/^NIFTY PSU BANK$/i]],
    ["NIFTY REALTY", [/^NIFTY REALTY$/i]],
    ["NIFTY FMCG", [/^NIFTY FMCG$/i]],
    ["NIFTY FINANCIAL SERVICES", [/^NIFTY FIN(ANCIAL)? SERV/i]],
    ["NIFTY HEALTHCARE INDEX", [/^NIFTY HEALTHCARE/i]],
    ["NIFTY IT", [/^NIFTY IT$/i]],
    ["NIFTY BANK", [/^NIFTY BANK$/i]],
    ["NIFTY PHARMA", [/^NIFTY PHARMA$/i]],
    ["NIFTY MEDIA", [/^NIFTY MEDIA$/i]],
  ];

  const entries = Array.from(idxMap.entries());
  for (const [canonical, patterns] of sectorMatchers) {
    if (idxMap.has(canonical)) continue;
    let found: string | null = null;
    for (const pat of patterns) {
      const hit = entries.find(([k]) => pat.test(k));
      if (hit) {
        found = hit[1];
        break;
      }
    }
    if (found) {
      idxMap.set(canonical, found);
      idxObj[canonical] = found;
      idxMap.set(`IDX:${canonical}`, found);
      idxObj[`IDX:${canonical}`] = found;
    }
  }
}

export async function ensureNseInstrumentMap(force = false): Promise<Map<string, string>> {
  if (
    !force &&
    instrumentMap &&
    indexInstrumentMap &&
    futuresInstrumentMap &&
    Date.now() - instrumentFetchedAt < INSTRUMENT_CACHE_TTL_MS
  ) {
    return instrumentMap;
  }
  if (!force) {
    const disk = loadInstrumentsFromDisk();
    if (disk && disk.size > 500) return disk;
  }
  if (instrumentLoadPromise) return instrumentLoadPromise;

  instrumentLoadPromise = (async () => {
    try {
      const res = await fetch(UPSTOX_NSE_INSTRUMENTS_URL, {
        headers: { Accept: "application/gzip, application/json" },
        signal: AbortSignal.timeout(25_000),
      });
      if (!res.ok) {
        throw new Error(`Upstox instruments HTTP ${res.status}`);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      const jsonText =
        buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b
          ? zlib.gunzipSync(buf).toString("utf8")
          : buf.toString("utf8");

      const items = JSON.parse(jsonText) as Array<{
        segment?: string;
        instrument_type?: string;
        trading_symbol?: string;
        name?: string;
        underlying_symbol?: string;
        asset_symbol?: string;
        expiry?: number | string;
        instrument_key?: string;
      }>;

      const eqObj: Record<string, string> = {};
      const m = new Map<string, string>();
      const idxObj: Record<string, string> = {};
      const idxMap = new Map<string, string>();
      const futBest = new Map<string, { expiryMs: number; key: string }>();

      // Start of today in IST (allow contracts expiring today)
      const nowIstDayStart = Date.now() - 12 * 60 * 60 * 1000;

      for (const item of items) {
        const key = item.instrument_key;
        if (!key) continue;

        if (
          item.segment === "NSE_EQ" &&
          (item.instrument_type === "EQ" || item.instrument_type === "BE") &&
          item.trading_symbol
        ) {
          const sym = item.trading_symbol.toUpperCase().trim();
          if (!m.has(sym) || item.instrument_type === "EQ") {
            m.set(sym, key);
            eqObj[sym] = key;
          }
          continue;
        }

        if (item.segment === "NSE_INDEX") {
          const candidates = [
            item.name,
            item.trading_symbol,
            key.includes("|") ? key.split("|")[1] : "",
          ];
          for (const rawName of candidates) {
            if (!rawName) continue;
            const norm = normalizeIdxKey(rawName);
            if (!norm) continue;
            if (!idxMap.has(norm)) {
              idxMap.set(norm, key);
              idxObj[norm] = key;
            }
          }
          continue;
        }

        if (item.segment === "NSE_FO" && item.instrument_type === "FUT") {
          const under = (item.underlying_symbol || item.asset_symbol || "").toUpperCase().trim();
          if (!under) continue;
          const expMs = parseExpiryMs(item.expiry);
          if (expMs < nowIstDayStart) continue;
          const prev = futBest.get(under);
          if (!prev || expMs < prev.expiryMs) {
            futBest.set(under, { expiryMs: expMs, key });
          }
        }
      }

      registerSectorAliases(idxMap, idxObj);

      const futObj: Record<string, string> = {};
      const futMap = new Map<string, string>();
      for (const [under, rec] of futBest.entries()) {
        futMap.set(under, rec.key);
        futObj[under] = rec.key;
      }

      instrumentMap = m;
      indexInstrumentMap = idxMap;
      futuresInstrumentMap = futMap;
      instrumentFetchedAt = Date.now();

      try {
        const fp = instrumentCacheFilePath();
        const tmp = `${fp}.tmp`;
        fs.writeFileSync(
          tmp,
          JSON.stringify({
            version: INSTRUMENT_CACHE_VERSION,
            fetchedAt: instrumentFetchedAt,
            eqMap: eqObj,
            indexMap: idxObj,
            futMap: futObj,
          }),
          "utf8"
        );
        fs.renameSync(tmp, fp);
      } catch {
        // Non-fatal disk cache failure
      }

      return m;
    } catch {
      return instrumentMap || new Map<string, string>();
    } finally {
      instrumentLoadPromise = null;
    }
  })();

  return instrumentLoadPromise;
}

export async function resolveUpstoxFuturesKey(symRaw: string): Promise<string | null> {
  const clean = symRaw.trim().toUpperCase();
  if (!clean) return null;
  const bare = clean.endsWith(".NS") ? clean.slice(0, -3) : clean;
  await ensureNseInstrumentMap();
  return futuresInstrumentMap?.get(bare) || null;
}

export function getLoadedSectorIndexCount(): number {
  return indexInstrumentMap ? indexInstrumentMap.size : 0;
}

export function getLoadedFuturesCount(): number {
  return futuresInstrumentMap ? futuresInstrumentMap.size : 0;
}

export async function resolveUpstoxInstrumentKey(symRaw: string): Promise<string | null> {
  const clean = symRaw.trim().toUpperCase();
  if (!clean) return null;

  // Already a raw Upstox instrument key (strictly validated format)
  if (/^(NSE_EQ|NSE_FO|NSE_INDEX|BSE_INDEX|BSE_EQ)\|[A-Za-z0-9 _-]+$/.test(clean)) {
    return symRaw.trim();
  }

  // Known index aliases
  if (UPSTOX_INDEX_KEYS[clean]) {
    return UPSTOX_INDEX_KEYS[clean];
  }

  // Strip Yahoo ".NS" suffix if present
  const bare = clean.endsWith(".NS") ? clean.slice(0, -3) : clean;
  if (UPSTOX_INDEX_KEYS[bare]) {
    return UPSTOX_INDEX_KEYS[bare];
  }

  const eqMap = await ensureNseInstrumentMap();

  // Check dynamically parsed NSE_INDEX map (handles Defence, Tourism, Chemicals, Cap Markets, Cement, Telecom, etc.)
  if (indexInstrumentMap) {
    const idxNorm = normalizeIdxKey(bare.startsWith("IDX:") ? bare.slice(4) : bare);
    const hit = indexInstrumentMap.get(idxNorm) || indexInstrumentMap.get(normalizeIdxKey(clean));
    if (hit) return hit;
  }

  return eqMap.get(bare) || null;
}

// ==================== GATED READ-ONLY HTTP CLIENT ====================

async function upstoxGetJson(
  apiPath: string,
  overrideToken?: string,
  maxRetries = 3
): Promise<any> {
  // Strictly enforce allowlisted Upstox read-only market-quote/historical paths
  if (
    !apiPath.startsWith("/v2/market-quote/quotes") &&
    !apiPath.startsWith("/v3/historical-candle/")
  ) {
    throw new Error("Blocked non-read-only Upstox endpoint");
  }

  const token = (overrideToken || getActiveUpstoxToken().token).trim();
  if (!token) {
    throw new UpstoxAuthError("No Upstox read-only token configured", 401);
  }

  const url = `${UPSTOX_API_BASE}${apiPath}`;
  let attempt = 0;

  while (attempt <= maxRetries) {
    try {
      const result = await upstoxRateLimiter.schedule(async () => {
        const res = await fetch(url, {
          method: "GET",
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${token}`,
          },
          signal: AbortSignal.timeout(12_000),
        });

        if (res.status === 401 || res.status === 403) {
          throw new UpstoxAuthError(`Upstox token expired or unauthorized (HTTP ${res.status})`, res.status);
        }

        if (res.status === 429) {
          throw new UpstoxRateLimitError();
        }

        const text = await res.text();
        let body: any = null;
        try {
          body = text ? JSON.parse(text) : null;
        } catch {
          body = null;
        }

        if (!res.ok) {
          const msg =
            body?.errors?.[0]?.message ||
            body?.message ||
            `Upstox HTTP ${res.status}`;
          throw new Error(msg);
        }

        return body;
      });

      return result;
    } catch (err) {
      if (err instanceof UpstoxRateLimitError && attempt < maxRetries) {
        const backoffMs = upstoxRateLimiter.register429();
        attempt++;
        await new Promise((r) => setTimeout(r, backoffMs));
        continue;
      }
      throw err;
    }
  }

  throw new UpstoxRateLimitError("Upstox HTTP 429 after retries");
}

// ==================== ENDPOINT 1: FULL MARKET QUOTE v2 ====================

function parseUpstoxQuoteEntry(
  sym: string,
  requestedKey: string,
  raw: any
): UpstoxFullQuote | null {
  if (!raw || typeof raw !== "object") return null;
  const ltp = Number(raw.last_price);
  if (!Number.isFinite(ltp) || ltp <= 0) return null;

  const ohlc = raw.ohlc || {};
  const rawOhlcClose = Number(ohlc.close);
  const rawNetChange = Number(raw.net_change);
  const hasNetChange = Number.isFinite(rawNetChange) && Math.abs(rawNetChange) > 1e-6;
  const hasDistinctOhlcClose =
    Number.isFinite(rawOhlcClose) && rawOhlcClose > 0 && Math.abs(rawOhlcClose - ltp) > 1e-6;

  // Never trust EOD-settled ohlc.close === last_price as previous close
  let prevClose = ltp;
  let prevCloseValid = false;
  if (hasDistinctOhlcClose) {
    prevClose = rawOhlcClose;
    prevCloseValid = true;
  } else if (hasNetChange && ltp - rawNetChange > 0) {
    prevClose = ltp - rawNetChange;
    prevCloseValid = true;
  }

  const open = Number(ohlc.open) > 0 ? Number(ohlc.open) : ltp;
  const high = Number(ohlc.high) > 0 ? Math.max(Number(ohlc.high), ltp) : ltp;
  const low = Number(ohlc.low) > 0 ? Math.min(Number(ohlc.low), ltp) : ltp;
  const volume = Number.isFinite(Number(raw.volume)) ? Number(raw.volume) : 0;
  const vwap = Number.isFinite(Number(raw.average_price)) && Number(raw.average_price) > 0
    ? Number(raw.average_price)
    : ltp;
  const netChange = hasNetChange ? rawNetChange : prevCloseValid ? ltp - prevClose : 0;

  let ts = Math.floor(Date.now() / 1000);
  if (raw.timestamp) {
    const parsed = Date.parse(String(raw.timestamp));
    if (Number.isFinite(parsed)) ts = Math.floor(parsed / 1000);
  } else if (raw.last_trade_time) {
    const n = Number(raw.last_trade_time);
    if (Number.isFinite(n) && n > 1e9) {
      ts = n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
    }
  }

  const totalBuyQty = Number.isFinite(Number(raw.total_buy_quantity)) ? Number(raw.total_buy_quantity) : undefined;
  const totalSellQty = Number.isFinite(Number(raw.total_sell_quantity)) ? Number(raw.total_sell_quantity) : undefined;
  const oi = Number.isFinite(Number(raw.oi)) && Number(raw.oi) > 0 ? Number(raw.oi) : undefined;
  const oiDayHigh = Number.isFinite(Number(raw.oi_day_high)) && Number(raw.oi_day_high) > 0 ? Number(raw.oi_day_high) : undefined;
  const oiDayLow = Number.isFinite(Number(raw.oi_day_low)) && Number(raw.oi_day_low) > 0 ? Number(raw.oi_day_low) : undefined;
  const upperCircuit = Number.isFinite(Number(raw.upper_circuit_limit)) && Number(raw.upper_circuit_limit) > 0 ? Number(raw.upper_circuit_limit) : undefined;
  const lowerCircuit = Number.isFinite(Number(raw.lower_circuit_limit)) && Number(raw.lower_circuit_limit) > 0 ? Number(raw.lower_circuit_limit) : undefined;

  // Extract Level-1 Top-of-Book bid/ask spread % from Upstox depth
  const rawBid1 = Number(raw.depth?.buy?.[0]?.price);
  const rawAsk1 = Number(raw.depth?.sell?.[0]?.price);
  const bid1 = Number.isFinite(rawBid1) && rawBid1 > 0 ? rawBid1 : undefined;
  const ask1 = Number.isFinite(rawAsk1) && rawAsk1 > 0 ? rawAsk1 : undefined;
  let spreadPct: number | undefined;
  if (bid1 != null && ask1 != null && ask1 >= bid1) {
    const mid = (ask1 + bid1) / 2;
    if (mid > 0) spreadPct = Math.round(((ask1 - bid1) / mid) * 10000) / 100;
  }

  return {
    symbol: sym,
    instrumentKey: raw.instrument_token || requestedKey,
    ltp,
    open,
    high,
    low,
    prevClose,
    prevCloseValid,
    volume,
    vwap,
    netChange,
    timestamp: ts,
    totalBuyQty,
    totalSellQty,
    oi,
    oiDayHigh,
    oiDayLow,
    upperCircuit,
    lowerCircuit,
    bid1,
    ask1,
    spreadPct,
  };
}

/**
 * Fetches Full Market Quotes v2 for up to 500 symbols per single API call.
 * Returns a Map keyed by the caller's original symbol identifier.
 */
export async function fetchFullMarketQuotes(
  symbols: string[],
  overrideToken?: string
): Promise<Map<string, UpstoxFullQuote>> {
  const out = new Map<string, UpstoxFullQuote>();
  if (!symbols.length) return out;

  // Resolve all symbols to Upstox instrument keys
  const keyToSyms = new Map<string, string[]>();
  const uniqueKeys: string[] = [];

  for (const sym of symbols) {
    const key = await resolveUpstoxInstrumentKey(sym);
    if (!key) continue;
    const list = keyToSyms.get(key) || [];
    list.push(sym);
    keyToSyms.set(key, list);
    if (list.length === 1) uniqueKeys.push(key);
  }

  if (!uniqueKeys.length) return out;

  // Upstox Full Market Quote v2 accepts up to 500 instrument keys per single request
  for (let i = 0; i < uniqueKeys.length; i += 480) {
    const chunk = uniqueKeys.slice(i, i + 480);
    const qs = encodeURIComponent(chunk.join(","));
    const json = await upstoxGetJson(`/v2/market-quote/quotes?instrument_key=${qs}`, overrideToken);
    const data = json?.data;
    if (!data || typeof data !== "object") continue;

    // Upstox response keys use ":" (e.g., "NSE_INDEX:Nifty 50" or "NSE_EQ:RELIANCE") while instrument_token uses "|"
    const byToken = new Map<string, any>();
    const byColonKey = new Map<string, any>();
    for (const [respKey, val] of Object.entries<any>(data)) {
      byColonKey.set(respKey.toUpperCase(), val);
      if (val?.instrument_token) {
        byToken.set(String(val.instrument_token).toUpperCase(), val);
      }
      if (val?.symbol) {
        byColonKey.set(`NSE_EQ:${String(val.symbol).toUpperCase()}`, val);
      }
    }

    for (const reqKey of chunk) {
      const upperReq = reqKey.toUpperCase();
      const colonReq = upperReq.replace("|", ":");
      const raw = byToken.get(upperReq) || byColonKey.get(colonReq);
      if (!raw) continue;

      const mappedSyms = keyToSyms.get(reqKey) || [];
      for (const s of mappedSyms) {
        const parsed = parseUpstoxQuoteEntry(s, reqKey, raw);
        if (parsed) out.set(s, parsed);
      }
    }
  }

  return out;
}

/**
 * Batch-polls near-month NSE_FO Futures quotes for the given underlying equity symbols
 * in 1 single Upstox Full Market Quote v2 call (returns Map keyed by uppercase equity symbol).
 */
export async function fetchNearMonthFuturesQuotes(
  underlyingSyms: string[],
  overrideToken?: string
): Promise<Map<string, UpstoxFullQuote>> {
  const out = new Map<string, UpstoxFullQuote>();
  if (!underlyingSyms.length) return out;

  await ensureNseInstrumentMap();
  if (!futuresInstrumentMap || futuresInstrumentMap.size === 0) return out;

  const keyToSym = new Map<string, string>();
  const keys: string[] = [];
  for (const rawSym of underlyingSyms) {
    const bare = rawSym.toUpperCase().replace(/\.NS$/, "");
    const fk = futuresInstrumentMap.get(bare);
    if (fk && !keyToSym.has(fk)) {
      keyToSym.set(fk, bare);
      keys.push(fk);
    }
  }
  if (!keys.length) return out;

  const rawQuotes = await fetchFullMarketQuotes(keys, overrideToken);
  for (const [fk, q] of rawQuotes.entries()) {
    const bare = keyToSym.get(fk);
    if (bare) {
      out.set(bare, { ...q, symbol: bare });
    }
  }
  return out;
}

/**
 * Live token verification via Nifty 50 Full Market Quote v2 (read-only, 1 API call).
 */
export async function verifyTokenWithFullMarketQuote(
  candidateToken?: string
): Promise<UpstoxVerificationResult> {
  const started = Date.now();
  const key = "NSE_INDEX|Nifty 50";
  try {
    const quotes = await fetchFullMarketQuotes(["NIFTY"], candidateToken);
    const q = quotes.get("NIFTY");
    const latencyMs = Date.now() - started;
    if (!q) {
      return {
        ok: false,
        symbol: "NIFTY",
        instrumentKey: key,
        ltp: 0,
        open: 0,
        high: 0,
        low: 0,
        prevClose: 0,
        timestamp: Math.floor(Date.now() / 1000),
        latencyMs,
        error: "Upstox returned an empty quote payload for Nifty 50",
      };
    }
    return {
      ok: true,
      symbol: "NIFTY",
      instrumentKey: q.instrumentKey,
      ltp: q.ltp,
      open: q.open,
      high: q.high,
      low: q.low,
      prevClose: q.prevClose,
      timestamp: q.timestamp,
      latencyMs,
    };
  } catch (err: any) {
    return {
      ok: false,
      symbol: "NIFTY",
      instrumentKey: key,
      ltp: 0,
      open: 0,
      high: 0,
      low: 0,
      prevClose: 0,
      timestamp: Math.floor(Date.now() / 1000),
      latencyMs: Date.now() - started,
      error: err?.message || "Failed to verify Upstox token",
    };
  }
}

// ==================== ENDPOINT 2: HISTORICAL & INTRADAY CANDLES v3 ====================

function formatDateYYYYMMDD(d: Date): string {
  const ist = new Date(d.getTime() + 19800 * 1000);
  return ist.toISOString().slice(0, 10);
}

function addDays(dateStr: string, deltaDays: number): string {
  const ms = Date.parse(`${dateStr}T00:00:00Z`) + deltaDays * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Normalizes raw Upstox v3 candle arrays [timestampIso, open, high, low, close, volume, oi]
 * to NSE IST session buckets (09:15-15:30 IST for intraday) sorted ascending.
 */
function normalizeUpstoxCandles(rawCandles: any[], isIntraday: boolean): Candle[] {
  if (!Array.isArray(rawCandles) || !rawCandles.length) return [];
  const byTime = new Map<number, Candle>();

  for (const row of rawCandles) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const ms = Date.parse(String(row[0]));
    if (!Number.isFinite(ms)) continue;
    const time = Math.floor(ms / 1000);

    // Filter intraday bars strictly to NSE IST regular session (09:15 - 15:30 IST -> 0..375 min)
    if (isIntraday) {
      const m = sessionMinute(time);
      if (m < 0 || m > 375) continue;
    }

    const open = Number(row[1]);
    const high = Number(row[2]);
    const low = Number(row[3]);
    const close = Number(row[4]);
    const volume = Number.isFinite(Number(row[5])) ? Number(row[5]) : 0;

    if (
      !Number.isFinite(open) ||
      !Number.isFinite(high) ||
      !Number.isFinite(low) ||
      !Number.isFinite(close) ||
      close <= 0
    ) {
      continue;
    }

    byTime.set(time, {
      time,
      open: Math.round(open * 100) / 100,
      high: Math.round(high * 100) / 100,
      low: Math.round(low * 100) / 100,
      close: Math.round(close * 100) / 100,
      volume: Math.max(0, Math.round(volume)),
    });
  }

  return Array.from(byTime.values()).sort((a, b) => a.time - b.time);
}

/**
 * Locally aggregates 1D Upstox candles into 1W (Monday-anchored IST weeks) or 1M candles
 * to eliminate unnecessary Upstox API calls.
 */
export function aggregateDailyCandles(daily: Candle[], period: "1w" | "1M"): Candle[] {
  if (!daily.length) return [];
  const buckets = new Map<string, Candle>();

  for (const c of daily) {
    const ist = new Date((c.time + 19800) * 1000);
    let key: string;
    if (period === "1M") {
      key = `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, "0")}`;
    } else {
      const day = ist.getUTCDay(); // 0=Sun..6=Sat
      const diffToMon = (day + 6) % 7;
      const mon = new Date(ist.getTime() - diffToMon * 86_400_000);
      key = mon.toISOString().slice(0, 10);
    }

    const existing = buckets.get(key);
    if (!existing) {
      buckets.set(key, { ...c });
    } else {
      existing.high = Math.max(existing.high, c.high);
      existing.low = Math.min(existing.low, c.low);
      existing.close = c.close;
      existing.volume += c.volume;
    }
  }

  return Array.from(buckets.values()).sort((a, b) => a.time - b.time);
}

interface TfConfig {
  unit: "minutes" | "hours" | "days";
  interval: number;
  chunkDays: number;
  lookbackDays: number;
  isIntraday: boolean;
}

function getUpstoxTfConfig(tf: string, rangeOverrideDays?: number): TfConfig {
  switch (tf) {
    case "1m":
      return { unit: "minutes", interval: 1, chunkDays: 7, lookbackDays: rangeOverrideDays || 5, isIntraday: true };
    case "5m":
      return { unit: "minutes", interval: 5, chunkDays: 28, lookbackDays: rangeOverrideDays || 25, isIntraday: true };
    case "15m":
      return { unit: "minutes", interval: 15, chunkDays: 28, lookbackDays: rangeOverrideDays || 50, isIntraday: true };
    case "60m":
    case "1H":
      return { unit: "hours", interval: 1, chunkDays: 85, lookbackDays: rangeOverrideDays || 160, isIntraday: true };
    case "1d":
    case "1D":
    default:
      return { unit: "days", interval: 1, chunkDays: 1825, lookbackDays: rangeOverrideDays || 420, isIntraday: false };
  }
}

async function fetchHistoricalChunkV3(
  instrumentKey: string,
  unit: string,
  interval: number,
  fromDate: string,
  toDate: string
): Promise<Candle[]> {
  const encKey = encodeURIComponent(instrumentKey);
  const apiPath = `/v3/historical-candle/${encKey}/${unit}/${interval}/${toDate}/${fromDate}`;
  const json = await upstoxGetJson(apiPath);
  const raw = json?.data?.candles || [];
  return normalizeUpstoxCandles(raw, unit !== "days");
}

async function fetchIntradayV3(
  instrumentKey: string,
  unit: string,
  interval: number
): Promise<Candle[]> {
  const encKey = encodeURIComponent(instrumentKey);
  const apiPath = `/v3/historical-candle/intraday/${encKey}/${unit}/${interval}`;
  const json = await upstoxGetJson(apiPath);
  const raw = json?.data?.candles || [];
  return normalizeUpstoxCandles(raw, unit !== "days");
}

/**
 * Fetches Upstox v3 candles with aggressive local caching, incremental delta fetching,
 * strict source tagging ('upstox_readonly'), and local 1W/1M aggregation from 1D.
 */
export async function fetchUpstoxCandles(
  symRaw: string,
  tfRaw: string,
  lookbackOverrideDays?: number
): Promise<{
  source: "upstox_readonly";
  instrumentKey: string;
  candles: Candle[];
  fromCache: boolean;
} | null> {
  const sym = symRaw.toUpperCase();
  const tf = tfRaw === "1H" ? "60m" : tfRaw === "1D" ? "1d" : tfRaw;

  // Derive 1W / 1M locally from cached 1D bars to save Upstox API quota
  if (tf === "1w" || tf === "1W" || tf === "1M") {
    const dailyRes = await fetchUpstoxCandles(sym, "1d", Math.max(lookbackOverrideDays || 730, 730));
    if (!dailyRes) return null;
    const period = tf === "1M" ? "1M" : "1w";
    return {
      source: "upstox_readonly",
      instrumentKey: dailyRes.instrumentKey,
      candles: aggregateDailyCandles(dailyRes.candles, period),
      fromCache: dailyRes.fromCache,
    };
  }

  const instrumentKey = await resolveUpstoxInstrumentKey(sym);
  if (!instrumentKey) return null;

  // 1. Check fresh local Upstox-only cache first (0 API calls!)
  const cached = readUpstoxCachedSeries(sym, tf);
  if (isUpstoxCacheFresh(cached, tf)) {
    const neededDays = lookbackOverrideDays || 0;
    const enoughHistory =
      !neededDays ||
      tf !== "1d" ||
      (cached!.candles.length >= Math.min(240, Math.floor(neededDays * 0.55)));
    if (enoughHistory) {
      upstoxRateLimiter.recordCacheHit();
      return {
        source: "upstox_readonly",
        instrumentKey,
        candles: cached!.candles,
        fromCache: true,
      };
    }
  }

  upstoxRateLimiter.recordCacheMiss();

  const cfg = getUpstoxTfConfig(tf, lookbackOverrideDays);
  const todayStr = formatDateYYYYMMDD(new Date());
  const fullFromStr = addDays(todayStr, -cfg.lookbackDays);

  // 2. Incremental delta window: if we already have local Upstox bars, fetch ONLY recent missing days
  let startStr = fullFromStr;
  if (cached && cached.candles.length > 15 && cached.lastDateKey) {
    const hasEnoughDepth =
      tf !== "1d" ||
      !lookbackOverrideDays ||
      cached.candles.length >= Math.min(240, Math.floor(lookbackOverrideDays * 0.55));
    if (hasEnoughDepth) {
      const deltaStart = addDays(cached.lastDateKey, -2); // 2-day safety overlap for corporate/session boundary
      if (deltaStart > fullFromStr) {
        startStr = deltaStart;
      }
    }
  }

  const collected: Candle[] = [];

  // 3. Fetch historical chunks respecting Upstox v3 max window limits (5m: 28d, 60m: 85d, 1D: multi-year)
  let cursorTo = todayStr;
  let safetyChunks = 0;
  while (cursorTo >= startStr && safetyChunks < 4) {
    const chunkFrom = addDays(cursorTo, -cfg.chunkDays);
    const fromArg = chunkFrom < startStr ? startStr : chunkFrom;
    const chunkBars = await fetchHistoricalChunkV3(
      instrumentKey,
      cfg.unit,
      cfg.interval,
      fromArg,
      cursorTo
    );
    collected.push(...chunkBars);
    if (fromArg <= startStr) break;
    cursorTo = addDays(fromArg, -1);
    safetyChunks++;
  }

  // 4. Overlay current-session intraday bars for live intraday timeframes
  if (cfg.isIntraday) {
    try {
      const intraBars = await fetchIntradayV3(instrumentKey, cfg.unit, cfg.interval);
      collected.push(...intraBars);
    } catch (err) {
      // If auth or budget failed, rethrow; otherwise keep historical bars
      if (err instanceof UpstoxAuthError || err instanceof UpstoxBudgetExceededError) {
        throw err;
      }
    }
  }

  const merged = mergeAndWriteUpstoxSeries(sym, tf, instrumentKey, collected, cached);
  if (!merged.candles.length) return null;

  return {
    source: "upstox_readonly",
    instrumentKey,
    candles: merged.candles,
    fromCache: false,
  };
}

/**
 * Fetches full 09:15-15:30 IST 1m (or 5m fallback) intraday candles for a specific sessionDate:
 *  - Live market hours: tries /v3/historical-candle/intraday/{key}/minutes/1 first
 *  - Closed EOD / overnight / weekends / holidays (or when /intraday returns < 5 candles):
 *    automatically falls back to /v3/historical-candle/{key}/minutes/1/{sessionDate}/{sessionDate}
 *    (or minutes/5 if > 5 days old or 1m empty).
 * Persists strictly tagged source='upstox_readonly' in local cache so closed EOD sessions cost 0 calls after first load.
 */
export async function fetchUpstoxSessionIntradayCandles(
  symRaw: string,
  sessionDate: string,
  isLiveMarket: boolean
): Promise<{
  source: "upstox_readonly";
  instrumentKey: string;
  sessionDate: string;
  candles: Candle[];
  fromCache: boolean;
} | null> {
  const sym = symRaw.toUpperCase();
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(sessionDate)) return null;

  const instrumentKey = await resolveUpstoxInstrumentKey(sym);
  if (!instrumentKey) return null;

  const cacheTf = `session_${sessionDate}`;
  const cached = readUpstoxCachedSeries(sym, cacheTf);
  if (cached && cached.candles.length >= 12) {
    // Closed EOD session curves are final for that sessionDate -> serve directly from disk cache (0 API calls)
    const liveFresh = isLiveMarket && Date.now() - cached.updatedAt < 4 * 60 * 1000;
    if (!isLiveMarket || liveFresh) {
      upstoxRateLimiter.recordCacheHit();
      return {
        source: "upstox_readonly",
        instrumentKey,
        sessionDate,
        candles: cached.candles,
        fromCache: true,
      };
    }
  }

  upstoxRateLimiter.recordCacheMiss();
  let bars: Candle[] = [];

  // 1. During live market hours, query Upstox v3 intraday 1-minute endpoint first
  if (isLiveMarket) {
    try {
      const liveBars = await fetchIntradayV3(instrumentKey, "minutes", 1);
      bars = liveBars.filter((c) => istDateStr(c.time) === sessionDate);
    } catch (err) {
      if (err instanceof UpstoxAuthError || err instanceof UpstoxBudgetExceededError) {
        throw err;
      }
    }
  }

  // 2. If /intraday returned empty or < 5 candles (EOD / closed / holiday / preopen), fall back to Historical Candle v3
  if (bars.length < 5) {
    const todayMs = Date.parse(`${formatDateYYYYMMDD(new Date())}T00:00:00Z`);
    const sessMs = Date.parse(`${sessionDate}T00:00:00Z`);
    const ageDays = Math.max(0, Math.round((todayMs - sessMs) / 86_400_000));
    const primaryInterval = ageDays > 5 ? 5 : 1;

    try {
      const histBars = await fetchHistoricalChunkV3(
        instrumentKey,
        "minutes",
        primaryInterval,
        sessionDate,
        sessionDate
      );
      bars = histBars.filter((c) => istDateStr(c.time) === sessionDate);
    } catch (err) {
      if (err instanceof UpstoxAuthError || err instanceof UpstoxBudgetExceededError) {
        throw err;
      }
    }

    // Secondary fallback to 5-minute historical candles if 1-minute was unavailable
    if (bars.length < 5 && primaryInterval === 1) {
      try {
        const hist5m = await fetchHistoricalChunkV3(
          instrumentKey,
          "minutes",
          5,
          sessionDate,
          sessionDate
        );
        bars = hist5m.filter((c) => istDateStr(c.time) === sessionDate);
      } catch (err) {
        if (err instanceof UpstoxAuthError || err instanceof UpstoxBudgetExceededError) {
          throw err;
        }
      }
    }
    // Tertiary fallback: right after 15:30 IST close before historical-candle settles, /intraday still holds today's full session
    if (bars.length < 5 && !isLiveMarket && ageDays <= 1) {
      try {
        const intraBars = await fetchIntradayV3(instrumentKey, "minutes", 1);
        bars = intraBars.filter((c) => istDateStr(c.time) === sessionDate);
      } catch (err) {
        if (err instanceof UpstoxAuthError || err instanceof UpstoxBudgetExceededError) {
          throw err;
        }
      }
    }
  }

  if (bars.length < 2) {
    if (cached && cached.candles.length >= 2) {
      return {
        source: "upstox_readonly",
        instrumentKey,
        sessionDate,
        candles: cached.candles,
        fromCache: true,
      };
    }
    return null;
  }

  const saved = mergeAndWriteUpstoxSeries(sym, cacheTf, instrumentKey, bars, cached);
  return {
    source: "upstox_readonly",
    instrumentKey,
    sessionDate,
    candles: saved.candles,
    fromCache: false,
  };
}

/**
 * Probes Nifty 50 live intraday candles to detect NSE weekday market holidays
 * (returns true if at least 1 live intraday candle exists for todayIst).
 */
export async function probeUpstoxLiveTradingDay(todayIst: string): Promise<boolean> {
  const key = "NSE_INDEX|Nifty 50";
  try {
    const bars = await fetchIntradayV3(key, "minutes", 1);
    return bars.some((c) => istDateStr(c.time) === todayIst);
  } catch (err) {
    if (err instanceof UpstoxAuthError || err instanceof UpstoxBudgetExceededError) {
      throw err;
    }
    return false;
  }
}

let latestTradingDateCache: { date: string; fetchedAt: number } | null = null;

/**
 * Resolves the latest completed NSE trading date from Nifty 50 using BOTH 5m/intraday
 * and 1d candles (because Upstox 1d historical candles lag by 1 day until overnight EOD settlement,
 * whereas 5m/intraday already contains today's completed 09:15-15:30 session).
 */
export async function fetchUpstoxLatestTradingDate(): Promise<string | null> {
  if (latestTradingDateCache && Date.now() - latestTradingDateCache.fetchedAt < 10 * 60 * 1000) {
    return latestTradingDateCache.date;
  }

  let latest: string | null = null;
  try {
    const res5m = await fetchUpstoxCandles("NIFTY", "5m", 5);
    if (res5m && res5m.candles.length) {
      const d = istDateStr(res5m.candles[res5m.candles.length - 1].time);
      if (!latest || d > latest) latest = d;
    }
  } catch (err) {
    if (err instanceof UpstoxAuthError || err instanceof UpstoxBudgetExceededError) throw err;
  }

  try {
    const intra = await fetchIntradayV3("NSE_INDEX|Nifty 50", "minutes", 5);
    if (intra.length) {
      const d = istDateStr(intra[intra.length - 1].time);
      if (!latest || d > latest) latest = d;
    }
  } catch (err) {
    if (err instanceof UpstoxAuthError || err instanceof UpstoxBudgetExceededError) throw err;
  }

  try {
    const res1d = await fetchUpstoxCandles("NIFTY", "1d", 15);
    if (res1d && res1d.candles.length) {
      const d = istDateStr(res1d.candles[res1d.candles.length - 1].time);
      if (!latest || d > latest) latest = d;
    }
  } catch (err) {
    if (err instanceof UpstoxAuthError || err instanceof UpstoxBudgetExceededError) throw err;
  }

  if (latest) {
    latestTradingDateCache = { date: latest, fetchedAt: Date.now() };
  }
  return latest;
}
