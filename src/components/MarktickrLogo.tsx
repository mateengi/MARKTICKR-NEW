"use client";

import { motion, useReducedMotion } from "framer-motion";
import { useId } from "react";

type MarktickrLogoProps = {
  size?: "sm" | "md";
  showTagline?: boolean;
};

function buildRoundedHexPath(
  cx: number,
  cy: number,
  r: number,
  cornerRadius: number
): string {
  const anglesDeg = [-90, -30, 30, 90, 150, 210];
  const pts = anglesDeg.map((deg) => {
    const rad = (deg * Math.PI) / 180;
    return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
  });

  const segments: string[] = [];
  for (let i = 0; i < pts.length; i++) {
    const prev = pts[(i - 1 + pts.length) % pts.length];
    const curr = pts[i];
    const next = pts[(i + 1) % pts.length];

    const v1x = prev.x - curr.x;
    const v1y = prev.y - curr.y;
    const len1 = Math.hypot(v1x, v1y) || 1;
    const pStart = {
      x: curr.x + (v1x / len1) * cornerRadius,
      y: curr.y + (v1y / len1) * cornerRadius,
    };

    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const len2 = Math.hypot(v2x, v2y) || 1;
    const pEnd = {
      x: curr.x + (v2x / len2) * cornerRadius,
      y: curr.y + (v2y / len2) * cornerRadius,
    };

    segments.push(
      i === 0
        ? `M ${pStart.x.toFixed(2)} ${pStart.y.toFixed(2)}`
        : `L ${pStart.x.toFixed(2)} ${pStart.y.toFixed(2)}`
    );
    segments.push(
      `Q ${curr.x.toFixed(2)} ${curr.y.toFixed(2)} ${pEnd.x.toFixed(2)} ${pEnd.y.toFixed(2)}`
    );
  }
  segments.push("Z");
  return segments.join(" ");
}

const OUTER_GLASS_HEX = buildRoundedHexPath(32, 32, 29.2, 4.4);
const NEON_RIM_HEX = buildRoundedHexPath(32, 32, 25.8, 3.8);
const INNER_BEVEL_HEX = buildRoundedHexPath(32, 32, 22.0, 3.2);

