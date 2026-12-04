import express from "express";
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
import { STOCK_LIST } from "./src/universe.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const INDICES_SET = new Set(["NIFTY", "BANKNIFTY", "SENSEX", "FINNIFTY", "MIDCPNIFTY"]);

const app = express();

app.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

// Ensure live data has completed its initial quick Yahoo Spark fetch before serving empty snapshots
async function ensureBooted() {
  if (!MARKET_STATE.ready) {
    await refreshLiveSpark(true);
  }
}

// ==================== SMART MONEY ====================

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

app.get("/api/sm/chart", async (req, res) => {
  try {
    const sym = String(req.query.sym || "NIFTY").toUpperCase();
    const tf = String(req.query.tf || "5m");
    const data = await fetchChartCandles(sym, tf);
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

startMarketLoops();

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Market Lab running on http://0.0.0.0:${PORT}`);
});
