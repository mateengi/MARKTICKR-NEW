export type OhlcBar<TTime = string | number> = {
  time: TTime;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
};

export type IndicatorPoint<TTime = string | number> = {
  time: TTime;
  value: number;
};

export function computeSMA<TTime>(
  bars: OhlcBar<TTime>[],
  period: number
): IndicatorPoint<TTime>[] {
  if (period <= 0 || bars.length < period) return [];
  const out: IndicatorPoint<TTime>[] = [];
  let sum = 0;

  for (let i = 0; i < bars.length; i++) {
    sum += bars[i].close;
    if (i >= period) {
      sum -= bars[i - period].close;
    }
    if (i >= period - 1) {
      out.push({ time: bars[i].time, value: sum / period });
    }
  }
  return out;
}

export function computeEMA<TTime>(
  bars: OhlcBar<TTime>[],
  period: number
): IndicatorPoint<TTime>[] {
  if (period <= 0 || bars.length < period) return [];
  const out: IndicatorPoint<TTime>[] = [];
  const k = 2 / (period + 1);

  let seedSum = 0;
  for (let i = 0; i < period; i++) {
    seedSum += bars[i].close;
  }
  let ema = seedSum / period;
  out.push({ time: bars[period - 1].time, value: ema });

  for (let i = period; i < bars.length; i++) {
    ema = bars[i].close * k + ema * (1 - k);
    out.push({ time: bars[i].time, value: ema });
  }
  return out;
}

export function computeBollingerBands<TTime>(
  bars: OhlcBar<TTime>[],
  period = 20,
  mult = 2
): {
  upper: IndicatorPoint<TTime>[];
  middle: IndicatorPoint<TTime>[];
  lower: IndicatorPoint<TTime>[];
} {
  if (period <= 1 || bars.length < period) {
    return { upper: [], middle: [], lower: [] };
  }

  const upper: IndicatorPoint<TTime>[] = [];
  const middle: IndicatorPoint<TTime>[] = [];
  const lower: IndicatorPoint<TTime>[] = [];

  for (let i = period - 1; i < bars.length; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      sum += bars[j].close;
    }
    const mean = sum / period;

    let sqDiff = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const diff = bars[j].close - mean;
      sqDiff += diff * diff;
    }
    const stdDev = Math.sqrt(sqDiff / period);

    upper.push({ time: bars[i].time, value: mean + mult * stdDev });
    middle.push({ time: bars[i].time, value: mean });
    lower.push({ time: bars[i].time, value: mean - mult * stdDev });
  }

  return { upper, middle, lower };
}

export function computeSessionVwap<TTime>(
  bars: OhlcBar<TTime>[],
  timeZone = "Asia/Kolkata"
): IndicatorPoint<TTime>[] {
  if (bars.length === 0) return [];
  const out: IndicatorPoint<TTime>[] = [];
  let currentDay = "";
  let cumPv = 0;
  let cumVol = 0;

  const dayFmt = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });

  for (const bar of bars) {
    const dayKey =
      typeof bar.time === "number"
        ? dayFmt.format(new Date(bar.time * 1000))
        : String(bar.time).slice(0, 10);

    if (dayKey !== currentDay) {
      currentDay = dayKey;
      cumPv = 0;
      cumVol = 0;
    }

    const vol = bar.volume && bar.volume > 0 ? bar.volume : 1;
    const typical = (bar.high + bar.low + bar.close) / 3;
    cumPv += typical * vol;
    cumVol += vol;

    out.push({
      time: bar.time,
      value: cumVol > 0 ? cumPv / cumVol : typical,
    });
  }

  return out;
}

export function computeRSI<TTime>(
  bars: OhlcBar<TTime>[],
  period = 14
): IndicatorPoint<TTime>[] {
  if (period <= 0 || bars.length <= period) return [];
  const out: IndicatorPoint<TTime>[] = [];

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = bars[i].close - bars[i - 1].close;
    if (diff >= 0) gainSum += diff;
    else lossSum += Math.abs(diff);
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;

  const firstRs = avgLoss === 0 ? 100 : avgGain / avgLoss;
  const firstRsi = avgLoss === 0 ? 100 : 100 - 100 / (1 + firstRs);
  out.push({ time: bars[period].time, value: firstRsi });

  for (let i = period + 1; i < bars.length; i++) {
    const diff = bars[i].close - bars[i - 1].close;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;

    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;

    const rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
    const rsi = avgLoss === 0 ? 100 : 100 - 100 / (1 + rs);
    out.push({ time: bars[i].time, value: rsi });
  }

  return out;
}
