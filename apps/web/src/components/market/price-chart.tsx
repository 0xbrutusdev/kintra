/**
 * Candlestick + volume chart (lightweight-charts v5) for a human token or community coin.
 *
 *   <PriceChart mint={mint} />                               // terminal
 *   <PriceChart mint={humanMint} height={280} />             // human profile
 *
 * Prices arrive as X18 strings and are converted with priceX18ToDisplay(…) using the series'
 * own decimals — Number is used ONLY for chart coordinates. In SOL denomination the last candle is
 * updated live from `trade` events on channels.coin(mint); in quote denomination the series is
 * refetched (throttled) instead, because a trade event carries the effective SOL price only.
 */
'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CandlestickSeries, ColorType, createChart, CrosshairMode, HistogramSeries,
  type CandlestickData, type IChartApi, type ISeriesApi, type MouseEventParams, type Time, type UTCTimestamp,
} from 'lightweight-charts';
import {
  CANDLE_INTERVALS, CANDLE_INTERVAL_SECONDS, channels, priceX18ToDisplay,
  type CandleInterval, type CandleSeries,
} from '@kintra/shared';
import { useApi } from '@/lib/api';
import { compact, smallNumber } from '@/lib/format';
import { useChannel } from '@/lib/realtime';
import { Segmented, Skeleton, cx } from '@/components/ui';
import { cssVar, useThrottledInvalidate } from './hooks';

export interface PriceChartProps {
  mint: string;
  height?: number;
  defaultDenom?: 'SOL' | 'QUOTE';
}

interface Bar { time: UTCTimestamp; open: number; high: number; low: number; close: number; volume: number }
interface Legend { o: number; h: number; l: number; c: number; v: number; time: number }

function toBars(series: CandleSeries): Bar[] {
  return series.candles
    .map((c) => ({
      time: c.t as UTCTimestamp,
      open: priceX18ToDisplay(c.o, series.baseDecimals, series.quoteDecimals),
      high: priceX18ToDisplay(c.h, series.baseDecimals, series.quoteDecimals),
      low: priceX18ToDisplay(c.l, series.baseDecimals, series.quoteDecimals),
      close: priceX18ToDisplay(c.c, series.baseDecimals, series.quoteDecimals),
      volume: Number(BigInt(c.v)) / 1e9, // lamports -> SOL, display only
    }))
    .sort((a, b) => a.time - b.time);
}

function minMoveFor(bars: Bar[]): number {
  const positive = bars.map((b) => b.low).filter((v) => v > 0);
  const min = positive.length ? Math.min(...positive) : 1;
  const exp = Math.floor(Math.log10(min)) - 3;
  return Math.max(1e-15, 10 ** exp);
}

