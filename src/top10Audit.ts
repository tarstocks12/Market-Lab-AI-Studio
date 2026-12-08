import { MARKET_STATE, formatShortSessionDate, saveDailySeries } from "./market.ts";
import { STOCK_LIST } from "./universe.ts";
import { brokerManager } from "../server/brokers/brokerManager.ts";
import { upstoxRateLimiter } from "../server/brokers/upstoxAdapter.ts";
import {
  evaluateTop10Candidates,
  preloadCachedUpstoxDaily,
  type Top10Alert,
  type Top10EngineMode,
} from "./top10Engine.ts";
import {
  buildDisconnectStreaksPayload,
  extractClosedAuditLogs,
  type AuditedPick,
  type DailyAuditLog,
  type DisconnectStreakRow,
  type HistoricalDisconnectBucket,
} from "./disconnectStreaks.ts";

const AUDIT_SESSIONS = 30;
const PICKS_PER_SIDE = 10;
const MAX_CORP_ACTION_PCT = 22;
const AUDIT_CACHE_TTL_MS = 15 * 60 * 1000;
const MIN_AUDIT_DAILY_BARS = 110;
const DAILY_HYDRATE_LOOKBACK_DAYS = 240;

let depthHydrationInFlight: Promise<void> | null = null;

export interface Top10AuditSummary {
  sessionsAudited: number;
  symbolsUniverse: number;
  avgAbstainedPerDay: number;
  cumulativeWinRate: number;
  cumulativeHits: number;
  cumulativeTotal: number;
  cumulativeAvgDirPnl: number;
  bullWinRate: number;
  bullHits: number;
  bullTotal: number;
  bullAvgPnl: number;
  bearWinRate: number;
  bearHits: number;
  bearTotal: number;
  bearAvgPnl: number;
}

export interface Top10AuditPayload {
  engineMode: Top10EngineMode;
  generatedAt: string;
  cached: boolean;
  historyDepth: {
    ready: number;
    total: number;
    hydrating: boolean;
  };
  summary: Top10AuditSummary;
  dailyLogs: DailyAuditLog[]; // sorted descending by outcome date
  disconnects: {
    anchorDate: string | null;
    anchorLabel: string | null;
    activeStreaks: DisconnectStreakRow[];
    historicalOffsets: HistoricalDisconnectBucket[];
  };
}

interface CacheEntry {
  ts: number;
  data: Top10AuditPayload;
}

const auditCache = new Map<Top10EngineMode, CacheEntry>();

function r2(v: number): number {
  return Math.round(v * 100) / 100;
}

/**
 * Collects the canonical sorted list of closed trading dates from NIFTY 50 (or densest daily series)
 * including today's completed EOD session if market is closed and spark has today's sessionDate.
 */
function resolveCanonicalClosedDates(): string[] {
  const nifty = MARKET_STATE.daily.get("IDX:NIFTY 50");
  const dateSet = new Set<string>();

  if (nifty && nifty.dates.length >= 35) {
    for (const d of nifty.dates) dateSet.add(d);
  } else {
    // Fallback to densest stock series
    let best: string[] = [];
    for (const meta of STOCK_LIST) {
      const ser = MARKET_STATE.daily.get(meta.sym);
      if (ser && ser.dates.length > best.length) best = ser.dates;
    }
    for (const d of best) dateSet.add(d);
  }

  // If market is closed EOD and active spark holds a newer completed EOD session, include it
  if (MARKET_STATE.sessionPhase !== "live" && MARKET_STATE.activeSessionDate) {
    const activeDate = MARKET_STATE.activeSessionDate;
    let sparkMatches = 0;
    for (const meta of STOCK_LIST) {
      const sp = MARKET_STATE.spark.get(`${meta.sym}.NS`);
      if (sp && sp.sessionDate === activeDate && sp.ltp > 0 && Math.abs(sp.ltp - sp.prev) > 1e-6) {
        sparkMatches++;
      }
    }
    if (sparkMatches >= 40) {
      dateSet.add(activeDate);
    }
  }

  return Array.from(dateSet).sort((a, b) => a.localeCompare(b));
}

/**
 * Looks up a stock's actual closing price on `targetDate` (used strictly for outcome verification).
 */
function getCloseOnDate(sym: string, targetDate: string): number | null {
  const ser = MARKET_STATE.daily.get(sym);
  if (ser) {
    const idx = ser.dates.indexOf(targetDate);
    if (idx >= 0 && Number.isFinite(ser.close[idx]) && ser.close[idx] > 0) {
      return ser.close[idx];
    }
  }
  if (MARKET_STATE.sessionPhase !== "live" && MARKET_STATE.activeSessionDate === targetDate) {
    const sp = MARKET_STATE.spark.get(`${sym}.NS`);
    if (sp && sp.sessionDate === targetDate && Number.isFinite(sp.ltp) && sp.ltp > 0) {
      return sp.ltp;
    }
  }
  return null;
}

