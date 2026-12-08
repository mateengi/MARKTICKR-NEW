
"use client";

import { motion, useReducedMotion } from "framer-motion";
import { useState, type ReactNode } from "react";

export type RgbCardVariant =
  | "rgb"
  | "gemini"
  | "gold"
  | "silver"
  | "platinum"
  | "palladium"
  | "copper"
  | "oil"
  | "gas"
  | "forex"
  | "india";

type RgbCardProps = {
  children: ReactNode;
  className?: string;
  outerClassName?: string;
  hoverable?: boolean;
  variant?: RgbCardVariant;
  interactiveSpotlight?: boolean;
};

const VARIANT_STYLES: Record<
  RgbCardVariant,
  { gradient: string; glow: string; spotlight: string; duration: number }
> = {
  rgb: {
    gradient:
      "linear-gradient(90deg, #ff004c, #ff8a00, #ffee00, #00ff85, #00d5ff, #7a00ff, #ff00c8, #ff004c)",
    glow: "",
    spotlight: "rgba(34, 211, 238, 0.14)",
    duration: 12,
  },
  gemini: {
    gradient:
      "linear-gradient(90deg, #4285f4, #00d5ff, #9b72cb, #d96570, #a855f7, #4285f4)",
    glow: "shadow-[0_0_24px_rgba(66,133,244,0.32),0_0_48px_rgba(155,114,203,0.2)]",
    spotlight: "rgba(66, 133, 244, 0.14)",
    duration: 8,
  },
  gold: {
    gradient:
      "linear-gradient(90deg, #b45309, #f59e0b, #fef08a, #fbbf24, #d97706, #b45309)",
    glow: "shadow-[0_0_22px_rgba(245,158,11,0.36),0_0_44px_rgba(253,224,71,0.16)]",
    spotlight: "rgba(251, 191, 36, 0.18)",
    duration: 9,
  },
  silver: {
    gradient:
      "linear-gradient(90deg, #64748b, #cbd5e1, #f8fafc, #94a3b8, #e2e8f0, #64748b)",
    glow: "shadow-[0_0_20px_rgba(203,213,225,0.28),0_0_40px_rgba(148,163,184,0.14)]",
    spotlight: "rgba(226, 232, 240, 0.16)",
    duration: 10,
  },
  platinum: {
    gradient:
      "linear-gradient(90deg, #64748b, #bae6fd, #f0f9ff, #67e8f9, #cbd5e1, #64748b)",
    glow: "shadow-[0_0_22px_rgba(125,211,252,0.3),0_0_44px_rgba(224,242,254,0.16)]",
    spotlight: "rgba(186, 230, 253, 0.18)",
    duration: 9,
  },
  palladium: {
    gradient:
      "linear-gradient(90deg, #6366f1, #cbd5e1, #e0e7ff, #a78bfa, #94a3b8, #6366f1)",
    glow: "shadow-[0_0_20px_rgba(167,139,250,0.28),0_0_40px_rgba(203,213,225,0.14)]",
    spotlight: "rgba(167, 139, 250, 0.18)",
    duration: 10,
  },
  copper: {
    gradient:
      "linear-gradient(90deg, #9a3412, #ea580c, #fed7aa, #fb923c, #c2410c, #9a3412)",
    glow: "shadow-[0_0_22px_rgba(234,88,12,0.34),0_0_44px_rgba(251,146,60,0.16)]",
    spotlight: "rgba(251, 146, 60, 0.18)",
    duration: 9,
  },
  oil: {
    gradient:
      "linear-gradient(90deg, #0b0d13, #334155, #92400e, #f59e0b, #1e293b, #0b0d13)",
    glow: "shadow-[0_0_24px_rgba(15,23,42,0.9),0_0_36px_rgba(217,119,6,0.22)]",
    spotlight: "rgba(245, 158, 11, 0.12)",
    duration: 10,
  },
  gas: {
    gradient:
      "linear-gradient(90deg, #38bdf8, #e0f2fe, #7dd3fc, #f8fafc, #0ea5e9, #38bdf8)",
    glow: "shadow-[0_0_26px_rgba(125,211,252,0.42),0_0_52px_rgba(224,242,254,0.22)]",
    spotlight: "rgba(186, 230, 253, 0.18)",
    duration: 9,
  },
  forex: {
    gradient:
      "linear-gradient(90deg, #059669, #10b981, #22d3ee, #34d399, #06b6d4, #059669)",
    glow: "shadow-[0_0_22px_rgba(16,185,129,0.32),0_0_44px_rgba(34,211,238,0.16)]",
    spotlight: "rgba(16, 185, 129, 0.18)",
    duration: 9,
  },
  india: {
    gradient:
      "linear-gradient(90deg, #f97316, #fbbf24, #f8fafc, #10b981, #0ea5e9, #f97316)",
    glow: "shadow-[0_0_22px_rgba(249,115,22,0.28),0_0_42px_rgba(16,185,129,0.18)]",
    spotlight: "rgba(251, 191, 36, 0.16)",
    duration: 10,
  },
};

export default function RgbCard({
  children,
  className = "",
  outerClassName = "",
  hoverable = true,
  variant = "rgb",
  interactiveSpotlight = true,
}: RgbCardProps) {
  const reduceMotion = useReducedMotion();
  const [hovered, setHovered] = useState(false);
  const [pointer, setPointer] = useState({ x: 50, y: 50 });
  const shouldHover = hoverable && !reduceMotion;
  const { gradient, glow, spotlight, duration } = VARIANT_STYLES[variant];

  function handleMouseMove(event: React.MouseEvent<HTMLDivElement>) {
    if (!interactiveSpotlight) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = ((event.clientX - rect.left) / rect.width) * 100;
    const y = ((event.clientY - rect.top) / rect.height) * 100;
    setPointer({ x, y });
  }

  return (
    <motion.div
      whileHover={shouldHover ? { y: -4, scale: 1.01 } : undefined}
      transition={{ duration: 0.25, ease: "easeOut" }}
      onMouseEnter={() => interactiveSpotlight && setHovered(true)}
      onMouseLeave={() => interactiveSpotlight && setHovered(false)}
      onMouseMove={handleMouseMove}
      className={`relative isolate overflow-hidden rounded-xl p-[2px] ${glow} ${outerClassName}`}
    >
      <motion.div
        className="pointer-events-none absolute inset-0"
        style={{
          background: gradient,
          backgroundSize: "300% 100%",
        }}
        animate={
          reduceMotion
            ? undefined
            : {
                backgroundPosition: ["0% 50%", "100% 50%", "0% 50%"],
              }
        }
        transition={{
          duration,
          repeat: Infinity,
          ease: "linear",
        }}
      />

      <motion.div
        className="pointer-events-none absolute inset-0 blur-sm opacity-45"
        style={{
          background: gradient,
          backgroundSize: "300% 100%",
        }}
        animate={
          reduceMotion
            ? undefined
            : {
                backgroundPosition: ["0% 50%", "100% 50%", "0% 50%"],
              }
        }
        transition={{
          duration,
          repeat: Infinity,
          ease: "linear",
        }}
      />

      <div
        className={`relative z-10 h-full overflow-hidden rounded-[10px] ${className}`}
      >
        {interactiveSpotlight && !reduceMotion && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 transition-opacity duration-300"
            style={{
              opacity: hovered ? 1 : 0,
              background: `radial-gradient(240px circle at ${pointer.x}% ${pointer.y}%, ${spotlight}, transparent 70%)`,
            }}
          />
        )}
        <div className="relative z-10 h-full">{children}</div>
      </div>
    </motion.div>
  );
}
