"use client";

import { motion, useReducedMotion } from "framer-motion";
import { useId } from "react";

type MarktickrLogoProps = {
  size?: "sm" | "md";
  showTagline?: boolean;
};

export default function MarktickrLogo({
  size = "md",
  showTagline = false,
}: MarktickrLogoProps) {
  const uid = useId();
  const reduceMotion = useReducedMotion();
  const rimId = `prism-rim-${uid}`;
  const accentId = `prism-accent-${uid}`;
  const iconSize = size === "sm" ? "h-8 w-8" : "h-10 w-10";

  return (
    <span className="inline-flex items-center gap-3 select-none">
      <motion.span
        whileHover={reduceMotion ? undefined : { scale: 1.06 }}
        transition={{ duration: 0.2 }}
        className={`relative inline-flex ${iconSize} items-center justify-center`}
        style={{
          filter:
            "drop-shadow(0 0 8px rgba(34, 211, 238, 0.45)) drop-shadow(0 0 16px rgba(168, 85, 247, 0.28))",
        }}
      >
        <svg
          viewBox="0 0 64 64"
          fill="none"
          aria-hidden="true"
          className="h-full w-full"
        >
          <defs>
            <linearGradient
              id={rimId}
              x1="6"
              y1="8"
              x2="58"
              y2="56"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="#22d3ee" />
              <stop offset="50%" stopColor="#a855f7" />
              <stop offset="100%" stopColor="#fbbf24" />
            </linearGradient>
            <linearGradient
              id={accentId}
              x1="34"
              y1="22"
              x2="50"
              y2="43"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="#38bdf8" />
              <stop offset="100%" stopColor="#fbbf24" />
            </linearGradient>
          </defs>

          {/* Outer dark obsidian rounded hexagon */}
          <path
            d="M32 4.5L55.5 18V46L32 59.5L8.5 46V18L32 4.5Z"
            fill="#091322"
            stroke={`url(#${rimId})`}
            strokeWidth="2.8"
            strokeLinejoin="round"
          />

          {/* Subtle inner bevel */}
          <path
            d="M32 9.2L51.4 20.4V43.6L32 54.8L12.6 43.6V20.4L32 9.2Z"
            stroke="rgba(255,255,255,0.08)"
            strokeWidth="1"
            strokeLinejoin="round"
          />

          {/* Bold geometric M */}
          <path
            d="M17.5 40.5V23.5H22.2L27.5 32.1L32.8 23.5H37.5V40.5H33.2V30.6L27.5 39.2L21.8 30.6V40.5H17.5Z"
            fill="#FFFFFF"
          />

          {/* Interlocking T + upward candlestick tick */}
          <path
            d="M35.5 23.5H47.5V27.6H43.6V40.5H39.4V27.6H35.5V23.5Z"
            fill={`url(#${accentId})`}
          />
          <rect
            x="40.8"
            y="19.5"
            width="1.4"
            height="4"
            rx="0.7"
            fill="#38bdf8"
          />
          <rect
            x="40.8"
            y="40.5"
            width="1.4"
            height="3.5"
            rx="0.7"
            fill="#fbbf24"
          />
        </svg>
      </motion.span>

      <span className="flex flex-col leading-none">
        <span
          className={`font-bold tracking-wider ${
            size === "sm" ? "text-lg" : "text-xl sm:text-2xl"
          }`}
        >
          <span className="text-white">MARK</span>
          <span className="bg-gradient-to-r from-cyan-300 via-sky-400 to-blue-400 bg-clip-text text-transparent">
            TICKR
          </span>
        </span>
        {showTagline && (
          <span className="mt-1 text-[10px] font-medium tracking-[0.22em] text-slate-400">
            FINANCIAL INTELLIGENCE
          </span>
        )}
      </span>
    </span>
  );
}
