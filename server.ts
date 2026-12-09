import express from "express";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  MARKET_STATE,
  fetchChartCandles,
  getHorizonPayload,
  getLiveQuote,
  getSectorPayload,
  getSmartMoneySnapshot,
  getStockPayload,
  getTickPayload,
  refreshLiveSpark,
  registerEodArchiveHook,
  searchUniverse,
  startMarketLoops,
} from "./src/market.ts";
import {
  getIntradayTradesFor,
  getLabJournalPayload,
  getLabSummaryPayload,
  getSwingSummary,
  getSwingTradesFor,
} from "./src/swing.ts";
import { buildResearchReport } from "./src/research.ts";
import { getLayaSmartMoneySnapshot } from "./src/laya.ts";
import { buildChartOscillatorSeries, getOscillatorSmartMoneySnapshot } from "./src/oscillator.ts";
import {
  archiveCurrentEodSession,
  formatTradingDayLabel,
  getHistoricalSmartMoneySnapshot,
  getPreviousFiveTradingDates,
  getTodayArchivePayload,
  getTodayDateKey,
} from "./src/history.ts";
import { STOCK_LIST } from "./src/universe.ts";
import { brokerManager } from "./server/brokers/brokerManager.ts";
import { getTop10LivePayload, parseTop10EngineMode } from "./src/top10Engine.ts";
import { clearTop10AuditCache, runTop10WalkForwardAudit } from "./src/top10Audit.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const INDICES_SET = new Set(["NIFTY", "BANKNIFTY", "SENSEX", "FINNIFTY", "MIDCPNIFTY"]);

const app = express();
app.use(express.json({ limit: "32kb" }));

app.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

function verifySameOrigin(req: express.Request, res: express.Response): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // Same-origin fetch or curl without Origin header
  const hostHeader = String(req.headers["x-forwarded-host"] || req.headers.host || "").toLowerCase();
  try {
    const parsed = new URL(String(origin));
    const originHost = parsed.host.toLowerCase();
    if (originHost === hostHeader || parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") {
      return true;
    }
  } catch {
    // invalid origin
  }
  res.status(403).json({ error: "Cross-origin datafeed mutation blocked" });
  return false;
}

// Ensure live data has completed its initial quick Yahoo Spark fetch before serving empty snapshots
async function ensureBooted() {
  if (!MARKET_STATE.ready) {
    await refreshLiveSpark(true);
  }
}

// ==================== FIREBASE RUNTIME CONFIG (CONCEALED FROM GIT) ====================

app.get("/api/firebase-config", (_req, res) => {
  try {
    const cfgPath = path.join(__dirname, "firebase-applet-config.json");
    if (fs.existsSync(cfgPath)) {
      const raw = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
      return res.json({
        configured: Boolean(raw.apiKey && raw.projectId),
        projectId: raw.projectId || "",
        appId: raw.appId || "",
        apiKey: raw.apiKey || "",
        authDomain: raw.authDomain || "",
        firestoreDatabaseId: raw.firestoreDatabaseId || "(default)",
        storageBucket: raw.storageBucket || "",
        messagingSenderId: raw.messagingSenderId || "",
      });
    }
    if (process.env.FIREBASE_API_KEY && process.env.FIREBASE_PROJECT_ID) {
      return res.json({
        configured: true,
        projectId: process.env.FIREBASE_PROJECT_ID,
        appId: process.env.FIREBASE_APP_ID || "",
        apiKey: process.env.FIREBASE_API_KEY,
        authDomain: process.env.FIREBASE_AUTH_DOMAIN || "",
        firestoreDatabaseId: process.env.FIREBASE_DATABASE_ID || "(default)",
        storageBucket: process.env.FIREBASE_STORAGE_BUCKET || "",
        messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID || "",
      });
    }
    return res.json({ configured: false });
  } catch {
    return res.json({ configured: false });
  }
});

// ==================== DATAFEED & BROKER SETTINGS (YAHOO + UPSTOX READ-ONLY) ====================

app.get("/api/datafeed/status", (_req, res) => {
  try {
    res.json(brokerManager.getDatafeedStatus());
  } catch (e: any) {
    res.status(500).json({ error: e?.message || "datafeed status error" });
  }
});

app.post("/api/datafeed/select", (req, res) => {
  if (!verifySameOrigin(req, res)) return;
  try {
    const providerId = typeof req.body?.providerId === "string" ? req.body.providerId.trim() : "";
    const status = brokerManager.selectProvider(providerId);
    res.json({ ok: true, status });
  } catch (e: any) {
    res.status(400).json({ ok: false, error: e?.message || "unable to switch datafeed" });
  }
});

