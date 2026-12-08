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
  const glowId = `prism-glow-${uid}`;
  const candleId = `candle-glow-${uid}`;
  const iconSize = size === "sm" ? "h-9 w-9" : "h-11 w-11";

  return (
    <span className="inline-flex items-center gap-3 select-none">
      <motion.span
        animate={
          reduceMotion
            ? undefined
            : {
                filter: [
                  "drop-shadow(0 0 8px rgba(34, 211, 238, 0.72)) drop-shadow(0 0 18px rgba(168, 85, 247, 0.52))",
                  "drop-shadow(0 0 12px rgba(251, 191, 36, 0.72)) drop-shadow(0 0 22px rgba(34, 211, 238, 0.58))",
                  "drop-shadow(0 0 8px rgba(34, 211, 238, 0.72)) drop-shadow(0 0 18px rgba(168, 85, 247, 0.52))",
                ],
              }
        }
        transition={{ duration: 3.6, repeat: Infinity, ease: "easeInOut" }}
        whileHover={reduceMotion ? undefined : { scale: 1.07 }}
        className={`relative inline-flex ${iconSize} items-center justify-center`}
      >
        <svg
          viewBox="0 0 64 64"
          fill="none"
          aria-hidden="true"
          className="h-full w-full overflow-visible"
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
              <stop offset="45%" stopColor="#a855f7" />
              <stop offset="80%" stopColor="#f472b6" />
              <stop offset="100%" stopColor="#fbbf24" />
            </linearGradient>
            <linearGradient
              id={accentId}
              x1="34"
              y1="20"
              x2="50"
              y2="44"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="#38bdf8" />
              <stop offset="100%" stopColor="#fbbf24" />
            </linearGradient>
            <linearGradient
              id={candleId}
              x1="28"
              y1="37"
              x2="37"
              y2="48"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="#22d3ee" />
              <stop offset="55%" stopColor="#f8fafc" />
              <stop offset="100%" stopColor="#fbbf24" />
            </linearGradient>
            <filter id={glowId} x="-30%" y="-30%" width="160%" height="160%">
              <feGaussianBlur stdDeviation="2.6" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          {/* Outer luminous neon halo ring */}
          <path
            d="M32 4.5L55.5 18V46L32 59.5L8.5 46V18L32 4.5Z"
            fill="none"
            stroke={`url(#${rimId})`}
            strokeWidth="4.6"
            strokeOpacity="0.65"
            strokeLinejoin="round"
            filter={`url(#${glowId})`}
          />

          {/* Crisp outer dark obsidian rounded hexagon */}
          <path
            d="M32 4.5L55.5 18V46L32 59.5L8.5 46V18L32 4.5Z"
            fill="#091322"
            stroke={`url(#${rimId})`}
            strokeWidth="2.6"
            strokeLinejoin="round"
          />

          {/* Subtle inner bevel */}
          <path
            d="M32 9.2L51.4 20.4V43.6L32 54.8L12.6 43.6V20.4L32 9.2Z"
            stroke="rgba(255,255,255,0.12)"
            strokeWidth="1"
            strokeLinejoin="round"
          />

          {/* Bold geometric M */}
          <path
            d="M15.5 36.2V22.4H19.1L22.2 28.8L25.3 22.4H28.9V36.2H25.7V27.9L22.2 34.4L18.7 27.9V36.2H15.5Z"
            fill="#FFFFFF"
          />

          {/* Bold geometric T */}
          <path
            d="M29.8 22.4H38.6V25.5H35.8V36.2H32.6V25.5H29.8V22.4Z"
            fill="#FFFFFF"
          />

          {/* Bold geometric K added after MT */}
          <path
            d="M39.6 22.4H42.7V28.4L46.4 22.4H49.9L45.4 29.2L50.1 36.2H46.5L42.7 30.2V36.2H39.6V22.4Z"
            fill="#FFFFFF"
          />

          {/* Twin glowing candlesticks */}
          <rect x="28.3" y="38.2" width="1.1" height="9.2" rx="0.55" fill="#38bdf8" />
          <rect x="26.8" y="40.3" width="4.1" height="5.2" rx="1" fill={`url(#${candleId})`} />

          <rect x="35.3" y="36.8" width="1.1" height="10.2" rx="0.55" fill="#fbbf24" />
          <rect x="33.8" y="38.8" width="4.1" height="6.2" rx="1" fill={`url(#${accentId})`} />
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
