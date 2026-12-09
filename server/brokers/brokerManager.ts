import type { Candle } from "../../src/smc.ts";
import {
  UPSTOX_BUDGET_CAPS,
  UpstoxAuthError,
  UpstoxBudgetExceededError,
  clearRuntimeUpstoxToken,
  ensureNseInstrumentMap,
  fetchFullMarketQuotes,
  fetchNearMonthFuturesQuotes,
  fetchUpstoxCandles,
  fetchUpstoxLatestTradingDate,
  fetchUpstoxSessionIntradayCandles,
  getActiveUpstoxToken,
  getEnvUpstoxToken,
  maskUpstoxToken,
  probeUpstoxLiveTradingDay,
  setRuntimeUpstoxToken,
  upstoxRateLimiter,
  verifyTokenWithFullMarketQuote,
  type TokenSource,
  type UpstoxBudgetStats,
  type UpstoxFullQuote,
  type UpstoxVerificationResult,
} from "./upstoxAdapter.ts";
import { clearUpstoxMemoryCache } from "./upstoxCache.ts";

export type DatafeedProviderId = "yahoo" | "upstox_readonly";

export interface ProviderSummary {
  id: DatafeedProviderId;
  name: string;
  subtitle: string;
  readOnly: boolean;
  configured: boolean;
  active: boolean;
  effective: boolean;
  tokenSource?: TokenSource;
  maskedToken?: string | null;
  tokenExpired?: boolean;
}

export interface DatafeedStatusPayload {
  activeProvider: DatafeedProviderId;
  effectiveProvider: DatafeedProviderId;
  fallbackActive: boolean;
  fallbackReason: string | null;
  upstox: {
    configured: boolean;
    tokenSource: TokenSource;
    maskedToken: string | null;
    tokenExpired: boolean;
    verifiedAt: string | null;
    lastError: string | null;
    lastLiveQuote: {
      symbol: string;
      ltp: number;
      prevClose: number;
      open: number;
      high: number;
      low: number;
      timestamp: number;
      latencyMs: number;
    } | null;
    sharedBudget: UpstoxBudgetStats;
    limits: {
      perSecond: number;
      minSpacingMs: number;
      maxConcurrency: number;
      perMinute: number;
      per30Min: number;
      accountPer30Min: number;
    };
  };
  providers: ProviderSummary[];
}

type ProviderChangeListener = (effectiveProvider: DatafeedProviderId) => void;

class BrokerManager {
  private activeProvider: DatafeedProviderId;
  private tokenExpired = false;
  private lastError: string | null = null;
  private verifiedAt: string | null = null;
  private lastLiveQuote: DatafeedStatusPayload["upstox"]["lastLiveQuote"] = null;
  private listeners: ProviderChangeListener[] = [];

  constructor() {
    // Default strictly to Yahoo Finance unless an explicit Upstox env token is provided at startup
    const envTok = getEnvUpstoxToken();
    this.activeProvider = envTok ? "upstox_readonly" : "yahoo";
  }

  onProviderChange(fn: ProviderChangeListener): void {
    this.listeners.push(fn);
  }

  private emitChange(): void {
    const eff = this.getEffectiveProvider();
    for (const fn of this.listeners) {
      try {
        fn(eff);
      } catch {
        // ignore listener errors
      }
    }
  }

  getActiveProvider(): DatafeedProviderId {
    return this.activeProvider;
  }

  getEffectiveProvider(): DatafeedProviderId {
    if (this.activeProvider !== "upstox_readonly") return "yahoo";
    const { token } = getActiveUpstoxToken();
    if (!token || this.tokenExpired) return "yahoo";
    return "upstox_readonly";
  }

  isUpstoxEffective(): boolean {
    return this.getEffectiveProvider() === "upstox_readonly";
  }

