"use client";

import { motion } from "framer-motion";

type LoadingSkeletonProps = {
  type?: "market" | "news";
  count?: number;
};

export default function LoadingSkeleton({
  type = "market",
  count = 4,
}: LoadingSkeletonProps) {
  return (
    <div
      className={
        type === "news"
          ? "mx-auto grid w-full max-w-4xl grid-cols-1 gap-5 sm:grid-cols-2"
          : "grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
      }
    >
      {Array.from({ length: count }).map((_, index) => (
        <motion.div
          key={index}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.3, delay: index * 0.08 }}
          className="animate-pulse overflow-hidden rounded-xl border border-slate-800/90 bg-[var(--mtk-card)] p-5"
        >
          {type === "news" ? (
            <>
              <div className="mb-4 h-40 rounded-lg bg-slate-700/50" />
              <div className="mb-3 h-3 w-1/3 rounded bg-slate-700/60" />
              <div className="mb-2 h-5 w-full rounded bg-slate-700/60" />
              <div className="mb-2 h-5 w-4/5 rounded bg-slate-700/60" />
              <div className="mt-5 h-3 w-full rounded bg-slate-700/40" />
              <div className="mt-2 h-3 w-3/4 rounded bg-slate-700/40" />
              <div className="mt-6 h-10 rounded-lg bg-slate-700/50" />
            </>
          ) : (
            <>
              <div className="mb-4 h-3 w-1/4 rounded bg-slate-700/60" />
              <div className="mb-5 h-5 w-2/3 rounded bg-slate-700/60" />
              <div className="mb-4 h-8 w-3/4 rounded bg-slate-700/60" />
              <div className="h-3 w-1/2 rounded bg-slate-700/40" />
              <div className="mt-5 h-3 w-2/3 rounded bg-slate-700/40" />
            </>
          )}
        </motion.div>
      ))}
    </div>
  );
}