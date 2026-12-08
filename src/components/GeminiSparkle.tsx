"use client";

import { motion, useReducedMotion } from "framer-motion";
import { useId } from "react";

type GeminiSparkleProps = {
  className?: string;
};

export default function GeminiSparkle({
  className = "h-4 w-4",
}: GeminiSparkleProps) {
  const gradientId = useId();
  const reduceMotion = useReducedMotion();

  return (
    <motion.svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
      style={{
        filter:
          "drop-shadow(0 0 6px rgba(66, 133, 244, 0.85)) drop-shadow(0 0 14px rgba(155, 114, 203, 0.65))",
      }}
      animate={
        reduceMotion
          ? undefined
          : {
              scale: [1, 1.1, 1],
              opacity: [0.92, 1, 0.92],
            }
      }
      transition={{
        duration: 2.8,
        repeat: Infinity,
        ease: "easeInOut",
      }}
    >
      <defs>
        <linearGradient id={gradientId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#38bdf8" />
          <stop offset="45%" stopColor="#4285f4" />
          <stop offset="75%" stopColor="#9b72cb" />
          <stop offset="100%" stopColor="#d96570" />
        </linearGradient>
      </defs>
      <path
        d="M12 1C12.3 7.1 16.9 11.7 23 12C16.9 12.3 12.3 16.9 12 23C11.7 16.9 7.1 12.3 1 12C7.1 11.7 11.7 7.1 12 1Z"
        fill={`url(#${gradientId})`}
      />
    </motion.svg>
  );
}