export default function MarktickrLogo({
  size = "md",
  showTagline = false,
}: MarktickrLogoProps) {
  const uid = useId();
  const reduceMotion = useReducedMotion();
  const rimId = `prism-rim-${uid}`;
  const hotCoreId = `prism-core-${uid}`;
  const candleLeftId = `candle-left-${uid}`;
  const candleRightId = `candle-right-${uid}`;
  const neonGlowId = `neon-glow-${uid}`;
  const softBloomId = `soft-bloom-${uid}`;
  const iconSize = size === "sm" ? "h-10 w-10" : "h-12 w-12 sm:h-13 sm:w-13";

  return (
    <span className="inline-flex items-center gap-3 select-none">
      <motion.span
        animate={
          reduceMotion
            ? undefined
            : {
                filter: [
                  "drop-shadow(0 0 8px rgba(34, 211, 238, 0.7)) drop-shadow(0 0 18px rgba(168, 85, 247, 0.5))",
                  "drop-shadow(0 0 12px rgba(192, 132, 252, 0.78)) drop-shadow(0 0 22px rgba(251, 191, 36, 0.55))",
                  "drop-shadow(0 0 8px rgba(34, 211, 238, 0.7)) drop-shadow(0 0 18px rgba(168, 85, 247, 0.5))",
                ],
              }
        }
        transition={{ duration: 3.4, repeat: Infinity, ease: "easeInOut" }}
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
            {/* Cyan -> Purple -> Gold perimeter gradient matching reference */}
            <linearGradient
              id={rimId}
              x1="10"
              y1="10"
              x2="54"
              y2="54"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="#38bdf8" />
              <stop offset="28%" stopColor="#22d3ee" />
              <stop offset="62%" stopColor="#a855f7" />
              <stop offset="86%" stopColor="#f472b6" />
              <stop offset="100%" stopColor="#fde047" />
            </linearGradient>

            {/* Bright inner white-pastel core over the neon rim */}
            <linearGradient
              id={hotCoreId}
              x1="10"
              y1="10"
              x2="54"
              y2="54"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="#bae6fd" />
              <stop offset="50%" stopColor="#e9d5ff" />
              <stop offset="100%" stopColor="#fef08a" />
            </linearGradient>

            <linearGradient
              id={candleLeftId}
              x1="40"
              y1="30"
              x2="44"
              y2="38"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="#22d3ee" />
              <stop offset="50%" stopColor="#f8fafc" />
              <stop offset="100%" stopColor="#fbbf24" />
            </linearGradient>

            <linearGradient
              id={candleRightId}
              x1="45"
              y1="28"
              x2="49"
              y2="36"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="#38bdf8" />
              <stop offset="60%" stopColor="#f8fafc" />
              <stop offset="100%" stopColor="#fde047" />
            </linearGradient>

            <filter id={softBloomId} x="-45%" y="-45%" width="190%" height="190%">
              <feGaussianBlur stdDeviation="3.4" />
            </filter>

            <filter id={neonGlowId} x="-35%" y="-35%" width="170%" height="170%">
              <feGaussianBlur stdDeviation="1.4" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          {/* Outer dark glass hexagon housing */}
          <path
            d={OUTER_GLASS_HEX}
            fill="#0d1726"
            fillOpacity="0.92"
            stroke="rgba(148, 163, 184, 0.28)"
            strokeWidth="1.05"
          />

          {/* Wide ambient neon border halo */}
          <path
            d={NEON_RIM_HEX}
            fill="none"
            stroke={`url(#${rimId})`}
            strokeWidth="4.4"
            strokeOpacity="0.72"
            filter={`url(#${softBloomId})`}
          />

          {/* Sharp glowing neon tube border */}
          <path
            d={NEON_RIM_HEX}
            fill="none"
            stroke={`url(#${rimId})`}
            strokeWidth="2.1"
            filter={`url(#${neonGlowId})`}
          />

          {/* White-hot center filament inside the neon border */}
          <path
            d={NEON_RIM_HEX}
            fill="none"
            stroke={`url(#${hotCoreId})`}
            strokeWidth="0.75"
            strokeOpacity="0.9"
          />

          {/* Subtle recessed inner hexagon card */}
          <path
            d={INNER_BEVEL_HEX}
            fill="#0f1b2c"
            stroke="rgba(255, 255, 255, 0.1)"
            strokeWidth="0.9"
          />

          {/* Geometric M */}
          <path
            d="M15.0 39.0V25.0H17.8L20.3 32.0L22.8 25.0H25.6V39.0H23.0V29.6L20.3 36.8L17.6 29.6V39.0H15.0Z"
            fill="#FFFFFF"
          />

          {/* Geometric T */}
          <path
            d="M26.0 25.0H32.4V27.5H30.5V39.0H27.9V27.5H26.0V25.0Z"
            fill="#FFFFFF"
          />

          {/* Geometric K */}
          <path
            d="M33.0 25.0H35.6V31.2L40.6 25.0H43.8L38.0 32.0L42.4 39.0H39.2L35.6 33.2V39.0H33.0V25.0Z"
            fill="#FFFFFF"
          />

          {/* Twin glowing cyan-to-gold candlesticks tucked beside the right side of K */}
          <g filter={`url(#${neonGlowId})`}>
            <rect
              x="42.4"
              y="29.0"
              width="0.95"
              height="9.2"
              rx="0.45"
              fill="#fde047"
            />
            <rect
              x="41.2"
              y="30.8"
              width="3.3"
              height="5.2"
              rx="0.8"
              fill={`url(#${candleLeftId})`}
            />

            <rect
              x="46.8"
              y="26.8"
              width="0.95"
              height="9.2"
              rx="0.45"
              fill="#38bdf8"
            />
            <rect
              x="45.6"
              y="28.6"
              width="3.3"
              height="5.2"
              rx="0.8"
              fill={`url(#${candleRightId})`}
            />
          </g>
        </svg>
      </motion.span>

      <span className="flex flex-col leading-none">
        <span
          className={`font-bold tracking-[0.14em] ${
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
