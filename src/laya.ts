import { MARKET_STATE, getSmartMoneySnapshot, type LiveStockRow } from "./market.ts";

export type LayaAction = "STRONG LONG" | "LONG" | "SHORT" | "STRONG SHORT" | "ABSTAIN";
export type LayaRegime = "Trend Continuation" | "Pullback Entry" | "Reversal Turn" | "Chop / Abstain";
export type LayaConviction = "Institutional" | "High" | "Moderate" | "Low";

export interface LayaDecision {
  action: LayaAction;
  direction: "BULL" | "BEAR" | "NEUTRAL";
  regime: LayaRegime;
  conviction: LayaConviction;
  followThroughProb: number; // 0..100 calibrated noul head
  trapRisk: number;          // 0..100 calibrated whipsaw trap probability
  choiceConfidence: number;  // 0..100 softmax valley settling confidence
  conformalSet: LayaRegime[];
  abstained: boolean;
  unbound: boolean;
  layaScore: number;         // tournament composite score
  pillarsAligned: number;    // out of 5 SMC + HTF + Sector pillars
  reason: string;
  primaryRank: number | null;
  primarySide: "bull" | "bear";
  layaRank: number | null;
  rankDelta: number | null;  // positive = promoted by Laya vs primary rank
  variation: "ADDED" | "PROMOTED" | "HELD" | "DEMOTED" | "ABSTAINED";
}

export interface LayaStockRow extends LiveStockRow {
  laya: LayaDecision;
}

const TEMP_CHOICE = 0.85;
const TEMP_NOUL = 0.92;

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