export function PriceChart({ mint, height = 360, defaultDenom = 'SOL' }: PriceChartProps) {
  const [interval, setCandleInterval] = useState<CandleInterval>('15m');
  const [denomPref, setDenom] = useState<'SOL' | 'QUOTE'>(defaultDenom);
  const market = useApi('getMarket', { params: { mint } }, { staleTime: 30_000 });
  // a human token's quote asset IS SOL: no separate quote denomination
  const quoteIsSol = market.data?.kind === 'HUMAN';
  const denom = quoteIsSol ? 'SOL' : denomPref;
  const quoteSymbol = market.data?.quoteSymbol ?? 'quote';

  const candles = useApi('getCandles', { params: { mint }, query: { interval, denom, limit: 300 } }, { refetchInterval: 60_000, staleTime: 15_000 });

  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const volRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const lastBarRef = useRef<Bar | null>(null);
  const barsRef = useRef<Bar[]>([]);
  const fittedKey = useRef<string | null>(null);
  const [legend, setLegend] = useState<Legend | null>(null);
  const [hovering, setHovering] = useState(false);

  // ---- create chart once ----
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const up = cssVar('--color-up', '#3fcf8e');
    const down = cssVar('--color-down', '#f2636f');
    const line = cssVar('--color-line', '#23232b');
    const muted = cssVar('--color-subtle', '#6a6a78');
    const iris = cssVar('--color-iris', '#8f7ff7');
    const chart = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: muted,
        fontFamily: getComputedStyle(el).fontFamily,
        fontSize: 11,
      },
      grid: { vertLines: { color: `${line}80` }, horzLines: { color: `${line}80` } },
      rightPriceScale: { borderColor: line, scaleMargins: { top: 0.1, bottom: 0.25 } },
      timeScale: { borderColor: line, timeVisible: true, secondsVisible: false, rightOffset: 4 },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: `${iris}88`, labelBackgroundColor: cssVar('--color-surface-4', '#25252e') },
        horzLine: { color: `${iris}88`, labelBackgroundColor: cssVar('--color-surface-4', '#25252e') },
      },
      handleScale: { axisPressedMouseMove: true },
    });
    const candle = chart.addSeries(CandlestickSeries, {
      upColor: up, downColor: down, borderUpColor: up, borderDownColor: down, wickUpColor: up, wickDownColor: down,
      priceFormat: { type: 'custom', formatter: (p: number) => (p < 0 ? "" : smallNumber(p, 4)), minMove: 1e-12 },
    });
    const vol = chart.addSeries(HistogramSeries, { priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false });
    vol.priceScale().applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });

    const onMove = (param: MouseEventParams<Time>) => {
      const d = param.seriesData.get(candle) as CandlestickData<Time> | undefined;
      if (!param.time || !d) { setHovering(false); return; }
      const v = param.seriesData.get(vol) as { value?: number } | undefined;
      setHovering(true);
      setLegend({ o: d.open, h: d.high, l: d.low, c: d.close, v: v?.value ?? 0, time: Number(param.time) });
    };
    chart.subscribeCrosshairMove(onMove);

    chartRef.current = chart;
    candleRef.current = candle;
    volRef.current = vol;
    return () => {
      chart.unsubscribeCrosshairMove(onMove);
      chart.remove();
      chartRef.current = null;
      candleRef.current = null;
      volRef.current = null;
    };
  }, []);

  // ---- load data ----
  const bars = useMemo(() => (candles.data ? toBars(candles.data) : []), [candles.data]);
  useEffect(() => {
    const candle = candleRef.current, vol = volRef.current, chart = chartRef.current;
    if (!candle || !vol || !chart) return;
    const up = cssVar('--color-up', '#3fcf8e'), down = cssVar('--color-down', '#f2636f');
    candle.setData(bars.map(({ time, open, high, low, close }) => ({ time, open, high, low, close })));
    vol.setData(bars.map((b) => ({ time: b.time, value: b.volume, color: `${b.close >= b.open ? up : down}55` })));
    candle.applyOptions({ priceFormat: { type: 'custom', formatter: (p: number) => (p < 0 ? "" : smallNumber(p, 4)), minMove: minMoveFor(bars) } });
    barsRef.current = bars;
    lastBarRef.current = bars.length ? { ...bars[bars.length - 1]! } : null;
    const last = lastBarRef.current;
    setLegend(last ? { o: last.open, h: last.high, l: last.low, c: last.close, v: last.volume, time: last.time } : null);
    // fit once per interval/denomination; periodic refetches keep the user's zoom/pan
    const key = `${interval}:${denom}`;
    if (bars.length && fittedKey.current !== key) { chart.timeScale().fitContent(); fittedKey.current = key; }
  }, [bars, interval, denom]);

  // ---- live updates ----
  const refetchCandles = useThrottledInvalidate([['getCandles', { mint }]], 5000);
  useChannel(channels.coin(mint), (e) => {
    if (e.type !== 'trade' || e.payload.mint !== mint || e.payload.status !== 'CONFIRMED') return;
    if (denom !== 'SOL' || !candles.data) { refetchCandles(); return; }
    const candle = candleRef.current, vol = volRef.current;
    if (!candle || !vol) return;
    const price = priceX18ToDisplay(e.payload.effectivePriceLamportsX18, candles.data.baseDecimals, candles.data.quoteDecimals);
    if (!(price > 0)) return;
    const step = CANDLE_INTERVAL_SECONDS[interval];
    const t = Math.floor(Date.parse(e.payload.blockTime) / 1000);
    const bucket = (Math.floor(t / step) * step) as UTCTimestamp;
    const volSol = Number(BigInt(e.payload.lamportsAmount)) / 1e9;
    const last = lastBarRef.current;
    let bar: Bar;
    if (last && bucket === last.time) bar = { ...last, high: Math.max(last.high, price), low: Math.min(last.low, price), close: price, volume: last.volume + volSol };
    else if (!last || bucket > last.time) bar = { time: bucket, open: last?.close ?? price, high: Math.max(last?.close ?? price, price), low: Math.min(last?.close ?? price, price), close: price, volume: volSol };
    else return; // out-of-order event for an older bucket: the periodic refetch reconciles it
    lastBarRef.current = bar;
    const up = cssVar('--color-up', '#3fcf8e'), down = cssVar('--color-down', '#f2636f');
    candle.update({ time: bar.time, open: bar.open, high: bar.high, low: bar.low, close: bar.close });
    vol.update({ time: bar.time, value: bar.volume, color: `${bar.close >= bar.open ? up : down}55` });
    if (!hovering) setLegend({ o: bar.open, h: bar.high, l: bar.low, c: bar.close, v: bar.volume, time: bar.time });
  });

  const unit = denom === 'SOL' ? 'SOL' : quoteSymbol;
  const change = legend && legend.o > 0 ? ((legend.c - legend.o) / legend.o) * 100 : 0;
  const lastClose = lastBarRef.current?.close;
  const summary = bars.length
    ? `Price chart, ${interval} candles in ${unit}. ${bars.length} candles. Latest close ${smallNumber(lastClose ?? bars[bars.length - 1]!.close, 6)} ${unit}.`
    : `Price chart, ${interval} candles in ${unit}. No trades in this window.`;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented
          size="sm"
          label="Candle interval"
          value={interval}
          onChange={setCandleInterval}
          options={CANDLE_INTERVALS.map((i) => ({ value: i, label: <span className="num">{i}</span> }))}
        />
        {!quoteIsSol && (
          <Segmented
            size="sm"
            label="Price denomination"
            value={denom}
            onChange={setDenom}
            options={[{ value: 'SOL', label: 'SOL' }, { value: 'QUOTE', label: market.data ? quoteSymbol : 'Quote' }]}
          />
        )}
      </div>

      <div className="relative" style={{ height }}>
        {/* OHLC legend */}
        <div className="pointer-events-none absolute left-2 top-1 z-10 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px]" aria-hidden>
          {legend ? (
            <>
              <span className="text-subtle">{new Date(legend.time * 1000).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
              {(['o', 'h', 'l', 'c'] as const).map((k) => (
                <span key={k} className="num"><span className="text-subtle uppercase">{k}</span> <span className={cx(legend.c >= legend.o ? 'text-up' : 'text-down')}>{smallNumber(legend[k], 5)}</span></span>
              ))}
              <span className={cx('num', change >= 0 ? 'text-up' : 'text-down')}>{change >= 0 ? '+' : '−'}{Math.abs(change).toFixed(2)}%</span>
              <span className="num"><span className="text-subtle">vol</span> <span className="text-silver">{compact(legend.v)} SOL</span></span>
              <span className="text-subtle">· {unit}</span>
            </>
          ) : null}
        </div>
        <div ref={containerRef} role="img" aria-label={summary} className="absolute inset-0" />
        {candles.isLoading && <Skeleton className="absolute inset-0" />}
        {candles.isError && (
          <div role="alert" className="absolute inset-0 flex items-center justify-center text-xs text-muted">
            Could not load candles. <button className="ml-1 text-iris-strong hover:underline" onClick={() => void candles.refetch()}>Retry</button>
          </div>
        )}
        {candles.isSuccess && bars.length === 0 && (
          <div className="absolute inset-0 flex items-center justify-center text-xs text-muted">No trades in this window yet.</div>
        )}
      </div>
    </div>
  );
}
