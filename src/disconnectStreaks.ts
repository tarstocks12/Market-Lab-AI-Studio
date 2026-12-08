import { formatShortSessionDate } from "./market.ts";
import type { Top10Direction, Top10Regime } from "./top10Engine.ts";

export interface AuditedPick {
  rank: number;
  sym: string;
  name: string;
  sector: string;
  direction: Top10Direction;
  setupScore: number;
  regime: Top10Regime;
  followThroughProb: number;
  trapRisk: number;
  signalSummary: string;
  entryClose: number;
  outcomeClose: number;
  pnlPercent: number;
  directionalPnl: number;
  actualOutcome: boolean;
}

export interface DailyAuditLog {
  date: string;       // Outcome session YYYY-MM-DD (D[k])
  signalDate: string; // Signal session YYYY-MM-DD (D[k-1])
  dateLabel: string;
  signalDateLabel: string;
  bullPicks: AuditedPick[];
  bearPicks: AuditedPick[];
  bullHits: number;
  bullTotal: number;
  bullHitRate: number;
  bullAvgPnl: number;
  bearHits: number;
  bearTotal: number;
  bearHitRate: number;
  bearAvgPnl: number;
  totalHits: number;
  totalPicks: number;
  dayAccuracy: number;
  dayAvgDirPnl: number;
  abstainedCount: number;
}

export interface DisconnectDayEntry {
  date: string;
  shortDate: string;
  signalDate: string;
  pnlPercent: number;
  directionalPnl: number;
  entryClose: number;
  outcomeClose: number;
  score: number;
}

export interface DisconnectStreakRow {
  sym: string;
  name: string;
  sector: string;
  direction: Top10Direction;
  disconnectTag: "BULL vs DOWN" | "BEAR vs UP";
  streak: number;
  cumPnl: number;
  cumDirPnl: number;
  latestScore: number;
  latestClose: number;
  anchorDate: string;
  dayTrail: DisconnectDayEntry[];
}

export interface HistoricalDisconnectBucket {
  offset: number;
  anchorDate: string;
  anchorLabel: string;
  label: string;
  streaks: DisconnectStreakRow[];
}

function r2(v: number): number {
  return Math.round(v * 100) / 100;
}

/**
 * Extracts closed, valid audit sessions:
 *  - Sorted strictly descending by outcome date (`YYYY-MM-DD`)
 *  - Deduplicated per date
 *  - Skips any unclosed placeholder day where every pick has 0% move
 */
export function extractClosedAuditLogs(dailyLogs: DailyAuditLog[]): DailyAuditLog[] {
  const sorted = dailyLogs
    .slice()
    .filter((d) => Boolean(d && d.date && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(d.date)))
    .sort((a, b) => b.date.localeCompare(a.date));

  const seen = new Set<string>();
  const closed: DailyAuditLog[] = [];

  for (const log of sorted) {
    if (seen.has(log.date)) continue;
    seen.add(log.date);

    const allPicks = [...(log.bullPicks || []), ...(log.bearPicks || [])];
    if (!allPicks.length) continue;

    // Skip unclosed placeholder sessions where all picks have ~0% move
    const isZeroPlaceholder = allPicks.every((p) => Math.abs(p.pnlPercent) < 1e-6);
    if (isZeroPlaceholder) continue;

    closed.push(log);
  }

  return closed;
}

/**
 * Strict disconnect streak calculation anchored at `closedLogs[offset]`:
 *  1. Walks backward over strictly consecutive closed sessions starting at `offset` (zero skipped days).
 *  2. Symbol must appear unambiguously in only one side (`BULL` XOR `BEAR`) on every day in the streak.
 *  3. Actual outcome must be strictly opposite to prediction (`BULL` with `pnlPercent < 0 && !actualOutcome`,
 *     tagged `BULL vs DOWN`; or `BEAR` with `pnlPercent > 0 && !actualOutcome`, tagged `BEAR vs UP`)
 *     in the exact same predicted direction across every day of the streak.
 *  4. Returns only streaks >= `minStreak`, sorted by streak desc then |cumPnl| desc.
 */