function verifySidePicks(
  candidates: Top10Alert[],
  signalDate: string,
  outcomeDate: string
): AuditedPick[] {
  const verified: AuditedPick[] = [];
  for (const cand of candidates) {
    if (verified.length >= PICKS_PER_SIDE) break;

    const entryClose = getCloseOnDate(cand.sym, signalDate) ?? cand.entryClose;
    const outcomeClose = getCloseOnDate(cand.sym, outcomeDate);
    if (entryClose == null || outcomeClose == null || entryClose <= 0 || outcomeClose <= 0) {
      continue;
    }

    const pnlPercent = ((outcomeClose - entryClose) / entryClose) * 100;
    // Corporate action / unadjusted stock-split guard (<= 22%)
    if (!Number.isFinite(pnlPercent) || Math.abs(pnlPercent) > MAX_CORP_ACTION_PCT) {
      continue;
    }

    const directionalPnl = cand.direction === "BULL" ? pnlPercent : -pnlPercent;
    const actualOutcome = cand.direction === "BULL" ? pnlPercent > 0 : pnlPercent < 0;

    verified.push({
      rank: verified.length + 1,
      sym: cand.sym,
      name: cand.name,
      sector: cand.sector,
      direction: cand.direction,
      setupScore: cand.setupScore,
      regime: cand.regime,
      followThroughProb: cand.followThroughProb,
      trapRisk: cand.trapRisk,
      signalSummary: cand.signalSummary,
      entryClose: r2(entryClose),
      outcomeClose: r2(outcomeClose),
      pnlPercent: r2(pnlPercent),
      directionalPnl: r2(directionalPnl),
      actualOutcome,
    });
  }
  return verified;
}

function countDeepDailySymbols(): { ready: number; total: number; missing: Array<{ dailyKey: string; upSym: string }> } {
  const missing: Array<{ dailyKey: string; upSym: string }> = [];
  let ready = 0;

  const nifty = MARKET_STATE.daily.get("IDX:NIFTY 50");
  if (nifty && nifty.source === "upstox_readonly" && nifty.candles.length >= MIN_AUDIT_DAILY_BARS) {
    ready++;
  } else {
    missing.push({ dailyKey: "IDX:NIFTY 50", upSym: "NIFTY" });
  }

  for (const meta of STOCK_LIST) {
    const ser = MARKET_STATE.daily.get(meta.sym);
    if (ser && ser.source === "upstox_readonly" && ser.candles.length >= MIN_AUDIT_DAILY_BARS) {
      ready++;
    } else {
      missing.push({ dailyKey: meta.sym, upSym: meta.sym });
    }
  }
  return { ready, total: STOCK_LIST.length + 1, missing };
}

function ensureTop10DailyDepthInBackground(): void {
  if (depthHydrationInFlight) return;
  if (!brokerManager.isUpstoxEffective()) return;

  const { missing } = countDeepDailySymbols();
  if (!missing.length) return;

  depthHydrationInFlight = (async () => {
    let batchUpdated = 0;
    try {
      for (const item of missing) {
        if (!brokerManager.isUpstoxEffective()) break;
        const budget = upstoxRateLimiter.getBudgetStats();
        // Preserve a conservative reserve for live quotes and the sibling BackTestAlgo app
        if (budget.remaining30m <= 60) break;

        try {
          const dRes = await brokerManager.fetchCandles(item.upSym, "1d", DAILY_HYDRATE_LOOKBACK_DAYS);
          if (dRes && dRes.candles.length >= 25) {
            saveDailySeries(item.dailyKey, dRes.candles, true, "upstox_readonly");
            batchUpdated++;
          }
        } catch {
          // Non-fatal: skip symbol and continue
        }

        if (batchUpdated >= 25) {
          auditCache.clear();
          batchUpdated = 0;
        }
      }
      if (batchUpdated > 0) {
        auditCache.clear();
      }
    } finally {
      depthHydrationInFlight = null;
    }
  })();
}

