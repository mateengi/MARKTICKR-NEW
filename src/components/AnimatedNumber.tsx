"use client";

import {
  motion,
  useMotionValue,
  useSpring,
  useTransform,
} from "framer-motion";
import { useEffect, useRef } from "react";

type AnimatedNumberProps = {
  value: number;
  decimals?: number;
  prefix?: string;
  suffix?: string;
  className?: string;
};

export default function AnimatedNumber({
  value,
  decimals = 2,
  prefix = "",
  suffix = "",
  className = "",
}: AnimatedNumberProps) {
  const motionValue = useMotionValue(0);
  const decimalsRef = useRef(decimals);

  useEffect(() => {
    decimalsRef.current = decimals;
  }, [decimals]);

  const springValue = useSpring(motionValue, {
    damping: 30,
    stiffness: 100,
    mass: 0.8,
  });

  const displayValue = useTransform(springValue, (latest) => {
    const digits = Math.max(0, Math.min(8, decimalsRef.current));
    return (
      prefix +
      latest.toLocaleString("en-US", {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      }) +
      suffix
    );
  });

  useEffect(() => {
    if (Number.isFinite(value)) {
      motionValue.set(value);
    }
  }, [value, motionValue]);

  return (
    <motion.span className={className}>
      {displayValue}
    </motion.span>
  );
}