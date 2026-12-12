
import { SECURITY_RATE_LIMIT_POLICIES } from "@/lib/security/rateLimit";
import {
  applyRateLimitHeaders,
  buildSanitizedErrorResponse,
  checkAdminAuth,
  guardEndpointRateLimit,
} from "@/lib/security/routeGuard";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CACHE_DURATION = 5 * 60 * 1000;

type NewsArticle = {
  title: string;
  description: string | null;
  url: string;
  source: { name: string };
  publishedAt: string;
  urlToImage: string | null;
  category: "india" | "global";
};

type CachedNews = {
  totalResults: number;
  articles: NewsArticle[];
  provider: string;
};

type FinnhubNewsItem = {
  headline?: string;
  summary?: string;
  url?: string;
  source?: string;
  datetime?: number;
  image?: string;
};

let cachedNews: CachedNews | null = null;
let lastUpdated = 0;
let pendingRequest: Promise<CachedNews> | null = null;

function isValidHttpUrl(url: unknown): url is string {
  if (typeof url !== "string") return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

const EXCLUDED_NEWS_REGEX =
  /\b(israel|israeli|israelis|tel\s*aviv|jerusalem\s*post|times\s*of\s*israel|haaretz|calcalist|ynet|globes\.co\.il|i24news)\b/i;

function isAllowedNewsArticle(article: NewsArticle): boolean {
  try {
    const host = new URL(article.url).hostname.toLowerCase();
    if (host === "il" || host.endsWith(".il")) return false;
  } catch {
    return false;
  }
  if (EXCLUDED_NEWS_REGEX.test(article.title)) return false;
  if (article.description && EXCLUDED_NEWS_REGEX.test(article.description)) {
    return false;
  }
  if (EXCLUDED_NEWS_REGEX.test(article.source?.name || "")) return false;
  if (EXCLUDED_NEWS_REGEX.test(article.url)) return false;
  return true;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .trim();
}

function stripHtml(input: string): string {
  return decodeHtmlEntities(input)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractTag(block: string, tag: string): string {
  const match = new RegExp(
    `<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`,
    "i"
  ).exec(block);
  return match ? match[1] : "";
}

function extractAttr(block: string, tag: string, attr: string): string {
  const match = new RegExp(
    `<${tag}[^>]*\\s${attr}=["']([^"']+)["'][^>]*>`,
    "i"
  ).exec(block);
  return match ? match[1] : "";
}

async function fetchFinnhubNews(apiKey: string): Promise<CachedNews> {
  const response = await fetch(
    `https://finnhub.io/api/v1/news?category=general&token=${encodeURIComponent(apiKey)}`,
    {
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    }
  );

  if (!response.ok) {
    throw new Error(`Finnhub HTTP ${response.status}`);
  }

  const raw = (await response.json()) as FinnhubNewsItem[];
  if (!Array.isArray(raw)) {
    throw new Error("Invalid Finnhub news response");
  }

  const articles: NewsArticle[] = raw
    .filter(
      (item) =>
        typeof item.headline === "string" &&
        item.headline.trim() !== "" &&
        isValidHttpUrl(item.url)
    )
    .slice(0, 30)
    .map((item) => ({
      title: item.headline!.trim(),
      description:
        typeof item.summary === "string" && item.summary.trim()
          ? item.summary.trim()
          : null,
      url: item.url!,
      source: { name: item.source?.trim() || "Finnhub" },
      publishedAt:
        typeof item.datetime === "number"
          ? new Date(item.datetime * 1000).toISOString()
          : new Date().toISOString(),
      urlToImage: isValidHttpUrl(item.image) ? item.image : null,
      category: "global" as const,
    }));

  if (articles.length === 0) {
    throw new Error("Finnhub returned 0 articles");
  }

  return {
    totalResults: articles.length,
    articles,
    provider: "Finnhub",
  };
}

async function fetchNewsApi(apiKey: string, page = 1): Promise<CachedNews> {
  const safePage = Math.max(1, Math.min(3, page));
  const response = await fetch(
    `https://newsapi.org/v2/everything?q=stock%20market%20OR%20finance%20OR%20cryptocurrency&language=en&sortBy=publishedAt&pageSize=30&page=${safePage}`,
    {
      headers: {
        "X-Api-Key": apiKey,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    }
  );

  if (!response.ok) {
    throw new Error(`NewsAPI HTTP ${response.status}`);
  }

  const data = await response.json();

  if (data.status === "error") {
    throw new Error(data.message || "Failed to fetch financial news");
  }

  const rawArticles = Array.isArray(data.articles) ? data.articles : [];

  const articles: NewsArticle[] = rawArticles
    .filter(
      (article: Record<string, unknown>) =>
        typeof article?.title === "string" &&
        article.title.trim() !== "" &&
        article.title !== "[Removed]" &&
        isValidHttpUrl(article.url) &&
        article.url !== "https://removed.com"
    )
    .map((article: Record<string, unknown>) => ({
      title: String(article.title).trim(),
      description:
        typeof article.description === "string" ? article.description : null,
      url: String(article.url),
      source: {
        name:
          typeof article.source === "object" &&
          article.source !== null &&
          typeof (article.source as { name?: unknown }).name === "string"
            ? (article.source as { name: string }).name
            : "Financial News",
      },
      publishedAt:
        typeof article.publishedAt === "string"
          ? article.publishedAt
          : new Date().toISOString(),
      urlToImage: isValidHttpUrl(article.urlToImage)
        ? article.urlToImage
        : null,
      category: "global" as const,
    }));

  if (articles.length === 0) {
    throw new Error("NewsAPI returned 0 articles");
  }

  return {
    totalResults:
      typeof data.totalResults === "number"
        ? data.totalResults
        : articles.length,
    articles,
    provider: "NewsAPI",
  };
}

function parseRssFeed(
  xml: string,
  defaultSource: string,
  category: "india" | "global"
): NewsArticle[] {
  const items = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || [];
  const results: NewsArticle[] = [];

  for (const item of items) {
    const rawTitle = stripHtml(extractTag(item, "title"));
    const rawLink = decodeHtmlEntities(extractTag(item, "link"));
    const rawDesc = stripHtml(extractTag(item, "description"));
    const rawPubDate = decodeHtmlEntities(extractTag(item, "pubDate"));
    const rawSource = stripHtml(extractTag(item, "source"));
    const mediaImage =
      extractAttr(item, "media:content", "url") ||
      extractAttr(item, "media:thumbnail", "url") ||
      extractAttr(item, "enclosure", "url");

    if (!rawTitle || !isValidHttpUrl(rawLink)) continue;

    const sourceName = rawSource || defaultSource;
    const cleanTitle =
      rawSource && rawTitle.endsWith(` - ${rawSource}`)
        ? rawTitle.slice(0, -(` - ${rawSource}`).length).trim()
        : rawTitle;

    // Google News descriptions repeat the headline + source; omit redundant text.
    const description =
      rawDesc && rawDesc !== rawTitle && rawDesc !== `${cleanTitle} ${sourceName}`
        ? rawDesc
        : null;

    const parsedDate = rawPubDate ? new Date(rawPubDate) : new Date();
    const publishedAt = Number.isNaN(parsedDate.getTime())
      ? new Date().toISOString()
      : parsedDate.toISOString();

    results.push({
      title: cleanTitle,
      description,
      url: rawLink,
      source: { name: sourceName },
      publishedAt,
      urlToImage: isValidHttpUrl(mediaImage) ? mediaImage : null,
      category,
    });
  }

  return results;
}

async function fetchIndiaRssNews(): Promise<NewsArticle[]> {
  const indiaFeeds = [
    {
      url: "https://economictimes.indiatimes.com/markets/rssfeeds/1977021501.cms",
      source: "Economic Times Markets",
    },
    {
      url: "https://www.livemint.com/rss/markets",
      source: "Mint Markets",
    },
    {
      url: "https://news.google.com/rss/search?q=NIFTY+50+OR+Sensex+OR+NSE+OR+SEBI+OR+RBI+OR+Indian+IPO&hl=en-IN&gl=IN&ceid=IN:en",
      source: "India Markets",
    },
    {
      url: "https://news.google.com/rss/search?q=India+stocks+OR+BSE+OR+quarterly+earnings+OR+Reliance+OR+TCS+OR+HDFC&hl=en-IN&gl=IN&ceid=IN:en",
      source: "India Equities",
    },
  ];

  const feedResults = await Promise.allSettled(
    indiaFeeds.map(async (feed) => {
      const response = await fetch(feed.url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; MARKTICKR/1.0)",
        },
        cache: "no-store",
        signal: AbortSignal.timeout(4500),
      });

      if (!response.ok) {
        throw new Error(`India RSS HTTP ${response.status}`);
      }

      const xml = await response.text();
      return parseRssFeed(xml, feed.source, "india");
    })
  );

  const seenUrls = new Set<string>();
  const combined: NewsArticle[] = [];

  for (const res of feedResults) {
    if (res.status !== "fulfilled") continue;
    for (const article of res.value) {
      if (!seenUrls.has(article.url)) {
        seenUrls.add(article.url);
        combined.push(article);
      }
    }
  }

  combined.sort(
    (a, b) =>
      new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime()
  );

  return combined.slice(0, 32);
}

