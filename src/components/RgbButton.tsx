
"use client";

import { motion } from "framer-motion";
import type { ReactNode } from "react";

type RgbButtonProps = {
  children: ReactNode;
  onClick?: () => void;
  className?: string;
  title?: string;
  disabled?: boolean;
};

const rgbGradient =
  "linear-gradient(90deg, #ff004c, #ff8a00, #ffee00, #00ff85, #00d5ff, #7a00ff, #ff00c8, #ff004c)";

export default function RgbButton({
  children,
  onClick,
  className = "",
  title,
  disabled = false,
}: RgbButtonProps) {
  return (
    <motion.button
      type="button"
      onClick={onClick}
      title={title}
      disabled={disabled}
      whileHover={{ scale: 1.12 }}
      whileTap={{ scale: 0.9 }}
      animate={{
        backgroundPosition: ["0% 50%", "100% 50%", "0% 50%"],
      }}
      transition={{
        backgroundPosition: {
          duration: 8,
          repeat: Infinity,
          ease: "linear",
        },
        scale: {
          duration: 0.2,
        },
      }}
      style={{
        background: rgbGradient,
        backgroundSize: "300% 100%",
      }}
      className="relative flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full p-[2px] shadow-[0_0_8px_rgba(0,255,255,0.25)] disabled:cursor-not-allowed"
    >
      <span
        className={`relative flex h-full w-full items-center justify-center rounded-full ${className}`}
      >
        {children}
      </span>
    </motion.button>
  );
}
