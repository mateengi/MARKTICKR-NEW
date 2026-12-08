"use client";

import { motion, useReducedMotion } from "framer-motion";
import { useState, type ReactNode } from "react";

type EnergyCardSurfaceProps = {
  theme: "oil" | "gas";
  selected?: boolean;
  children: ReactNode;
};

export default function EnergyCardSurface({
  theme,
  selected = false,
  children,
}: EnergyCardSurfaceProps) {
  const reduceMotion = useReducedMotion();
  const [hovered, setHovered] = useState(false);
  const [pointer, setPointer] = useState({ x: 50, y: 50 });

  function handleMouseMove(event: React.MouseEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = ((event.clientX - rect.left) / rect.width) * 100;
    const y = ((event.clientY - rect.top) / rect.height) * 100;
    setPointer({ x, y });
  }

  if (theme === "oil") {
    return (
      <div
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onMouseMove={handleMouseMove}
        className={`relative h-full overflow-hidden rounded-[10px] p-5 transition-colors duration-300 ${
          selected
            ? "bg-gradient-to-br from-[#06070a] via-[#12141b] to-[#20190f]"
            : "bg-gradient-to-br from-[#040507] via-[#0c0e13] to-[#17130d]"
        }`}
      >
        {/* Interactive glossy black-oil cursor sheen */}
        <div
          className="pointer-events-none absolute inset-0 transition-opacity duration-300"
          style={{
            opacity: hovered || selected ? 0.9 : 0.35,
            background: `radial-gradient(220px circle at ${pointer.x}% ${pointer.y}%, rgba(245, 158, 11, 0.16), rgba(56, 189, 248, 0.08) 38%, rgba(15, 23, 42, 0.0) 70%)`,
          }}
        />

        {/* Animated dark crude liquid sheen wave */}
        <motion.div
          aria-hidden="true"
          className="pointer-events-none absolute -inset-x-10 -top-12 h-36 rounded-full bg-gradient-to-r from-transparent via-amber-400/10 to-transparent blur-xl"
          animate={
            reduceMotion
              ? undefined
              : {
                  x: hovered ? ["-20%", "25%", "-20%"] : ["-10%", "10%", "-10%"],
                  y: hovered ? [0, 24, 0] : [0, 8, 0],
                }
          }
          transition={{
            duration: hovered ? 3.5 : 7,
            repeat: Infinity,
            ease: "easeInOut",
          }}
        />

        <div className="relative z-10 h-full">{children}</div>
      </div>
    );
  }

  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onMouseMove={handleMouseMove}
      className={`relative h-full overflow-hidden rounded-[10px] p-5 transition-colors duration-300 ${
        selected
          ? "bg-gradient-to-br from-[#0d223c] via-[#173558] to-[#0f2942]"
          : "bg-gradient-to-br from-[#09182b] via-[#112945] to-[#0d2036]"
      }`}
    >
      {/* Interactive drifting mist/cloud layers */}
      <motion.div
        aria-hidden="true"
        className="pointer-events-none absolute -left-8 -top-6 h-32 w-44 rounded-full bg-sky-200/20 blur-2xl"
        animate={
          reduceMotion
            ? undefined
            : {
                x: hovered ? [0, 28, 0] : [0, 14, 0],
                y: hovered ? [0, 10, 0] : [0, 4, 0],
                scale: hovered ? 1.18 : 1,
                opacity: hovered || selected ? 0.42 : 0.25,
              }
        }
        transition={{
          duration: hovered ? 3.2 : 6.5,
          repeat: Infinity,
          ease: "easeInOut",
        }}
      />

      <motion.div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-8 -right-6 h-36 w-48 rounded-full bg-cyan-100/20 blur-2xl"
        animate={
          reduceMotion
            ? undefined
            : {
                x: hovered ? [0, -24, 0] : [0, -12, 0],
                y: hovered ? [0, -12, 0] : [0, -6, 0],
                scale: hovered ? 1.2 : 1,
                opacity: hovered || selected ? 0.4 : 0.22,
              }
        }
        transition={{
          duration: hovered ? 3.6 : 7.2,
          repeat: Infinity,
          ease: "easeInOut",
        }}
      />

      {/* Interactive cloud-glow highlight following cursor */}
      <div
        className="pointer-events-none absolute inset-0 transition-opacity duration-300"
        style={{
          opacity: hovered || selected ? 0.85 : 0.3,
          background: `radial-gradient(200px circle at ${pointer.x}% ${pointer.y}%, rgba(224, 242, 254, 0.24), rgba(56, 189, 248, 0.1) 45%, transparent 72%)`,
        }}
      />

      <div className="relative z-10 h-full">{children}</div>
    </div>
  );
}