async function fetchRssNews(): Promise<CachedNews> {
  const feeds = [
    {
      url: "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=10000664",
      source: "CNBC",
    },
    {
      url: "https://news.google.com/rss/search?q=stock+market+OR+finance+OR+crypto&hl=en-US&gl=US&ceid=US:en",
      source: "Financial News",
    },
    {
      url: "https://news.google.com/rss/search?q=Wall+Street+OR+Federal+Reserve+OR+NASDAQ+earnings&hl=en-US&gl=US&ceid=US:en",
      source: "Wall Street",
    },
  ];

  const feedResults = await Promise.allSettled(
    feeds.map(async (feed) => {
      const response = await fetch(feed.url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; MARKTICKR/1.0)",
        },
        cache: "no-store",
        signal: AbortSignal.timeout(4500),
      });

      if (!response.ok) {
        throw new Error(`RSS HTTP ${response.status}`);
      }

      const xml = await response.text();
      return parseRssFeed(xml, feed.source, "global");
    })
  );

  const seenUrls = new Set<string>();
  const combined: NewsArticle[] = [];

  for (const res of feedResults) {
    if (res.status !== "fulfilled") continue;
    for (const article of res.value) {
      if (!seenUrls.has(article.url)) {
        seenUrls.add(article.url);
        combined.push(article);
      }
    }
  }

  combined.sort(
    (a, b) =>
      new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime()
  );

  const articles = combined.slice(0, 32);

  if (articles.length === 0) {
    throw new Error("Unable to fetch financial news from RSS feeds");
  }

  return {
    totalResults: articles.length,
    articles,
    provider: "RSS",
  };
}

