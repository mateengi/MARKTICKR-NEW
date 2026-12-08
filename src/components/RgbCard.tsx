
"use client";

import { motion, useReducedMotion } from "framer-motion";
import type { ReactNode } from "react";

type RgbCardProps = {
  children: ReactNode;
  className?: string;
  outerClassName?: string;
  hoverable?: boolean;
  variant?: "rgb" | "gemini";
};

const rgbGradient =
  "linear-gradient(90deg, #ff004c, #ff8a00, #ffee00, #00ff85, #00d5ff, #7a00ff, #ff00c8, #ff004c)";

const geminiGradient =
  "linear-gradient(90deg, #4285f4, #00d5ff, #9b72cb, #d96570, #a855f7, #4285f4)";

export default function RgbCard({
  children,
  className = "",
  outerClassName = "",
  hoverable = true,
  variant = "rgb",
}: RgbCardProps) {
  const reduceMotion = useReducedMotion();
  const shouldHover = hoverable && !reduceMotion;
  const gradient = variant === "gemini" ? geminiGradient : rgbGradient;
  const glowShadow =
    variant === "gemini"
      ? "shadow-[0_0_24px_rgba(66,133,244,0.32),0_0_48px_rgba(155,114,203,0.2)]"
      : "";

  return (
    <motion.div
      whileHover={shouldHover ? { y: -4, scale: 1.01 } : undefined}
      transition={{ duration: 0.25, ease: "easeOut" }}
      className={`relative isolate overflow-hidden rounded-xl p-[2px] ${glowShadow} ${outerClassName}`}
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
          duration: variant === "gemini" ? 8 : 12,
          repeat: Infinity,
          ease: "linear",
        }}
      />

      <motion.div
        className="pointer-events-none absolute inset-0 blur-sm opacity-40"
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
          duration: variant === "gemini" ? 8 : 12,
          repeat: Infinity,
          ease: "linear",
        }}
      />

      <div
        className={`relative z-10 h-full rounded-[10px] ${className}`}
      >
        {children}
      </div>
    </motion.div>
  );
}
