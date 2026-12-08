"use client";

import {
  motion,
  useMotionValue,
  useSpring,
  useTransform,
} from "framer-motion";
import { useEffect } from "react";

type AnimatedNumberProps = {
  value: number;
  decimals?: number;
  prefix?: string;
  suffix?: string;
  className?: string;
};

export default function AnimatedNumber({
  value,
  prefix = "",
  suffix = "",
  className = "",
}: AnimatedNumberProps) {
  const motionValue = useMotionValue(0);

  const springValue = useSpring(motionValue, {
    damping: 30,
    stiffness: 100,
    mass: 0.8,
  });

  const displayValue = useTransform(springValue, (latest) => {
    return (
      prefix +
      latest.toLocaleString("en-US", {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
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