function rotateArray<T>(arr: T[], shift: number): T[] {
  if (arr.length <= 1 || shift <= 0) return arr;
  const offset = shift % arr.length;
  if (offset === 0) return arr;
  return [...arr.slice(offset), ...arr.slice(0, offset)];
}

async function fetchGlobalNewsWithFallback(newsApiPage = 1): Promise<CachedNews> {
  const finnhubKey = process.env.FINNHUB_API_KEY;
  if (finnhubKey) {
    try {
      return await fetchFinnhubNews(finnhubKey);
    } catch (error) {
      console.warn("Finnhub news failed, falling back:", error);
    }
  }

  const newsApiKey = process.env.NEWS_API_KEY;
  if (newsApiKey) {
    try {
      return await fetchNewsApi(newsApiKey, newsApiPage);
    } catch (error) {
      console.warn("NewsAPI failed, falling back to RSS:", error);
    }
  }

  return await fetchRssNews();
}

async function fetchNewsWithFallback(batch = 0): Promise<CachedNews> {
  const newsApiPage = batch > 0 ? ((batch - 1) % 3) + 1 : 1;
  const [globalRes, indiaRes] = await Promise.allSettled([
    fetchGlobalNewsWithFallback(newsApiPage),
    fetchIndiaRssNews(),
  ]);

  const rawGlobal =
    globalRes.status === "fulfilled" ? globalRes.value.articles : [];
  const rawIndia = indiaRes.status === "fulfilled" ? indiaRes.value : [];

  if (rawGlobal.length === 0 && rawIndia.length === 0) {
    throw new Error("Unable to fetch global or Indian financial news");
  }

  const globalArticles = batch > 0 ? rotateArray(rawGlobal, batch * 3) : rawGlobal;
  const indiaArticles = batch > 0 ? rotateArray(rawIndia, batch * 3) : rawIndia;

  // Interleave recent global & India stories so both regions appear immediately
  const seenUrls = new Set<string>();
  const merged: NewsArticle[] = [];
  const maxLen = Math.max(globalArticles.length, indiaArticles.length);

  for (let i = 0; i < maxLen; i++) {
    const g = globalArticles[i];
    if (g && !seenUrls.has(g.url) && isAllowedNewsArticle(g)) {
      seenUrls.add(g.url);
      merged.push(g);
    }
    const ind = indiaArticles[i];
    if (ind && !seenUrls.has(ind.url) && isAllowedNewsArticle(ind)) {
      seenUrls.add(ind.url);
      merged.push(ind);
    }
  }

  const baseProvider =
    globalRes.status === "fulfilled" ? globalRes.value.provider : "RSS";
  const provider =
    indiaArticles.length > 0 ? `${baseProvider} + India Markets` : baseProvider;

  return {
    totalResults: merged.length,
    articles: merged.slice(0, 60),
    provider,
  };
}