function evaluateLayaForStock(
  s: LiveStockRow,
  sectorPctMap: Map<string, number>,
  niftyPct: number,
  asOfDate?: string
): LayaDecision {
  const isBullMove = s.from_open > 0;
  const absDisp = Math.abs(s.disp);
  const struct = s.read?.struct || null;
  const ob = s.read?.ob || null;
  const fvg = s.read?.fvg || null;
  const liq = s.liq || [];

  // 1. Gather 5 independent evidence pillars:
  // Pillar A: Intraday Displacement strength (normalized)
  const dispStrong = absDisp >= 0.65;
  // Pillar B: SMC Market Structure alignment (BOS/CHoCH agrees with move)
  const structAligned = Boolean(
    struct && ((isBullMove && struct.dir === "bull") || (!isBullMove && struct.dir === "bear"))
  );
  const structConflict = Boolean(
    struct && ((isBullMove && struct.dir === "bear") || (!isBullMove && struct.dir === "bull"))
  );
  const isChoch = struct?.type === "CHoCH";
  // Pillar C: Sector Tailwind alignment
  const secPct = sectorPctMap.get(s.sector) ?? 0;
  const sectorAligned = isBullMove ? secPct > niftyPct - 0.1 : secPct < niftyPct + 0.1;
  const sectorConflict = isBullMove ? secPct < -0.55 : secPct > 0.55;
  // Pillar D: Daily Higher-Timeframe (50-DMA & 1-week trend alignment)
  const daily = MARKET_STATE.daily.get(s.sym);
  let htfAligned = false;
  let htfConflict = false;
  if (daily && daily.close.length >= 50) {
    let endIdx = daily.close.length;
    if (asOfDate) {
      const di = daily.dates.indexOf(asOfDate);
      if (di >= 50) endIdx = di + 1;
    }
    const cl = daily.close.slice(0, endIdx);
    if (cl.length >= 50) {
      const dma50 = cl.slice(-50).reduce((a, b) => a + b, 0) / 50;
      const w1 = cl.length > 5 ? (cl[cl.length - 1] / cl[cl.length - 6] - 1) * 100 : 0;
      htfAligned = isBullMove ? s.ltp > dma50 && w1 >= -0.8 : s.ltp < dma50 && w1 <= 0.8;
      htfConflict = isBullMove ? s.ltp < dma50 * 0.97 && w1 < -2.0 : s.ltp > dma50 * 1.03 && w1 > 2.0;
    }
  }
  // Pillar E: SMC Zone / Liquidity Confirmation (OB/FVG support or clean liquidity expansion)
  const obSupport = Boolean(ob && ((isBullMove && ob.dir > 0 && ob.dist_pct < 0) || (!isBullMove && ob.dir < 0 && ob.dist_pct > 0)));
  const fvgSupport = Boolean(fvg && ((isBullMove && fvg.dir > 0) || (!isBullMove && fvg.dir < 0)));
  const liqSweepAligned = isBullMove ? liq.includes("PDH") : liq.includes("PDL");
  const liqTrap = (isBullMove && liq.includes("PDL") && !liq.includes("PDH")) || (!isBullMove && liq.includes("PDH") && !liq.includes("PDL"));
  const zoneAligned = obSupport || fvgSupport || liqSweepAligned;

  const pillarsAligned =
    (dispStrong ? 1 : 0) +
    (structAligned ? 1 : 0) +
    (sectorAligned ? 1 : 0) +
    (htfAligned ? 1 : 0) +
    (zoneAligned ? 1 : 0);

  // Check overextension / late-chase exhaustion & unbound anomaly
  const overextended = absDisp > 2.95 || Math.abs(s.from_open) > 5.2;
  const unbound = absDisp > 4.2 || Math.abs(s.pct) > 8.5;
  const freshMomentum = s.trail != null && ((isBullMove && s.from_open > s.trail + 0.12) || (!isBullMove && s.from_open < s.trail - 0.12));
  const fadingMomentum = s.trail != null && ((isBullMove && s.from_open < s.trail - 0.25) || (!isBullMove && s.from_open > s.trail + 0.25));

  // 2. Laya Potential Valleys (temperature-calibrated softmax over 4 regimes)
  const regimeLogits: Record<LayaRegime, number> = {
    "Trend Continuation":
      -0.35 +
      (pillarsAligned >= 4 ? 1.55 : pillarsAligned === 3 ? 0.75 : -0.7) +
      (structAligned && !isChoch ? 0.85 : 0) +
      (sectorAligned ? 0.55 : -0.3) +
      (htfAligned ? 0.5 : -0.25) +
      (freshMomentum ? 0.4 : 0) -
      (overextended ? 1.25 : 0) -
      (fadingMomentum ? 0.75 : 0),
    "Pullback Entry":
      -0.45 +
      (htfAligned ? 0.95 : -0.6) +
      (obSupport || fvgSupport ? 1.1 : -0.4) +
      (absDisp >= 0.4 && absDisp <= 1.8 ? 0.65 : -0.4) +
      (sectorAligned ? 0.4 : -0.2) -
      (overextended ? 0.9 : 0),
    "Reversal Turn":
      -0.65 +
      (isChoch && structAligned ? 1.35 : -0.85) +
      (liqTrap ? 0.65 : 0) +
      (freshMomentum ? 0.55 : -0.25) +
      (absDisp >= 0.7 && absDisp <= 2.4 ? 0.45 : -0.2) -
      (overextended ? 0.65 : 0),
    "Chop / Abstain":
      -0.25 +
      (structConflict ? 1.25 : -0.35) +
      (sectorConflict ? 0.85 : -0.25) +
      (htfConflict ? 0.75 : -0.2) +
      (fadingMomentum ? 0.9 : -0.2) +
      (overextended && !structAligned ? 1.2 : 0) +
      (pillarsAligned <= 1 ? 1.25 : pillarsAligned === 2 ? 0.35 : -0.65) +
      (absDisp < 0.35 ? 0.9 : 0),
  };

  const probs = softmaxWithTemp(regimeLogits, TEMP_CHOICE);
  let regime: LayaRegime = "Chop / Abstain";
  let bestProb = -1;
  for (const key of Object.keys(probs) as LayaRegime[]) {
    if (probs[key] > bestProb) {
      bestProb = probs[key];
      regime = key;
    }
  }
  // Conformal prediction set (all valleys carrying >= 20% calibrated mass)
  const conformalSet = (Object.keys(probs) as LayaRegime[])
    .filter((k) => probs[k] >= 0.2)
    .sort((a, b) => probs[b] - probs[a]);

  // 3. Laya `noul` Calibrated Probability Heads (Follow-Through % & Trap Risk %)
  const dispContrib = clamp((absDisp - 0.5) * 0.55, -0.6, 1.15);
  const ftLogit =
    -0.35 +
    dispContrib +
    (pillarsAligned >= 4 ? 1.05 : pillarsAligned === 3 ? 0.5 : -0.45) +
    (structAligned ? 0.55 : structConflict ? -0.85 : 0) +
    (sectorAligned ? 0.4 : sectorConflict ? -0.55 : 0) +
    (htfAligned ? 0.4 : htfConflict ? -0.45 : 0) +
    (freshMomentum ? 0.35 : fadingMomentum ? -0.55 : 0) +
    (zoneAligned ? 0.3 : 0) -
    (overextended ? 0.95 : 0);

  const trapLogit =
    -0.55 +
    (structConflict ? 1.15 : -0.35) +
    (sectorConflict ? 0.75 : -0.25) +
    (htfConflict ? 0.65 : -0.2) +
    (overextended ? 1.15 : 0) +
    (fadingMomentum ? 0.8 : -0.25) +
    (pillarsAligned <= 1 ? 0.9 : pillarsAligned >= 4 ? -0.55 : 0) +
    (unbound ? 0.85 : 0);

  const followThroughProb = Math.round(sigmoidWithTemp(ftLogit, TEMP_NOUL) * 100);
  const trapRisk = Math.round(sigmoidWithTemp(trapLogit, TEMP_NOUL) * 100);
  const choiceConfidence = Math.round(bestProb * 100);

  // 4. Honest Abstain Gate (Laya RLCD principle: refuse noisy / conflicting setups)
  const shouldAbstain =
    regime === "Chop / Abstain" ||
    trapRisk >= 56 ||
    followThroughProb < 52 ||
    pillarsAligned <= 1 ||
    (structConflict && !sectorAligned);

  let action: LayaAction = "ABSTAIN";
  let conviction: LayaConviction = "Low";

  if (!shouldAbstain) {
    if (isBullMove) {
      action = followThroughProb >= 73 && trapRisk <= 34 ? "STRONG LONG" : "LONG";
    } else {
      action = followThroughProb >= 73 && trapRisk <= 34 ? "STRONG SHORT" : "SHORT";
    }
    if (followThroughProb >= 78 && trapRisk <= 28 && pillarsAligned >= 4) {
      conviction = "Institutional";
    } else if (followThroughProb >= 68 && trapRisk <= 38) {
      conviction = "High";
    } else if (followThroughProb >= 58) {
      conviction = "Moderate";
    }
  } else {
    regime = "Chop / Abstain";
  }

  // Composite Laya tournament score
  const dispNorm = clamp(absDisp / 2.6, 0, 1) * 100;
  const secScore = sectorAligned ? 80 : sectorConflict ? 25 : 50;
  const layaScore = shouldAbstain
    ? r2(followThroughProb * 0.25)
    : r2(
        followThroughProb * 0.42 +
          (100 - trapRisk) * 0.25 +
          dispNorm * 0.21 +
          secScore * 0.12 -
          (unbound ? 8 : 0)
      );

  const reasons: string[] = [];
  if (shouldAbstain) {
    if (structConflict) reasons.push(`counter-structure (${struct?.type} ${struct?.dir})`);
    if (overextended) reasons.push(`overextended (${s.disp > 0 ? "+" : ""}${s.disp}× range)`);
    if (fadingMomentum) reasons.push("intraday momentum fading");
    if (sectorConflict) reasons.push(`lagging sector (${s.sector})`);
    if (htfConflict) reasons.push("against 50-DMA trend");
    if (!reasons.length) reasons.push("weak multi-pillar edge");
  } else {
    reasons.push(`${pillarsAligned}/5 pillars aligned`);
    if (structAligned) reasons.push(`${struct?.type} ${struct?.dir === "bull" ? "↑" : "↓"} confirmed`);
    if (sectorAligned) reasons.push(`${s.sector} tailwind`);
    if (htfAligned) reasons.push("50-DMA aligned");
    if (obSupport || fvgSupport) reasons.push("SMC zone support");
  }

  return {
    action,
    direction: shouldAbstain ? "NEUTRAL" : isBullMove ? "BULL" : "BEAR",
    regime,
    conviction,
    followThroughProb,
    trapRisk,
    choiceConfidence,
    conformalSet,
    abstained: shouldAbstain,
    unbound,
    layaScore,
    pillarsAligned,
    reason: shouldAbstain
      ? `Abstain: ${reasons.join(" · ")}`
      : `${regime}: ${reasons.join(" · ")}`,
    primaryRank: s.rank,
    primarySide: s.side,
    layaRank: null,
    rankDelta: null,
    variation: shouldAbstain ? "ABSTAINED" : "HELD",
  };
}