export function runTop10WalkForwardAudit(
  engineMode: Top10EngineMode = "combined",
  force = false
): Top10AuditPayload {
  preloadCachedUpstoxDaily(force);
  ensureTop10DailyDepthInBackground();

  const hit = auditCache.get(engineMode);
  const ttl = depthHydrationInFlight ? 10_000 : AUDIT_CACHE_TTL_MS;
  if (!force && hit && Date.now() - hit.ts < ttl) {
    return { ...hit.data, cached: true };
  }

  const allDates = resolveCanonicalClosedDates();

  const rawLogs: DailyAuditLog[] = [];
  // Walk backward from the latest closed date to collect up to 30 valid audited sessions
  for (let idx = allDates.length - 1; idx >= 25 && rawLogs.length < AUDIT_SESSIONS; idx--) {
    const outcomeDate = allDates[idx];
    const signalDate = allDates[idx - 1];

    // Strictly causal evaluation using ONLY data <= signalDate (D[k-1])
    const evaluated = evaluateTop10Candidates(engineMode, signalDate);
    const bullPicks = verifySidePicks(evaluated.bullCandidates, signalDate, outcomeDate);
    const bearPicks = verifySidePicks(evaluated.bearCandidates, signalDate, outcomeDate);

    const allPicks = [...bullPicks, ...bearPicks];
    if (!allPicks.length) continue;

    // Ignore unclosed placeholder days where every pick has 0% move
    if (allPicks.every((p) => Math.abs(p.pnlPercent) < 1e-6)) {
      continue;
    }

    const bullHits = bullPicks.filter((p) => p.actualOutcome).length;
    const bearHits = bearPicks.filter((p) => p.actualOutcome).length;
    const bullTotal = bullPicks.length;
    const bearTotal = bearPicks.length;
    const totalHits = bullHits + bearHits;
    const totalPicks = bullTotal + bearTotal;

    const bullAvgPnl = bullTotal ? bullPicks.reduce((a, p) => a + p.pnlPercent, 0) / bullTotal : 0;
    const bearAvgPnl = bearTotal ? bearPicks.reduce((a, p) => a + p.pnlPercent, 0) / bearTotal : 0;
    const dayAvgDirPnl = totalPicks ? allPicks.reduce((a, p) => a + p.directionalPnl, 0) / totalPicks : 0;

    rawLogs.push({
      date: outcomeDate,
      signalDate,
      dateLabel: formatShortSessionDate(outcomeDate),
      signalDateLabel: formatShortSessionDate(signalDate),
      bullPicks,
      bearPicks,
      bullHits,
      bullTotal,
      bullHitRate: bullTotal ? r2((bullHits / bullTotal) * 100) : 0,
      bullAvgPnl: r2(bullAvgPnl),
      bearHits,
      bearTotal,
      bearHitRate: bearTotal ? r2((bearHits / bearTotal) * 100) : 0,
      bearAvgPnl: r2(bearAvgPnl),
      totalHits,
      totalPicks,
      dayAccuracy: totalPicks ? r2((totalHits / totalPicks) * 100) : 0,
      dayAvgDirPnl: r2(dayAvgDirPnl),
      abstainedCount: evaluated.abstainedCount,
    });
  }

  const closedLogs = extractClosedAuditLogs(rawLogs);

  // Aggregate 30-day cumulative KPIs
  let cumulativeHits = 0;
  let cumulativeTotal = 0;
  let sumDirPnl = 0;
  let bullHits = 0;
  let bullTotal = 0;
  let sumBullPnl = 0;
  let bearHits = 0;
  let bearTotal = 0;
  let sumBearPnl = 0;
  let sumAbstained = 0;

  for (const log of closedLogs) {
    cumulativeHits += log.totalHits;
    cumulativeTotal += log.totalPicks;
    bullHits += log.bullHits;
    bullTotal += log.bullTotal;
    bearHits += log.bearHits;
    bearTotal += log.bearTotal;
    sumAbstained += log.abstainedCount;

    for (const p of log.bullPicks) {
      sumBullPnl += p.pnlPercent;
      sumDirPnl += p.directionalPnl;
    }
    for (const p of log.bearPicks) {
      sumBearPnl += p.pnlPercent;
      sumDirPnl += p.directionalPnl;
    }
  }

  const summary: Top10AuditSummary = {
    sessionsAudited: closedLogs.length,
    symbolsUniverse: STOCK_LIST.length,
    avgAbstainedPerDay: closedLogs.length ? Math.round(sumAbstained / closedLogs.length) : 0,
    cumulativeWinRate: cumulativeTotal ? r2((cumulativeHits / cumulativeTotal) * 100) : 0,
    cumulativeHits,
    cumulativeTotal,
    cumulativeAvgDirPnl: cumulativeTotal ? r2(sumDirPnl / cumulativeTotal) : 0,
    bullWinRate: bullTotal ? r2((bullHits / bullTotal) * 100) : 0,
    bullHits,
    bullTotal,
    bullAvgPnl: bullTotal ? r2(sumBullPnl / bullTotal) : 0,
    bearWinRate: bearTotal ? r2((bearHits / bearTotal) * 100) : 0,
    bearHits,
    bearTotal,
    bearAvgPnl: bearTotal ? r2(sumBearPnl / bearTotal) : 0,
  };

  const disconnects = buildDisconnectStreaksPayload(closedLogs, 10);

  const depth = countDeepDailySymbols();
  const payload: Top10AuditPayload = {
    engineMode,
    generatedAt: new Date().toISOString(),
    cached: false,
    historyDepth: {
      ready: depth.ready,
      total: depth.total,
      hydrating: Boolean(depthHydrationInFlight),
    },
    summary,
    dailyLogs: closedLogs,
    disconnects,
  };

  auditCache.set(engineMode, { ts: Date.now(), data: payload });
  return payload;
}

export function clearTop10AuditCache(): void {
  auditCache.clear();
}
