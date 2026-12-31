'use client';

import { useState } from 'react';
import type { AnalyticsPeriod, DailyAnalyticsPoint } from '@/types/analytics';
import {
  buildSentimentChartPoints,
  formatSentimentScore,
  getAnalyticsPeriodLabel,
} from '@/lib/analytics';

export interface SentimentTrendChartProps {
  dailySeries: DailyAnalyticsPoint[];
  period: AnalyticsPeriod;
  days?: number;
  onSelectDate?: (date: string) => void;
}

function getPointFillClass(emoji: string | null): string {
  switch (emoji) {
    case 'happy':
      return 'fill-emerald-500 dark:fill-emerald-400';
    case 'sad':
      return 'fill-rose-500 dark:fill-rose-400';
    case 'neutral':
      return 'fill-amber-500 dark:fill-amber-400';
    default:
      return 'fill-indigo-500 dark:fill-indigo-400';
  }
}

export default function SentimentTrendChart({
  dailySeries,
  period,
  days,
  onSelectDate,
}: SentimentTrendChartProps) {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  const chart = buildSentimentChartPoints(dailySeries);
  const topY = chart.paddingY;
  const bottomY = Number((chart.zeroY * 2 - chart.paddingY).toFixed(2));
  const activePoint =
    hoveredIndex !== null ? chart.points[hoveredIndex] ?? null : null;
  const periodLabel = getAnalyticsPeriodLabel(period, days ?? dailySeries.length);

  return (
    <section className="bg-white dark:bg-slate-900 p-6 rounded-xl shadow-sm border border-slate-200 dark:border-slate-800 flex flex-col">
      <div className="flex flex-wrap items-start justify-between gap-2 mb-4">
        <div>
          <h2 className="text-base font-bold text-slate-800 dark:text-slate-100">
            Sentiment Trend
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Daily NLP sentiment score over the {periodLabel} (-1.0 to +1.0)
          </p>
        </div>

        <div className="min-h-[26px] flex items-center">
          {activePoint ? (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-indigo-50 dark:bg-indigo-950/60 text-indigo-800 dark:text-indigo-200 border border-indigo-200 dark:border-indigo-800/70">
              <strong>{activePoint.shortDate}</strong>
              <span aria-hidden="true">·</span>
              <span className="font-mono">
                {formatSentimentScore(activePoint.avgSentiment)}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {activePoint.entryCount}{' '}
                {activePoint.entryCount === 1 ? 'entry' : 'entries'}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {activePoint.wordCount}{' '}
                {activePoint.wordCount === 1 ? 'word' : 'words'}
              </span>
              {onSelectDate && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="underline">Click to view</span>
                </>
              )}
            </span>
          ) : (
            <span className="text-[11px] text-slate-400 dark:text-slate-500">
              {onSelectDate
                ? 'Hover for details · click a point to view entries'
                : 'Hover or focus a point for details'}
            </span>
          )}
        </div>
      </div>

      {chart.points.length === 0 ? (
        <div className="flex-1 flex items-center justify-center py-10 text-xs text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/40 rounded-lg border border-dashed border-slate-200 dark:border-slate-700">
          Write at least one entry in this period to view your sentiment trend.
        </div>
      ) : (
        <div className="w-full overflow-x-auto">
          <svg
            viewBox={`0 0 ${chart.width} ${chart.height}`}
            role="img"
            aria-label={`Sentiment trend chart for the ${periodLabel}`}
            className="w-full h-auto min-w-[320px] select-none"
            onMouseLeave={() => setHoveredIndex(null)}
          >
            {/* Horizontal grid lines (+1, 0, -1) */}
            <line
              x1={chart.paddingX}
              y1={topY}
              x2={chart.width - chart.paddingX}
              y2={topY}
              className="stroke-slate-200 dark:stroke-slate-800"
              strokeWidth="1"
            />
            <line
              x1={chart.paddingX}
              y1={chart.zeroY}
              x2={chart.width - chart.paddingX}
              y2={chart.zeroY}
              className="stroke-slate-300 dark:stroke-slate-600"
              strokeWidth="1.25"
              strokeDasharray="4 4"
            />
            <line
              x1={chart.paddingX}
              y1={bottomY}
              x2={chart.width - chart.paddingX}
              y2={bottomY}
              className="stroke-slate-200 dark:stroke-slate-800"
              strokeWidth="1"
            />

            {/* Y-axis scale labels */}
            <text
              x={chart.paddingX - 8}
              y={topY + 3}
              textAnchor="end"
              className="fill-slate-400 dark:fill-slate-500 text-[10px] font-mono"
            >
              +1
            </text>
            <text
              x={chart.paddingX - 8}
              y={chart.zeroY + 3}
              textAnchor="end"
              className="fill-slate-500 dark:fill-slate-400 text-[10px] font-mono"
            >
              0
            </text>
            <text
              x={chart.paddingX - 8}
              y={bottomY + 3}
              textAnchor="end"
              className="fill-slate-400 dark:fill-slate-500 text-[10px] font-mono"
            >
              -1
            </text>

            {/* Area fill & trend polyline */}
            {chart.areaPath && (
              <path
                d={chart.areaPath}
                className="fill-indigo-500/12 dark:fill-indigo-400/15"
              />
            )}
            {chart.linePath && (
              <path
                d={chart.linePath}
                fill="none"
                className="stroke-indigo-600 dark:stroke-indigo-400"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}

            {/* Mood-colored interactive data points */}
            {chart.points.map((pt, idx) => {
              const isActive = hoveredIndex === idx;
              return (
                <g key={pt.date}>
                  {isActive && (
                    <line
                      x1={pt.x}
                      y1={topY}
                      x2={pt.x}
                      y2={bottomY}
                      className="stroke-indigo-300 dark:stroke-indigo-700"
                      strokeWidth="1"
                      strokeDasharray="2 2"
                    />
                  )}
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r={isActive ? 6.5 : 4.5}
                    className={`${getPointFillClass(pt.dominantEmoji)} stroke-white dark:stroke-slate-900 transition-all`}
                    strokeWidth="2"
                  />
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r={12}
                    fill="transparent"
                    tabIndex={0}
                    role="button"
                    aria-label={`${pt.shortDate}: sentiment ${formatSentimentScore(pt.avgSentiment)}, ${pt.entryCount} ${pt.entryCount === 1 ? 'entry' : 'entries'}, ${pt.wordCount} ${pt.wordCount === 1 ? 'word' : 'words'}${onSelectDate ? '. Click to open entries for this date' : ''}`}
                    onMouseEnter={() => setHoveredIndex(idx)}
                    onFocus={() => setHoveredIndex(idx)}
                    onBlur={() => setHoveredIndex(null)}
                    onClick={() => onSelectDate?.(pt.date)}
                    onKeyDown={(e) => {
                      if ((e.key === 'Enter' || e.key === ' ') && onSelectDate) {
                        e.preventDefault();
                        onSelectDate(pt.date);
                      }
                    }}
                    className="cursor-pointer outline-none"
                  />
                </g>
              );
            })}

            {/* X-axis date labels */}
            {chart.xAxisLabels.map((lbl) => (
              <text
                key={`${lbl.x}-${lbl.label}`}
                x={lbl.x}
                y={chart.height - 6}
                textAnchor="middle"
                className="fill-slate-400 dark:fill-slate-500 text-[10px]"
              >
                {lbl.label}
              </text>
            ))}
          </svg>
        </div>
      )}

      {/* Point Mood Legend */}
      <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-4 text-[11px] text-slate-500 dark:text-slate-400">
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 dark:bg-emerald-400" />
          <span>Happy day</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-amber-500 dark:bg-amber-400" />
          <span>Neutral day</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-rose-500 dark:bg-rose-400" />
          <span>Sad day</span>
        </span>
      </div>
    </section>
  );
}
