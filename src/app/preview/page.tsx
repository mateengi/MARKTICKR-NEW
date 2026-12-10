import TradingViewPreviewHome from "@/components/TradingViewPreviewHome";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "MARKTICKR — TradingView UI Homepage Preview",
  description:
    "Interactive TradingView-inspired homepage preview with live Supercharts, animated ticker tape, heatmaps, and Gemini AI quant.",
};

export default function PreviewHomePage() {
  return <TradingViewPreviewHome />;
}
