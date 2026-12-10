"use client";

import GeminiSparkle from "@/components/GeminiSparkle";
import LoadingSkeleton from "@/components/LoadingSkeleton";
import MarkdownRenderer from "@/components/MarkdownRenderer";
import Image from "next/image";
import { memo, useMemo, useState } from "react";

export type NewsArticleItem = {
  title: string;
  description: string | null;
  url: string;
  source: { name: string };
  publishedAt: string;
  urlToImage: string | null;
  category?: "india" | "global";
};

type FinancialNewsSectionProps = {
  news: NewsArticleItem[];
  loading: boolean;
  error: string;
  onRefresh: () => void;
};

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

const INITIAL_NEWS_COUNT = 4;
const NEWS_PAGE_STEP = 8;

const NewsArticleCard = memo(function NewsArticleCard({
  article,
  analysis,
  analysisError,
  isAnalyzing,
  disableAnalyze,
  isBrokenImage,
  onBrokenImage,
  onAnalyze,
}: {
  article: NewsArticleItem;
  analysis?: string;
  analysisError?: string;
  isAnalyzing: boolean;
  disableAnalyze: boolean;
  isBrokenImage: boolean;
  onBrokenImage: (url: string) => void;
  onAnalyze: (article: NewsArticleItem) => void;
}) {
  const showImage =
    Boolean(article.urlToImage) &&
    isSafeHttpUrl(article.urlToImage as string) &&
    !isBrokenImage;
  const hasSafeArticleUrl = isSafeHttpUrl(article.url);

  return (
    <article
      style={{
        contentVisibility: "auto",
        containIntrinsicSize: "auto 380px",
      }}
      className="flex h-full flex-col rounded-xl border border-slate-800/90 bg-[var(--mtk-card)] p-5 transition-colors duration-150 hover:border-cyan-500/50"
    >
      {showImage && article.urlToImage && (
        <Image
          src={article.urlToImage}
          alt=""
          width={600}
          height={320}
          loading="lazy"
          decoding="async"
          unoptimized
          onError={() => onBrokenImage(article.url)}
          className="mb-4 h-40 w-full rounded-lg bg-slate-900/60 object-cover"
        />
      )}

      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-medium text-cyan-400">
          {article.source?.name || "Financial News"}
        </p>
        <span
          className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
            article.category === "india"
              ? "border border-amber-500/40 bg-amber-500/15 text-amber-300"
              : "border border-cyan-500/35 bg-cyan-500/10 text-cyan-300"
          }`}
        >
          {article.category === "india" ? "🇮🇳 India Markets" : "🌍 Global"}
        </span>
      </div>

      <h3 className="mb-2.5 font-semibold leading-6 text-white">
        {article.title}
      </h3>

      <p className="mb-4 flex-1 text-sm leading-6 text-slate-400">
        {article.description || "Read the full article for more details."}
      </p>

      <div className="flex items-center justify-between gap-3">
        <span className="text-xs text-slate-500">
          {article.publishedAt
            ? new Date(article.publishedAt).toLocaleDateString()
            : ""}
        </span>

        {hasSafeArticleUrl && (
          <a
            href={article.url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm font-semibold text-cyan-400 hover:underline"
          >
            Read More →
          </a>
        )}
      </div>

      <button
        type="button"
        onClick={() => onAnalyze(article)}
        disabled={disableAnalyze}
        className="mt-4 flex w-full items-center justify-center gap-2 rounded-lg border border-blue-500/45 bg-gradient-to-r from-[#0b1324] via-[#0e1a32] to-[#13142c] px-4 py-2.5 text-sm font-semibold text-cyan-200 transition hover:border-cyan-400/75 hover:brightness-110 disabled:opacity-50"
      >
        <GeminiSparkle className="h-4 w-4" />
        <span>
          {isAnalyzing ? "Analysing with Gemini..." : "Analyze with AI"}
        </span>
      </button>

      {analysis && (
        <div className="mt-4 rounded-xl border border-blue-500/40 bg-[var(--mtk-inset)] p-4 text-sm text-slate-200">
          <p className="mb-2 flex items-center gap-2 font-semibold">
            <GeminiSparkle className="h-4 w-4" />
            <span className="bg-gradient-to-r from-sky-400 via-blue-400 to-purple-400 bg-clip-text text-transparent">
              GEMINI AI ANALYSIS
            </span>
          </p>
          <MarkdownRenderer content={analysis} />
        </div>
      )}

      {analysisError && (
        <p className="mt-3 text-sm text-red-400">{analysisError}</p>
      )}
    </article>
  );
});

export default memo(function FinancialNewsSection({
  news,
  loading,
  error,
  onRefresh,
}: FinancialNewsSectionProps) {
  const [newsSearch, setNewsSearch] = useState("");
  const [newsCategory, setNewsCategory] = useState<"all" | "india" | "global">(
    "all"
  );
  const [visibleCount, setVisibleCount] = useState(INITIAL_NEWS_COUNT);
  const [newsAnalyses, setNewsAnalyses] = useState<Record<string, string>>({});
  const [analyzingNews, setAnalyzingNews] = useState("");
  const [newsAnalysisErrors, setNewsAnalysisErrors] = useState<
    Record<string, string>
  >({});
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});

  const { indiaNewsCount, globalNewsCount } = useMemo(() => {
    let india = 0;
    let global = 0;
    for (const article of news) {
      if (article.category === "india") india++;
      else global++;
    }
    return { indiaNewsCount: india, globalNewsCount: global };
  }, [news]);

  const filteredNews = useMemo(() => {
    const q = newsSearch.trim().toLowerCase();
    return news.filter((article) => {
      if (newsCategory === "india" && article.category !== "india") {
        return false;
      }
      if (newsCategory === "global" && article.category === "india") {
        return false;
      }
      if (!q) return true;
      return (
        article.title.toLowerCase().includes(q) ||
        (article.description || "").toLowerCase().includes(q) ||
        (article.source?.name || "").toLowerCase().includes(q)
      );
    });
  }, [news, newsCategory, newsSearch]);

  const displayedNews = useMemo(() => {
    if (newsSearch.trim()) {
      return filteredNews.slice(0, 16);
    }
    return filteredNews.slice(0, visibleCount);
  }, [filteredNews, newsSearch, visibleCount]);

  async function handleAnalyzeNews(article: NewsArticleItem) {
    if (analyzingNews) return;

    const articleKey = article.url;
    setAnalyzingNews(articleKey);
    setNewsAnalysisErrors((prev) => {
      const next = { ...prev };
      delete next[articleKey];
      return next;
    });

    try {
      const response = await fetch("/api/news/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: article.title,
          description: article.description || "",
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "News analysis failed");
      }

      setNewsAnalyses((prev) => ({
        ...prev,
        [articleKey]: data.analysis,
      }));
    } catch (err) {
      setNewsAnalysisErrors((prev) => ({
        ...prev,
        [articleKey]:
          err instanceof Error ? err.message : "Unable to analyze news",
      }));
    } finally {
      setAnalyzingNews("");
    }
  }

  function handleBrokenImage(url: string) {
    setBrokenImages((prev) => (prev[url] ? prev : { ...prev, [url]: true }));
  }

  const remaining = Math.max(0, filteredNews.length - displayedNews.length);

  return (
    <section id="news" className="mb-12 scroll-mt-24">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="mb-1 text-sm font-semibold tracking-widest text-cyan-400">
            MARKET UPDATES
          </p>

          <h2 className="text-2xl font-semibold">
            Top Trending Financial News
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg border border-slate-700 bg-[var(--mtk-inset)] p-1">
            {(
              [
                { id: "all", label: `All (${news.length})` },
                { id: "india", label: `🇮🇳 India (${indiaNewsCount})` },
                { id: "global", label: `🌍 Global (${globalNewsCount})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setNewsCategory(tab.id);
                  setVisibleCount(INITIAL_NEWS_COUNT);
                }}
                className={`rounded-md px-2.5 py-1 text-xs font-semibold transition ${
                  newsCategory === tab.id
                    ? tab.id === "india"
                      ? "bg-amber-400 text-slate-950"
                      : "bg-cyan-400 text-slate-950"
                    : "text-slate-300 hover:text-white"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <label htmlFor="news-search" className="sr-only">
            Filter financial news
          </label>
          <input
            id="news-search"
            type="search"
            value={newsSearch}
            onChange={(e) => setNewsSearch(e.target.value)}
            placeholder="Filter news..."
            className="rounded-lg border border-slate-700 bg-[var(--mtk-card)] px-3 py-2 text-sm text-white placeholder-slate-400 outline-none transition focus:border-cyan-400"
          />

          <button
            type="button"
            onClick={() => {
              setVisibleCount(INITIAL_NEWS_COUNT);
              onRefresh();
            }}
            disabled={loading}
            className="rounded-lg border border-cyan-500/45 bg-[var(--mtk-inset)] px-4 py-2 text-sm font-semibold text-cyan-300 transition hover:border-cyan-400 hover:bg-[var(--mtk-active)] disabled:opacity-50"
          >
            {loading ? "Refreshing..." : "Refresh News"}
          </button>
        </div>
      </div>

      {loading && <LoadingSkeleton type="news" count={4} />}

      {error && <p className="text-red-400">{error}</p>}

      {!loading && !error && filteredNews.length === 0 && (
        <p className="text-slate-400">
          {newsSearch.trim()
            ? `No news matching "${newsSearch.trim()}".`
            : "No news articles available right now."}
        </p>
      )}

      {!loading && displayedNews.length > 0 && (
        <div className="mx-auto grid w-full max-w-4xl grid-cols-1 justify-center gap-5 sm:grid-cols-2">
          {displayedNews.map((article) => (
            <NewsArticleCard
              key={article.url}
              article={article}
              analysis={newsAnalyses[article.url]}
              analysisError={newsAnalysisErrors[article.url]}
              isAnalyzing={analyzingNews === article.url}
              disableAnalyze={analyzingNews !== ""}
              isBrokenImage={Boolean(brokenImages[article.url])}
              onBrokenImage={handleBrokenImage}
              onAnalyze={handleAnalyzeNews}
            />
          ))}
        </div>
      )}

      {!loading && filteredNews.length > INITIAL_NEWS_COUNT && !newsSearch.trim() && (
        <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
          {remaining > 0 && (
            <button
              type="button"
              onClick={() =>
                setVisibleCount((prev) => prev + NEWS_PAGE_STEP)
              }
              className="rounded-lg border border-cyan-500 px-7 py-2.5 text-sm font-semibold text-cyan-400 transition hover:bg-cyan-400 hover:text-slate-950"
            >
              Load More News ({Math.min(NEWS_PAGE_STEP, remaining)} more) ↓
            </button>
          )}
          {visibleCount > INITIAL_NEWS_COUNT && (
            <button
              type="button"
              onClick={() => setVisibleCount(INITIAL_NEWS_COUNT)}
              className="rounded-lg border border-slate-700 px-5 py-2.5 text-sm font-semibold text-slate-300 transition hover:border-slate-500 hover:text-white"
            >
              Show Less ↑
            </button>
          )}
        </div>
      )}
    </section>
  );
});
