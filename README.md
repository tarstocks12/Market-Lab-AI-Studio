# Market Lab

An interactive NSE market dashboard migrated to Node.js + TypeScript (Express), featuring live Smart Money intraday displacement and structure, the Sector Map relative rotation view, interactive Lightweight Charts with Smart Money Concepts overlays, plain-language company research notes, and the Swing Lab VCP backtest & radar.

> **Educational software, not investment advice.** Patterns, backtests, and research notes are produced by fixed rules from public data and may be delayed or approximate. You are responsible for every trade you take.

## Features
- **Smart Money:** Intraday move since open for 140+ NSE F&O stocks and NIFTY, BANKNIFTY, SENSEX; displacement waterfall, live tiles, sector chips, and Smart Money structure (BOS/CHoCH, Order Blocks, Fair Value Gaps, Liquidity sweeps).
- **Sector Map:** 20 NSE sectors ranked against Nifty 50 across Today, 1 week, 1 month, and 3 months, with intraday replay, sector drilldown, stock peers, and Google News RSS catalyst pins.
- **Charts & Research Notes:** 1m to Daily candles with toggleable Order Blocks, FVGs, Structure, Liquidity, VWAP, and Strategy Trade overlays, plus an automated 7-pillar research note and SWOT summary under every stock chart.
- **Swing Lab:** VCP tightening breakout backtest equity curves, Nifty 200-DMA market regime filter, live forming/triggered/open radar, stock profile breakdown, and strategy leaderboard.

## Running Locally

```bash
npm install
npm run dev
```

The server listens on `http://0.0.0.0:3000`.

## License
MIT. See [LICENSE](LICENSE).
