
"use client";

import { motion } from "framer-motion";
import type { ReactNode } from "react";

type RgbCardProps = {
  children: ReactNode;
  className?: string;
};

const rgbGradient =
  "linear-gradient(90deg, #ff004c, #ff8a00, #ffee00, #00ff85, #00d5ff, #7a00ff, #ff00c8, #ff004c)";

export default function RgbCard({
  children,
  className = "",
}: RgbCardProps) {
  return (
    <motion.div
      whileHover={{ y: -4, scale: 1.01 }}
      transition={{ duration: 0.25, ease: "easeOut" }}
      className="relative isolate overflow-hidden rounded-xl p-[2px]"
    >
      <motion.div
        className="pointer-events-none absolute inset-0"
        style={{
          background: rgbGradient,
          backgroundSize: "300% 100%",
        }}
        animate={{
          backgroundPosition: ["0% 50%", "100% 50%", "0% 50%"],
        }}
        transition={{
          duration: 12,
          repeat: Infinity,
          ease: "linear",
        }}
      />

      <motion.div
        className="pointer-events-none absolute inset-0 blur-sm opacity-50"
        style={{
          background: rgbGradient,
          backgroundSize: "300% 100%",
        }}
        animate={{
          backgroundPosition: ["0% 50%", "100% 50%", "0% 50%"],
        }}
        transition={{
          duration: 12,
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