app.post("/api/datafeed/configure", async (req, res) => {
  if (!verifySameOrigin(req, res)) return;
  try {
    const providerId = typeof req.body?.providerId === "string" ? req.body.providerId.trim() : "upstox_readonly";
    if (providerId !== "upstox_readonly") {
      return res.status(400).json({ ok: false, error: "Only 'upstox_readonly' accepts token configuration." });
    }
    const accessToken = typeof req.body?.accessToken === "string" ? req.body.accessToken : "";
    const activate = req.body?.activate !== false;
    const verify = req.body?.verify !== false;

    const result = await brokerManager.configureUpstox({
      accessToken,
      activate,
      verify,
    });
    return res.json({
      ok: true,
      status: result.status,
      verification: result.verification,
    });
  } catch (e: any) {
    return res.status(400).json({
      ok: false,
      error: e?.message || "Upstox token configuration failed",
      status: brokerManager.getDatafeedStatus(),
    });
  }
});

app.delete("/api/datafeed/configure", (req, res) => {
  if (!verifySameOrigin(req, res)) return;
  try {
    const status = brokerManager.clearSessionToken();
    res.json({ ok: true, status });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || "failed to clear session token" });
  }
});

app.post("/api/datafeed/test", async (req, res) => {
  if (!verifySameOrigin(req, res)) return;
  try {
    const result = await brokerManager.testUpstoxLiveQuote();
    const code = result.verification.ok ? 200 : 400;
    res.status(code).json({
      ok: result.verification.ok,
      verification: result.verification,
      status: result.status,
      ...(result.verification.error ? { error: result.verification.error } : {}),
    });
  } catch (e: any) {
    res.status(400).json({
      ok: false,
      error: e?.message || "live quote test failed",
      status: brokerManager.getDatafeedStatus(),
    });
  }
});

// ==================== SMART MONEY & LAYA INTEL ====================

app.get("/api/sm/live", async (req, res) => {
  try {
    await ensureBooted();
    const includePaths = String(req.query.paths ?? "1") !== "0";
    res.json(getSmartMoneySnapshot(includePaths));
  } catch (e: any) {
    res.status(500).json({ error: e?.message || "live feed error" });
  }
});

app.get("/api/laya/sm/live", async (req, res) => {
  try {
    await ensureBooted();
    const includePaths = String(req.query.paths ?? "1") !== "0";
    res.json(getLayaSmartMoneySnapshot(includePaths));
  } catch (e: any) {
    res.status(500).json({ error: e?.message || "laya live feed error" });
  }
});

app.get("/api/oscillator/sm/live", async (req, res) => {
  try {
    await ensureBooted();
    const includePaths = String(req.query.paths ?? "1") !== "0";
    res.json(getOscillatorSmartMoneySnapshot(includePaths));
  } catch (e: any) {
    res.status(500).json({ error: e?.message || "oscillator live feed error" });
  }
});

app.get("/api/sm/history/dates", async (_req, res) => {
  try {
    await ensureBooted();
    const activeDate = MARKET_STATE.activeSessionDate || getTodayDateKey();
    res.json({
      today: formatTradingDayLabel(activeDate),
      market: MARKET_STATE.sessionPhase === "live" ? "open" : "closed",
      sessionPhase: MARKET_STATE.sessionPhase,
      days: getPreviousFiveTradingDates(),
    });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || "history dates error" });
  }
});

app.get("/api/sm/history", async (req, res) => {
  try {
    await ensureBooted();
    const dateKey = String(req.query.date || "").trim();
    res.json(getHistoricalSmartMoneySnapshot(dateKey, "primary"));
  } catch (e: any) {
    res.status(400).json({ error: e?.message || "history error" });
  }
});

app.get("/api/laya/sm/history", async (req, res) => {
  try {
    await ensureBooted();
    const dateKey = String(req.query.date || "").trim();
    res.json(getHistoricalSmartMoneySnapshot(dateKey, "laya"));
  } catch (e: any) {
    res.status(400).json({ error: e?.message || "laya history error" });
  }
});

app.get("/api/oscillator/sm/history", async (req, res) => {
  try {
    await ensureBooted();
    const dateKey = String(req.query.date || "").trim();
    res.json(getHistoricalSmartMoneySnapshot(dateKey, "oscillator"));
  } catch (e: any) {
    res.status(400).json({ error: e?.message || "oscillator history error" });
  }
});

app.get("/api/sm/archive/today", async (_req, res) => {
  try {
    await ensureBooted();
    res.json(getTodayArchivePayload());
  } catch (e: any) {
    res.status(500).json({ error: e?.message || "archive today error" });
  }
});

app.get("/api/sm/chart", async (req, res) => {
  try {
    const sym = String(req.query.sym || "NIFTY").toUpperCase();
    const tf = String(req.query.tf || "5m");
    const wantOsc = String(req.query.osc || "") === "1" || String(req.query.osc || "") === "true";
    const data = await fetchChartCandles(sym, tf);
    if (wantOsc && data && Array.isArray(data.candles) && data.candles.length >= 15) {
      const osc = await buildChartOscillatorSeries(sym, data.tf || tf, data.candles);
      return res.json({ ...data, osc });
    }
    res.json(data);
  } catch (e: any) {
    res.status(500).json({ error: e?.message || "chart error" });
  }
});

