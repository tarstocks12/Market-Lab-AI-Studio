export interface NewsItem {
  title: string;
  source: string;
  link: string;
  time: string; // ISO string
  tag: "RESULTS" | "POLICY" | "NEWS";
  sector?: string;
  since?: number | null;
}

const CACHE = new Map<string, { ts: number; items: NewsItem[] }>();
const TTL_MS = 15 * 60 * 1000;

const RESULTS_RE = /\b(q[1-4]|quarter|results|earnings|profit|pat|ebitda|revenue|margin|dividend|fy2[4-7])\b/i;
const POLICY_RE = /\b(rbi|sebi|govt|government|ministry|budget|tariff|gst|tax|policy|cabinet|regulatory|pli|duty|rate cut|repo|fdi)\b/i;

function tagOf(title: string): "RESULTS" | "POLICY" | "NEWS" {
  if (RESULTS_RE.test(title)) return "RESULTS";
  if (POLICY_RE.test(title)) return "POLICY";
  return "NEWS";
}

function decodeXml(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function parseRss(xml: string, sector?: string): NewsItem[] {
  const items: NewsItem[] = [];
  const itemMatches = xml.match(/<item>[\s\S]*?<\/item>/g) || [];
  for (const raw of itemMatches.slice(0, 12)) {
    const tMatch = raw.match(/<title>([\s\S]*?)<\/title>/);
    const lMatch = raw.match(/<link>([\s\S]*?)<\/link>/);
    const dMatch = raw.match(/<pubDate>([\s\S]*?)<\/pubDate>/);
    const sMatch = raw.match(/<source[^>]*>([\s\S]*?)<\/source>/);
    if (!tMatch) continue;
    let title = decodeXml(tMatch[1]);
    let source = sMatch ? decodeXml(sMatch[1]) : "News";
    const dashIdx = title.lastIndexOf(" - ");
    if (dashIdx > 20) {
      if (!sMatch) source = title.slice(dashIdx + 3).trim();
      title = title.slice(0, dashIdx).trim();
    }
    const pub = dMatch ? new Date(dMatch[1]) : new Date();
    const iso = isNaN(pub.getTime()) ? new Date().toISOString() : pub.toISOString();
    items.push({
      title,
      source,
      link: lMatch ? decodeXml(lMatch[1]) : "https://news.google.com",
      time: iso,
      tag: tagOf(title),
      ...(sector ? { sector } : {}),
    });
  }
  return items;
}

async function fetchRss(query: string, sector?: string): Promise<NewsItem[]> {
  const key = `${query}|${sector || ""}`;
  const hit = CACHE.get(key);
  if (hit && Date.now() - hit.ts < TTL_MS) return hit.items;
  try {
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-IN&gl=IN&ceid=IN:en`;
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; MarketLab/1.0)" },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const xml = await res.text();
    const items = parseRss(xml, sector);
    CACHE.set(key, { ts: Date.now(), items });
    return items;
  } catch {
    return hit ? hit.items : [];
  }
}

export async function getMarketNews(): Promise<NewsItem[]> {
  return fetchRss("NIFTY 50 NSE India stock market when:15d");
}

export async function getSectorNews(sectorName: string): Promise<NewsItem[]> {
  const qMap: Record<string, string> = {
    Energy: "NSE India oil gas power energy stocks when:30d",
    IT: "NSE India IT software stocks TCS Infosys when:30d",
    Bank: "NSE India Nifty Bank HDFC ICICI RBI when:30d",
    "PSU Bank": "NSE India PSU bank stocks SBI when:30d",
    Pharma: "NSE India pharma stocks USFDA when:30d",
    Auto: "NSE India auto stocks sales Maruti Tata Motors when:30d",
    Metal: "NSE India metal steel aluminium stocks when:30d",
    Defence: "NSE India defence stocks HAL BEL orders when:30d",
    FMCG: "NSE India FMCG stocks HUL ITC when:30d",
    Realty: "NSE India real estate realty stocks DLF when:30d",
  };
  const q = qMap[sectorName] || `NSE India ${sectorName} sector stocks when:30d`;
  return fetchRss(q, sectorName);
}

export async function getStockNews(sym: string, companyName?: string): Promise<NewsItem[]> {
  const q = companyName
    ? `"${companyName.replace(/ Ltd\.?$/i, "")}" OR ${sym} NSE stock when:60d`
    : `${sym} NSE stock India when:60d`;
  return fetchRss(q);
}
