
"use client";

import { useEffect, useRef } from "react";

type StockChartProps = {
  symbol?: string;
};

export default function StockChart({
  symbol = "NASDAQ:AAPL",
}: StockChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    container.innerHTML = "";

    const iframe = document.createElement("iframe");

    iframe.src = `https://s.tradingview.com/widgetembed/?symbol=${encodeURIComponent(
      symbol
    )}&interval=D&theme=dark&style=1&timezone=Asia%2FKolkata&withdateranges=1&hide_side_toolbar=0&allow_symbol_change=1&details=1&hotlist=0&calendar=0`;

    iframe.title = `${symbol} interactive stock chart`;
    iframe.width = "100%";
    iframe.height = "500";
    iframe.frameBorder = "0";
    iframe.allowFullscreen = true;

    container.appendChild(iframe);

    return () => {
      container.innerHTML = "";
    };
  }, [symbol]);

  return (
    <div
      ref={containerRef}
      className="w-full overflow-hidden rounded-xl border border-gray-700"
    />
  );
}