export function applyLayaToSnapshot(base: any, includePaths = true, asOfDate?: string) {
  const niftyPct = base?.indices?.NIFTY?.pct ?? MARKET_STATE.sectorIndices.get("NIFTY 50")?.pct ?? 0;
  const sectorPctMap = new Map<string, number>();
  for (const sec of base.sectors || []) {
    sectorPctMap.set(sec.name, sec.pct);
  }

  // Primary Top 20 sets for direct variation comparison
  const primaryBullTop20 = new Set<string>((base.bull || []).slice(0, 20));
  const primaryBearTop20 = new Set<string>((base.bear || []).slice(0, 20));

  // Evaluate Laya decision engine across every F&O stock
  const evaluated: LayaStockRow[] = (base.stocks as LiveStockRow[]).map((s) => {
    const decision = evaluateLayaForStock(s, sectorPctMap, niftyPct, asOfDate);
    return {
      ...s,
      laya: decision,
    };
  });

  // Laya 2-Round Tournament:
  // Round 1: Qualified non-abstained stocks ordered by Laya calibrated composite score
  // Round 2: Abstained stocks placed after qualified finalists so waterfall retains full breadth while Top 20 are strictly Laya finalists
  const bullQualified = evaluated
    .filter((s) => s.from_open > 0 && !s.laya.abstained)
    .sort((a, b) => b.laya.layaScore - a.laya.layaScore);
  const bullAbstained = evaluated
    .filter((s) => s.from_open > 0 && s.laya.abstained)
    .sort((a, b) => b.laya.followThroughProb - a.laya.followThroughProb);

  const bearQualified = evaluated
    .filter((s) => s.from_open <= 0 && !s.laya.abstained)
    .sort((a, b) => b.laya.layaScore - a.laya.layaScore);
  const bearAbstained = evaluated
    .filter((s) => s.from_open <= 0 && s.laya.abstained)
    .sort((a, b) => b.laya.followThroughProb - a.laya.followThroughProb);

  const bullOrdered = [...bullQualified, ...bullAbstained];
  const bearOrdered = [...bearQualified, ...bearAbstained];

  bullOrdered.forEach((s, idx) => {
    const newRank = idx + 1;
    const oldRank = s.laya.primaryRank ?? newRank;
    s.side = "bull";
    s.rank = newRank;
    s.laya.layaRank = newRank;
    s.laya.rankDelta = oldRank - newRank;
    if (s.laya.abstained) {
      s.laya.variation = "ABSTAINED";
    } else if (newRank <= 20 && !primaryBullTop20.has(s.sym)) {
      s.laya.variation = "ADDED";
    } else if (oldRank - newRank >= 3) {
      s.laya.variation = "PROMOTED";
    } else if (newRank - oldRank >= 3) {
      s.laya.variation = "DEMOTED";
    } else {
      s.laya.variation = "HELD";
    }
  });

  bearOrdered.forEach((s, idx) => {
    const newRank = idx + 1;
    const oldRank = s.laya.primaryRank ?? newRank;
    s.side = "bear";
    s.rank = newRank;
    s.laya.layaRank = newRank;
    s.laya.rankDelta = oldRank - newRank;
    if (s.laya.abstained) {
      s.laya.variation = "ABSTAINED";
    } else if (newRank <= 20 && !primaryBearTop20.has(s.sym)) {
      s.laya.variation = "ADDED";
    } else if (oldRank - newRank >= 3) {
      s.laya.variation = "PROMOTED";
    } else if (newRank - oldRank >= 3) {
      s.laya.variation = "DEMOTED";
    } else {
      s.laya.variation = "HELD";
    }
  });

  // Variation summary vs Primary Smart Money Top 20
  const layaBullTop20Syms = new Set(bullOrdered.slice(0, 20).map((s) => s.sym));
  const layaBearTop20Syms = new Set(bearOrdered.slice(0, 20).map((s) => s.sym));

  const bullAdded = bullOrdered.slice(0, 20).filter((s) => !primaryBullTop20.has(s.sym));
  const bullDropped = evaluated
    .filter((s) => primaryBullTop20.has(s.sym) && !layaBullTop20Syms.has(s.sym))
    .sort((a, b) => (a.laya.primaryRank ?? 99) - (b.laya.primaryRank ?? 99));

  const bearAdded = bearOrdered.slice(0, 20).filter((s) => !primaryBearTop20.has(s.sym));
  const bearDropped = evaluated
    .filter((s) => primaryBearTop20.has(s.sym) && !layaBearTop20Syms.has(s.sym))
    .sort((a, b) => (a.laya.primaryRank ?? 99) - (b.laya.primaryRank ?? 99));

  const outStocks = includePaths
    ? evaluated
    : evaluated.map((r) => {
        const { path: _p, ...rest } = r;
        return rest;
      });

  return {
    ...base,
    engine: "laya",
    stocks: outStocks,
    bull: bullOrdered.map((s) => s.sym),
    bear: bearOrdered.map((s) => s.sym),
    laya_meta: {
      model: "Laya System-1 RLCD (Calibrated Valley + 2-Round Tournament)",
      tempChoice: TEMP_CHOICE,
      tempNoul: TEMP_NOUL,
      bullQualified: bullQualified.length,
      bullAbstained: bullAbstained.length,
      bearQualified: bearQualified.length,
      bearAbstained: bearAbstained.length,
      bullOverlapCount: 20 - bullAdded.length,
      bearOverlapCount: 20 - bearAdded.length,
      bullAdded: bullAdded.map((s) => ({
        sym: s.sym,
        layaRank: s.rank,
        primaryRank: s.laya.primaryRank,
        action: s.laya.action,
        ft: s.laya.followThroughProb,
        trap: s.laya.trapRisk,
        reason: s.laya.reason,
      })),
      bullDropped: bullDropped.map((s) => ({
        sym: s.sym,
        primaryRank: s.laya.primaryRank,
        layaRank: s.rank,
        action: s.laya.action,
        ft: s.laya.followThroughProb,
        trap: s.laya.trapRisk,
        abstained: s.laya.abstained,
        reason: s.laya.reason,
      })),
      bearAdded: bearAdded.map((s) => ({
        sym: s.sym,
        layaRank: s.rank,
        primaryRank: s.laya.primaryRank,
        action: s.laya.action,
        ft: s.laya.followThroughProb,
        trap: s.laya.trapRisk,
        reason: s.laya.reason,
      })),
      bearDropped: bearDropped.map((s) => ({
        sym: s.sym,
        primaryRank: s.laya.primaryRank,
        layaRank: s.rank,
        action: s.laya.action,
        ft: s.laya.followThroughProb,
        trap: s.laya.trapRisk,
        abstained: s.laya.abstained,
        reason: s.laya.reason,
      })),
    },
  };
}

export function getLayaSmartMoneySnapshot(includePaths = true) {
  const base = getSmartMoneySnapshot(true);
  return applyLayaToSnapshot(base, includePaths);
}