export async function GET(request: Request) {
  let rlHeaders: HeadersInit | undefined;
  try {
    const { searchParams } = new URL(request.url);
    const forceRefresh = searchParams.get("refresh") === "1";
    const batchParam = Number(searchParams.get("batch") || "0");
    const batch = Number.isFinite(batchParam) && batchParam > 0 ? Math.floor(batchParam) : 0;

    const isAdmin = forceRefresh && checkAdminAuth(request).authenticated;
    const rl = await guardEndpointRateLimit(request, {
      rules:
        forceRefresh && !isAdmin
          ? SECURITY_RATE_LIMIT_POLICIES.refreshNews
          : SECURITY_RATE_LIMIT_POLICIES.marketPublic,
      customMessage: forceRefresh
        ? "News refresh rate limit exceeded. Please retry shortly."
        : "News feed rate limit exceeded. Please retry shortly.",
    });
    if (!rl.ok) return rl.response;
    rlHeaders = rl.headers;

    const now = Date.now();
    const cacheAge = now - lastUpdated;

    if (!forceRefresh && cachedNews && cacheAge < CACHE_DURATION) {
      return applyRateLimitHeaders(
        NextResponse.json(
          {
            success: true,
            cached: true,
            provider: cachedNews.provider,
            totalResults: cachedNews.totalResults,
            articles: cachedNews.articles,
          },
          {
            headers: {
              "Cache-Control": "public, s-maxage=120, stale-while-revalidate=300",
            },
          }
        ),
        rl.headers
      );
    }

    if (forceRefresh || !pendingRequest) {
      pendingRequest = fetchNewsWithFallback(batch);
    }

    try {
      const result = await pendingRequest;
      cachedNews = result;
      lastUpdated = Date.now();

      return applyRateLimitHeaders(
        NextResponse.json(
          {
            success: true,
            cached: false,
            provider: result.provider,
            totalResults: result.totalResults,
            articles: result.articles,
          },
          {
            headers: forceRefresh
              ? { "Cache-Control": "no-store" }
              : { "Cache-Control": "public, s-maxage=120, stale-while-revalidate=300" },
          }
        ),
        rl.headers
      );
    } finally {
      pendingRequest = null;
    }
  } catch (error) {
    if (cachedNews) {
      const res = NextResponse.json({
        success: true,
        cached: true,
        stale: true,
        provider: cachedNews.provider,
        totalResults: cachedNews.totalResults,
        articles: cachedNews.articles,
      });
      return rlHeaders ? applyRateLimitHeaders(res, rlHeaders) : res;
    }

    return buildSanitizedErrorResponse(error, {
      fallbackMessage: "Failed to fetch financial news.",
      status: 502,
      headers: rlHeaders,
      logEvent: "api.news.error",
    });
  }
}
