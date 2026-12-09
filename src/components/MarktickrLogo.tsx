"use client";

import { motion, useReducedMotion } from "framer-motion";
import Image from "next/image";

type MarktickrLogoProps = {
  size?: "sm" | "md";
  showTagline?: boolean;
};

export default function MarktickrLogo({
  size = "md",
  showTagline = false,
}: MarktickrLogoProps) {
  const reduceMotion = useReducedMotion();
  const iconSize =
    size === "sm" ? "h-9 w-8" : "h-11 w-[39px] sm:h-12 sm:w-[43px]";

  return (
    <span className="inline-flex items-center gap-2 select-none">
      <motion.span
        animate={
          reduceMotion
            ? undefined
            : {
                filter: [
                  "drop-shadow(0 0 8px rgba(34, 211, 238, 0.55)) drop-shadow(0 0 18px rgba(168, 85, 247, 0.35))",
                  "drop-shadow(0 0 12px rgba(192, 132, 252, 0.65)) drop-shadow(0 0 22px rgba(251, 191, 36, 0.42))",
                  "drop-shadow(0 0 8px rgba(34, 211, 238, 0.55)) drop-shadow(0 0 18px rgba(168, 85, 247, 0.35))",
                ],
              }
        }
        transition={{ duration: 3.4, repeat: Infinity, ease: "easeInOut" }}
        whileHover={reduceMotion ? undefined : { scale: 1.07 }}
        className={`relative inline-flex ${iconSize} shrink-0 items-center justify-center`}
      >
        <Image
          src="/marktickr-emblem.png"
          alt="MARKTICKR emblem"
          width={86}
          height={98}
          priority
          className="h-full w-full object-contain"
        />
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