export function computeDisconnectStreaksAtOffset(
  closedLogs: DailyAuditLog[],
  offset: number,
  minStreak = 2
): DisconnectStreakRow[] {
  if (!closedLogs.length || offset < 0 || offset >= closedLogs.length) return [];

  const anchorLog = closedLogs[offset];
  const anchorBullMap = new Map<string, AuditedPick>();
  const anchorBearMap = new Map<string, AuditedPick>();
  for (const p of anchorLog.bullPicks) anchorBullMap.set(p.sym, p);
  for (const p of anchorLog.bearPicks) anchorBearMap.set(p.sym, p);

  // Collect candidate symbols that strictly disconnected on the anchor day (unambiguously on one side)
  const anchorDisconnects: { pick: AuditedPick; dir: Top10Direction }[] = [];

  for (const [sym, p] of anchorBullMap.entries()) {
    if (anchorBearMap.has(sym)) continue; // Ambiguous -> disallow
    if (p.pnlPercent < 0 && p.actualOutcome === false) {
      anchorDisconnects.push({ pick: p, dir: "BULL" });
    }
  }
  for (const [sym, p] of anchorBearMap.entries()) {
    if (anchorBullMap.has(sym)) continue; // Ambiguous -> disallow
    if (p.pnlPercent > 0 && p.actualOutcome === false) {
      anchorDisconnects.push({ pick: p, dir: "BEAR" });
    }
  }

  // Pre-index remaining sessions for O(1) consecutive lookup
  const sessionMaps = closedLogs.slice(offset).map((log) => {
    const bull = new Map<string, AuditedPick>();
    const bear = new Map<string, AuditedPick>();
    for (const p of log.bullPicks) bull.set(p.sym, p);
    for (const p of log.bearPicks) bear.set(p.sym, p);
    return { log, bull, bear };
  });

  const rows: DisconnectStreakRow[] = [];

  for (const { pick: anchorPick, dir } of anchorDisconnects) {
    const sym = anchorPick.sym;
    const dayTrail: DisconnectDayEntry[] = [];

    for (let step = 0; step < sessionMaps.length; step++) {
      const { log, bull, bear } = sessionMaps[step];
      const inBull = bull.has(sym);
      const inBear = bear.has(sym);

      // Must appear unambiguously in only one side (BULL XOR BEAR)
      if (inBull === inBear) break;

      if (dir === "BULL") {
        if (!inBull) break;
        const p = bull.get(sym)!;
        if (!(p.pnlPercent < 0 && p.actualOutcome === false)) break;
        dayTrail.push({
          date: log.date,
          shortDate: formatShortSessionDate(log.date),
          signalDate: log.signalDate,
          pnlPercent: r2(p.pnlPercent),
          directionalPnl: r2(p.directionalPnl),
          entryClose: p.entryClose,
          outcomeClose: p.outcomeClose,
          score: p.setupScore,
        });
      } else {
        if (!inBear) break;
        const p = bear.get(sym)!;
        if (!(p.pnlPercent > 0 && p.actualOutcome === false)) break;
        dayTrail.push({
          date: log.date,
          shortDate: formatShortSessionDate(log.date),
          signalDate: log.signalDate,
          pnlPercent: r2(p.pnlPercent),
          directionalPnl: r2(p.directionalPnl),
          entryClose: p.entryClose,
          outcomeClose: p.outcomeClose,
          score: p.setupScore,
        });
      }
    }

    if (dayTrail.length >= minStreak) {
      const cumPnl = r2(dayTrail.reduce((acc, d) => acc + d.pnlPercent, 0));
      const cumDirPnl = r2(dayTrail.reduce((acc, d) => acc + d.directionalPnl, 0));
      rows.push({
        sym,
        name: anchorPick.name,
        sector: anchorPick.sector,
        direction: dir,
        disconnectTag: dir === "BULL" ? "BULL vs DOWN" : "BEAR vs UP",
        streak: dayTrail.length,
        cumPnl,
        cumDirPnl,
        latestScore: anchorPick.setupScore,
        latestClose: anchorPick.outcomeClose,
        anchorDate: anchorLog.date,
        dayTrail,
      });
    }
  }

  rows.sort((a, b) => {
    if (b.streak !== a.streak) return b.streak - a.streak;
    return Math.abs(b.cumPnl) - Math.abs(a.cumPnl);
  });

  return rows;
}

export function buildDisconnectStreaksPayload(closedLogs: DailyAuditLog[], maxHistoricalOffset = 10): {
  anchorDate: string | null;
  anchorLabel: string | null;
  activeStreaks: DisconnectStreakRow[];
  historicalOffsets: HistoricalDisconnectBucket[];
} {
  if (!closedLogs.length) {
    return {
      anchorDate: null,
      anchorLabel: null,
      activeStreaks: [],
      historicalOffsets: [],
    };
  }

  const anchorDate = closedLogs[0].date;
  const anchorLabel = formatShortSessionDate(anchorDate);
  const activeStreaks = computeDisconnectStreaksAtOffset(closedLogs, 0, 2);

  const historicalOffsets: HistoricalDisconnectBucket[] = [];
  const maxOff = Math.min(maxHistoricalOffset, closedLogs.length - 1);
  for (let offset = 1; offset <= maxOff; offset++) {
    const dt = closedLogs[offset].date;
    const shortDt = formatShortSessionDate(dt);
    const label =
      offset === 1
        ? `Previous Day (1d ago · ${dt})`
        : `${offset} Trading Days Ago (${offset}d ago · ${dt})`;
    historicalOffsets.push({
      offset,
      anchorDate: dt,
      anchorLabel: shortDt,
      label,
      streaks: computeDisconnectStreaksAtOffset(closedLogs, offset, 2),
    });
  }

  return {
    anchorDate,
    anchorLabel,
    activeStreaks,
    historicalOffsets,
  };
}