app.get("/api/sm/quote", async (req, res) => {
  try {
    const sym = String(req.query.sym || "NIFTY").toUpperCase();
    res.json(await getLiveQuote(sym));
  } catch (e: any) {
    res.status(500).json({ error: e?.message || "quote error" });
  }
});

// ==================== TOP 10 NEXT-DAY ALERTS & 30D WALK-FORWARD AUDIT ====================

app.get("/api/top10/live", async (req, res) => {
  try {
    await ensureBooted();
    const mode = parseTop10EngineMode(req.query.mode);
    res.json(getTop10LivePayload(mode));
  } catch (e: any) {
    res.status(500).json({ error: e?.message || "top10 live error" });
  }
});

app.get("/api/top10/audit", async (req, res) => {
  try {
    await ensureBooted();
    const mode = parseTop10EngineMode(req.query.mode);
    const force = String(req.query.force || "") === "1" || String(req.query.force || "") === "true";
    res.json(runTop10WalkForwardAudit(mode, force));
  } catch (e: any) {
    res.status(500).json({ error: e?.message || "top10 audit error" });
  }
});

// ==================== RESEARCH NOTE ====================

app.get("/api/research", async (req, res) => {
  try {
    const sym = String(req.query.sym || "").toUpperCase();
    if (!sym || INDICES_SET.has(sym) || sym.startsWith("^")) {
      return res.json({ error: "indices have no company report" });
    }
    const fresh = String(req.query.fresh || "") === "1";
    res.json(await buildResearchReport(sym, fresh));
  } catch (e: any) {
    res.status(500).json({ error: e?.message || "research report error" });
  }
});

// ==================== STRATEGY & SWING LAB ====================

app.get("/api/lab/swing", async (_req, res) => {
  try {
    await ensureBooted();
    res.json(await getSwingSummary());
  } catch (e: any) {
    res.status(500).json({ error: e?.message || "swing lab error" });
  }
});

app.get("/api/lab/trades", async (req, res) => {
  try {
    const sym = String(req.query.sym || "NIFTY").toUpperCase();
    const tf = String(req.query.tf || "5m");
    const strat = req.query.strat ? String(req.query.strat) : null;
    const exit = req.query.exit ? String(req.query.exit) : null;
    if (!INDICES_SET.has(sym) && !sym.startsWith("^")) {
      return res.json(await getSwingTradesFor(sym, strat, exit));
    }
    return res.json(await getIntradayTradesFor(sym, tf, strat, exit));
  } catch (e: any) {
    res.status(500).json({ error: e?.message || "lab trades error" });
  }
});

app.get("/api/lab/summary", (_req, res) => {
  res.json(getLabSummaryPayload());
});

app.get("/api/lab/journal", (_req, res) => {
  res.json(getLabJournalPayload());
});

// ==================== SECTOR MAP ====================

app.get("/api/status", async (_req, res) => {
  await ensureBooted();
  res.json({
    ready: MARKET_STATE.ready,
    progress: MARKET_STATE.progress,
    time: MARKET_STATE.time,
    classified: STOCK_LIST.length,
    history: MARKET_STATE.daily.size,
  });
});

app.get("/api/horizon", async (req, res) => {
  try {
    await ensureBooted();
    const rng = String(req.query.range || "today");
    res.json(await getHorizonPayload(rng));
  } catch (e: any) {
    res.status(500).json({ error: e?.message || "horizon error" });
  }
});

app.get("/api/sector", async (req, res) => {
  try {
    await ensureBooted();
    const name = String(req.query.name || "Energy");
    const rng = String(req.query.range || "today");
    res.json(await getSectorPayload(name, rng));
  } catch (e: any) {
    res.status(500).json({ error: e?.message || "sector error" });
  }
});

app.get("/api/stock", async (req, res) => {
  try {
    await ensureBooted();
    const sym = String(req.query.sym || "RELIANCE");
    res.json(await getStockPayload(sym));
  } catch (e: any) {
    res.status(500).json({ error: e?.message || "stock error" });
  }
});

app.get("/api/search", (req, res) => {
  res.json(searchUniverse(String(req.query.q || "")));
});

app.get("/api/chart", async (req, res) => {
  try {
    const sym = String(req.query.sym || "RELIANCE").toUpperCase();
    const tf = String(req.query.tf || "5m");
    res.json(await fetchChartCandles(sym, tf));
  } catch (e: any) {
    res.status(500).json({ error: e?.message || "chart error" });
  }
});

app.get("/api/tick", (req, res) => {
  const syms = String(req.query.syms || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 150);
  res.json(getTickPayload(syms));
});

// ==================== STATIC DASHBOARD ====================

app.use(express.static(path.join(__dirname, "web")));

app.get("*", (_req, res) => {
  res.sendFile(path.join(__dirname, "web", "index.html"));
});

registerEodArchiveHook(archiveCurrentEodSession);
brokerManager.onProviderChange(() => {
  clearTop10AuditCache();
});
startMarketLoops();

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Market Lab running on http://0.0.0.0:${PORT}`);
});