  getDatafeedStatus(): DatafeedStatusPayload {
    const { token, source } = getActiveUpstoxToken();
    const configured = Boolean(token);
    const effective = this.getEffectiveProvider();
    const fallbackActive = this.activeProvider === "upstox_readonly" && effective === "yahoo";

    let fallbackReason: string | null = null;
    if (fallbackActive) {
      fallbackReason = this.tokenExpired
        ? this.lastError || "Upstox daily token expired (HTTP 401) — reverted to Yahoo Finance"
        : "No Upstox token configured — using Yahoo Finance fallback";
    }

    const budget = upstoxRateLimiter.getBudgetStats();

    return {
      activeProvider: this.activeProvider,
      effectiveProvider: effective,
      fallbackActive,
      fallbackReason,
      upstox: {
        configured,
        tokenSource: source,
        maskedToken: maskUpstoxToken(token),
        tokenExpired: this.tokenExpired,
        verifiedAt: this.verifiedAt,
        lastError: this.lastError,
        lastLiveQuote: this.lastLiveQuote,
        sharedBudget: budget,
        limits: {
          perSecond: UPSTOX_BUDGET_CAPS.maxPerSecond,
          minSpacingMs: UPSTOX_BUDGET_CAPS.minSpacingMs,
          maxConcurrency: UPSTOX_BUDGET_CAPS.maxConcurrency,
          perMinute: UPSTOX_BUDGET_CAPS.maxPerMinute,
          per30Min: UPSTOX_BUDGET_CAPS.maxPer30Min,
          accountPer30Min: 2000,
        },
      },
      providers: [
        {
          id: "yahoo",
          name: "Yahoo Finance",
          subtitle: "Zero-Setup Default · Public Delayed Quotes & History",
          readOnly: true,
          configured: true,
          active: this.activeProvider === "yahoo",
          effective: effective === "yahoo",
        },
        {
          id: "upstox_readonly",
          name: "Upstox Read-Only Market Data",
          subtitle: "Live NSE Quotes (v2 Batch) & Historical/Intraday Candles (v3) · Shared Half-Budget",
          readOnly: true,
          configured,
          active: this.activeProvider === "upstox_readonly",
          effective: effective === "upstox_readonly",
          tokenSource: source,
          maskedToken: maskUpstoxToken(token),
          tokenExpired: this.tokenExpired,
        },
      ],
    };
  }

  selectProvider(providerId: string): DatafeedStatusPayload {
    if (providerId !== "yahoo" && providerId !== "upstox_readonly") {
      throw new Error("Invalid providerId. Expected 'yahoo' or 'upstox_readonly'.");
    }

    if (providerId === "upstox_readonly") {
      const { token } = getActiveUpstoxToken();
      if (!token) {
        throw new Error("Configure an Upstox read-only access token before activating Upstox.");
      }
      this.tokenExpired = false;
      this.lastError = null;
      this.activeProvider = "upstox_readonly";
      // Warm NSE instrument master in background (12h cached)
      ensureNseInstrumentMap().catch(() => {});
    } else {
      this.activeProvider = "yahoo";
    }

    this.emitChange();
    return this.getDatafeedStatus();
  }

  async configureUpstox(params: {
    accessToken: string;
    activate?: boolean;
    verify?: boolean;
  }): Promise<{
    status: DatafeedStatusPayload;
    verification: UpstoxVerificationResult | null;
  }> {
    const cleanToken = typeof params.accessToken === "string" ? params.accessToken.trim() : "";
    if (!cleanToken) {
      throw new Error("Upstox access token is required.");
    }
    if (cleanToken.length > 4096 || /[\r\n\s]/.test(cleanToken)) {
      throw new Error("Upstox access token contains invalid characters or exceeds max length.");
    }

    const shouldVerify = params.verify !== false;
    const shouldActivate = params.activate !== false;

    let verification: UpstoxVerificationResult | null = null;
    if (shouldVerify) {
      verification = await verifyTokenWithFullMarketQuote(cleanToken);
      if (!verification.ok) {
        this.lastError = verification.error || "Live Nifty 50 verification failed";
        throw new Error(this.lastError);
      }
      this.verifiedAt = new Date().toISOString();
      this.lastLiveQuote = {
        symbol: verification.symbol,
        ltp: verification.ltp,
        prevClose: verification.prevClose,
        open: verification.open,
        high: verification.high,
        low: verification.low,
        timestamp: verification.timestamp,
        latencyMs: verification.latencyMs,
      };
    }

    // Store strictly in server RAM — never written to disk or exposed raw to clients
    setRuntimeUpstoxToken(cleanToken);
    this.tokenExpired = false;
    this.lastError = null;

    if (shouldActivate) {
      this.activeProvider = "upstox_readonly";
      ensureNseInstrumentMap().catch(() => {});
    }

    this.emitChange();
    return {
      status: this.getDatafeedStatus(),
      verification,
    };
  }

  clearSessionToken(): DatafeedStatusPayload {
    clearRuntimeUpstoxToken();
    clearUpstoxMemoryCache();
    this.tokenExpired = false;
    this.lastError = null;
    this.verifiedAt = null;
    this.lastLiveQuote = null;

    // Revert cleanly to Yahoo Finance if no env token remains (or always revert on explicit clear)
    this.activeProvider = "yahoo";
    this.emitChange();
    return this.getDatafeedStatus();
  }

