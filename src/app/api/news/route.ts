
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CACHE_DURATION = 5 * 60 * 1000;
const REFRESH_COOLDOWN = 15 * 1000;

type NewsArticle = {
  title?: string;
  description?: string | null;
  url?: string;
  source?: { name?: string };
  publishedAt?: string;
  urlToImage?: string | null;
};

type CachedNews = {
  totalResults: number;
  articles: NewsArticle[];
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

async function fetchNews(apiKey: string): Promise<CachedNews> {
  const response = await fetch(
    "https://newsapi.org/v2/everything?q=stock%20market%20OR%20finance%20OR%20cryptocurrency&language=en&sortBy=publishedAt&pageSize=30",
    {
      headers: {
        "X-Api-Key": apiKey,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    }
  );

  if (!response.ok) {
    throw new Error(`NewsAPI HTTP ${response.status}`);
  }

  const data = await response.json();

  if (data.status === "error") {
    throw new Error(data.message || "Failed to fetch financial news");
  }

  const rawArticles: NewsArticle[] = Array.isArray(data.articles)
    ? data.articles
    : [];

  const articles = rawArticles.filter(
    (article) =>
      typeof article?.title === "string" &&
      article.title.trim() !== "" &&
      article.title !== "[Removed]" &&
      isValidHttpUrl(article.url) &&
      article.url !== "https://removed.com"
  );

  return {
    totalResults: typeof data.totalResults === "number" ? data.totalResults : articles.length,
    articles,
  };
}

export async function GET(request: Request) {
  try {
    const apiKey = process.env.NEWS_API_KEY;

    if (!apiKey) {
      return NextResponse.json(
        { error: "NEWS_API_KEY is not configured" },
        { status: 500 }
      );
    }

    const { searchParams } = new URL(request.url);
    const forceRefresh = searchParams.get("refresh") === "1";
    const now = Date.now();
    const cacheAge = now - lastUpdated;

    if (
      cachedNews &&
      ((!forceRefresh && cacheAge < CACHE_DURATION) ||
        (forceRefresh && cacheAge < REFRESH_COOLDOWN))
    ) {
      return NextResponse.json({
        success: true,
        cached: true,
        totalResults: cachedNews.totalResults,
        articles: cachedNews.articles,
      });
    }

    if (!pendingRequest) {
      pendingRequest = fetchNews(apiKey);
    }

    try {
      const result = await pendingRequest;
      cachedNews = result;
      lastUpdated = Date.now();

      return NextResponse.json({
        success: true,
        cached: false,
        totalResults: result.totalResults,
        articles: result.articles,
      });
    } finally {
      pendingRequest = null;
    }
  } catch (error) {
    console.error("News API error:", error);

    if (cachedNews) {
      return NextResponse.json({
        success: true,
        cached: true,
        stale: true,
        totalResults: cachedNews.totalResults,
        articles: cachedNews.articles,
      });
    }

    return NextResponse.json(
      { error: "Failed to fetch financial news" },
      { status: 502 }
    );
  }
}