  async testUpstoxLiveQuote(): Promise<{
    status: DatafeedStatusPayload;
    verification: UpstoxVerificationResult;
  }> {
    const { token } = getActiveUpstoxToken();
    if (!token) {
      throw new Error("No Upstox read-only token is currently configured.");
    }
    const verification = await verifyTokenWithFullMarketQuote();
    if (verification.ok) {
      this.tokenExpired = false;
      this.lastError = null;
      this.verifiedAt = new Date().toISOString();
      this.lastLiveQuote = {
        symbol: verification.symbol,
        ltp: verification.ltp,
        prevClose: verification.prevClose,
        open: verification.open,
        high: verification.high,
        low: verification.low,
        timestamp: verification.timestamp,
        latencyMs: verification.latencyMs,
      };
    } else {
      this.lastError = verification.error || "Live Nifty 50 quote failed";
      if (/401|403|expired|unauthorized/i.test(this.lastError)) {
        this.tokenExpired = true;
        this.emitChange();
      }
    }
    return {
      status: this.getDatafeedStatus(),
      verification,
    };
  }

  private handleRuntimeError(err: unknown): void {
    if (err instanceof UpstoxAuthError) {
      this.tokenExpired = true;
      this.lastError = err.message;
      this.emitChange();
    } else if (err instanceof UpstoxBudgetExceededError) {
      this.lastError = err.message;
    } else if (err instanceof Error) {
      this.lastError = err.message;
    }
  }

  /**
   * Batch live quotes via 1 single Upstox Full Market Quote v2 call (up to 500 symbols).
   * Returns null if Upstox is inactive, expired (401), or budget-capped so caller falls back cleanly to Yahoo.
   */
  async fetchLiveQuotesBatch(symbols: string[]): Promise<Map<string, UpstoxFullQuote> | null> {
    if (!this.isUpstoxEffective()) return null;
    try {
      const map = await fetchFullMarketQuotes(symbols);
      if (map.size > 0) {
        this.lastError = null;
      }
      return map;
    } catch (err) {
      this.handleRuntimeError(err);
      return null;
    }
  }

  /**
   * Batch near-month NSE_FO futures quotes (OI, LTP, Basis) in 1 single Full Market Quote v2 call.
   */
  async fetchFuturesQuotesBatch(underlyingSyms: string[]): Promise<Map<string, UpstoxFullQuote> | null> {
    if (!this.isUpstoxEffective()) return null;
    try {
      return await fetchNearMonthFuturesQuotes(underlyingSyms);
    } catch (err) {
      this.handleRuntimeError(err);
      return null;
    }
  }

  /**
   * Fetches Upstox v3 candles (cached + incremental delta) tagged strictly with source='upstox_readonly'.
   * Returns null on fallback so Yahoo Finance serves seamlessly without mixing series.
   */
  async fetchCandles(
    sym: string,
    tf: string,
    lookbackDays?: number
  ): Promise<{ source: "upstox_readonly"; candles: Candle[]; fromCache: boolean } | null> {
    if (!this.isUpstoxEffective()) return null;
    try {
      const res = await fetchUpstoxCandles(sym, tf, lookbackDays);
      if (!res) return null;
      return {
        source: "upstox_readonly",
        candles: res.candles,
        fromCache: res.fromCache,
      };
    } catch (err) {
      this.handleRuntimeError(err);
      return null;
    }
  }

  /**
   * Fetches full 09:15-15:30 IST 1m/5m intraday candles for a specific sessionDate
   * (uses /intraday during live market hours, falls back to historical-candle v3 when closed).
   */
  async fetchSessionIntraday(
    sym: string,
    sessionDate: string,
    isLiveMarket: boolean
  ): Promise<{ source: "upstox_readonly"; candles: Candle[]; fromCache: boolean } | null> {
    if (!this.isUpstoxEffective()) return null;
    try {
      const res = await fetchUpstoxSessionIntradayCandles(sym, sessionDate, isLiveMarket);
      if (!res) return null;
      return {
        source: "upstox_readonly",
        candles: res.candles,
        fromCache: res.fromCache,
      };
    } catch (err) {
      this.handleRuntimeError(err);
      return null;
    }
  }

  async fetchLatestTradingDate(): Promise<string | null> {
    if (!this.isUpstoxEffective()) return null;
    try {
      return await fetchUpstoxLatestTradingDate();
    } catch (err) {
      this.handleRuntimeError(err);
      return null;
    }
  }

  async probeLiveTradingDay(todayIst: string): Promise<boolean | null> {
    if (!this.isUpstoxEffective()) return null;
    try {
      return await probeUpstoxLiveTradingDay(todayIst);
    } catch (err) {
      this.handleRuntimeError(err);
      return null;
    }
  }
}

export const brokerManager = new BrokerManager();
