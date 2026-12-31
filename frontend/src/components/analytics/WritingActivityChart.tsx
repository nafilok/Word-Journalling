'use client';

import { useState } from 'react';
import type {
  DailyAnalyticsPoint,
  WritingTimeBreakdown,
  WritingTimeWindow,
} from '@/types/analytics';
import { buildWordActivityBars } from '@/lib/analytics';

export interface WritingActivityChartProps {
  dailySeries: DailyAnalyticsPoint[];
  writingTime: WritingTimeBreakdown;
  onSelectDate?: (date: string) => void;
}

const TIME_WINDOWS: ReadonlyArray<{
  key: WritingTimeWindow;
  label: string;
  range: string;
  icon: string;
}> = [
  { key: 'morning', label: 'Morning', range: '5am–12pm', icon: '🌅' },
  { key: 'afternoon', label: 'Afternoon', range: '12pm–5pm', icon: '☀️' },
  { key: 'evening', label: 'Evening', range: '5pm–9pm', icon: '🌇' },
  { key: 'night', label: 'Night', range: '9pm–5am', icon: '🌙' },
];

export default function WritingActivityChart({
  dailySeries,
  writingTime,
  onSelectDate,
}: WritingActivityChartProps) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const chart = buildWordActivityBars(dailySeries);
  const activeBar = hoveredIdx !== null ? chart.bars[hoveredIdx] ?? null : null;
  const totalWindowEntries =
    writingTime.morning +
    writingTime.afternoon +
    writingTime.evening +
    writingTime.night;

  const midY = Number(((chart.paddingTop + chart.baselineY) / 2).toFixed(2));
  const displayMax = Math.max(10, chart.maxWords);

  return (
    <section className="bg-white dark:bg-slate-900 p-6 rounded-xl shadow-sm border border-slate-200 dark:border-slate-800 flex flex-col justify-between space-y-5">
      <div>
        <div className="flex flex-wrap items-start justify-between gap-2 mb-4">
          <div>
            <h2 className="text-base font-bold text-slate-800 dark:text-slate-100">
              Writing Activity &amp; Habits
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Daily word volume and your favorite writing hours
            </p>
          </div>

          <div className="min-h-[26px] flex items-center">
            {activeBar ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-indigo-50 dark:bg-indigo-950/60 text-indigo-800 dark:text-indigo-200 border border-indigo-200 dark:border-indigo-800/70">
                <strong>{activeBar.shortDate}</strong>
                <span aria-hidden="true">·</span>
                <span className="font-mono">
                  {activeBar.wordCount.toLocaleString('en-US')}{' '}
                  {activeBar.wordCount === 1 ? 'word' : 'words'}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {activeBar.entryCount}{' '}
                  {activeBar.entryCount === 1 ? 'entry' : 'entries'}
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
                  ? 'Hover for details · click a bar to view entries'
                  : 'Hover or focus a bar for details'}
              </span>
            )}
          </div>
        </div>

        {/* Daily Words SVG Bar Chart */}
        {chart.bars.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/40 rounded-lg border border-dashed border-slate-200 dark:border-slate-700">
            No writing activity recorded yet.
          </div>
        ) : (
          <div className="w-full overflow-x-auto">
            <svg
              viewBox={`0 0 ${chart.width} ${chart.height}`}
              role="img"
              aria-label="Daily word count bar chart"
              className="w-full h-auto min-w-[320px] select-none"
              onMouseLeave={() => setHoveredIdx(null)}
            >
              {/* Grid lines */}
              <line
                x1={chart.paddingX}
                y1={chart.paddingTop}
                x2={chart.width - chart.paddingX}
                y2={chart.paddingTop}
                className="stroke-slate-200 dark:stroke-slate-800"
                strokeWidth="1"
              />
              <line
                x1={chart.paddingX}
                y1={midY}
                x2={chart.width - chart.paddingX}
                y2={midY}
                className="stroke-slate-200 dark:stroke-slate-800"
                strokeWidth="1"
                strokeDasharray="3 3"
              />
              <line
                x1={chart.paddingX}
                y1={chart.baselineY}
                x2={chart.width - chart.paddingX}
                y2={chart.baselineY}
                className="stroke-slate-300 dark:stroke-slate-700"
                strokeWidth="1.25"
              />

              {/* Y-axis labels */}
              <text
                x={chart.paddingX - 6}
                y={chart.paddingTop + 4}
                textAnchor="end"
                className="fill-slate-400 dark:fill-slate-500 text-[10px] font-mono"
              >
                {displayMax}
              </text>
              <text
                x={chart.paddingX - 6}
                y={midY + 3}
                textAnchor="end"
                className="fill-slate-400 dark:fill-slate-500 text-[10px] font-mono"
              >
                {Math.round(displayMax / 2)}
              </text>
              <text
                x={chart.paddingX - 6}
                y={chart.baselineY + 3}
                textAnchor="end"
                className="fill-slate-400 dark:fill-slate-500 text-[10px] font-mono"
              >
                0
              </text>

              {/* Bars */}
              {chart.bars.map((bar, idx) => {
                const isActive = hoveredIdx === idx;
                return (
                  <g key={bar.date}>
                    {bar.barHeight > 0 ? (
                      <rect
                        x={bar.x}
                        y={bar.y}
                        width={bar.barWidth}
                        height={bar.barHeight}
                        rx="3"
                        className={
                          isActive
                            ? 'fill-indigo-600 dark:fill-indigo-300 transition-colors'
                            : 'fill-indigo-500/80 dark:fill-indigo-400/80 transition-colors'
                        }
                      />
                    ) : (
                      <rect
                        x={bar.x}
                        y={chart.baselineY - 2}
                        width={bar.barWidth}
                        height={2}
                        rx="1"
                        className="fill-slate-200 dark:fill-slate-800"
                      />
                    )}
                    {/* Full-column invisible interactive hit region */}
                    <rect
                      x={Number((bar.centerX - Math.max(bar.barWidth + 2, bar.slotWidth) / 2).toFixed(2))}
                      y={chart.paddingTop}
                      width={Number(Math.max(bar.barWidth + 2, bar.slotWidth).toFixed(2))}
                      height={chart.baselineY - chart.paddingTop}
                      fill="transparent"
                      tabIndex={0}
                      role="button"
                      aria-label={`${bar.shortDate}: ${bar.wordCount} ${bar.wordCount === 1 ? 'word' : 'words'}, ${bar.entryCount} ${bar.entryCount === 1 ? 'entry' : 'entries'}${onSelectDate ? '. Click to open entries for this date' : ''}`}
                      onMouseEnter={() => setHoveredIdx(idx)}
                      onFocus={() => setHoveredIdx(idx)}
                      onBlur={() => setHoveredIdx(null)}
                      onClick={() => onSelectDate?.(bar.date)}
                      onKeyDown={(e) => {
                        if ((e.key === 'Enter' || e.key === ' ') && onSelectDate) {
                          e.preventDefault();
                          onSelectDate(bar.date);
                        }
                      }}
                      className="cursor-pointer outline-none"
                    />
                  </g>
                );
              })}

              {/* X-axis labels */}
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
      </div>

      {/* Time-of-Day Breakdown */}
      <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
        <div className="flex items-center justify-between text-xs">
          <span className="font-semibold text-slate-700 dark:text-slate-200">
            Writing Time of Day
          </span>
          {writingTime.peak_window && (
            <span className="text-[11px] font-medium text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800/70 px-2 py-0.5 rounded-full capitalize">
              Peak: {writingTime.peak_window}
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {TIME_WINDOWS.map((win) => {
            const count = writingTime[win.key];
            const pct =
              totalWindowEntries > 0 ? Math.round((count / totalWindowEntries) * 100) : 0;
            const isPeak = writingTime.peak_window === win.key && count > 0;

            return (
              <div
                key={win.key}
                className={`p-2.5 rounded-lg border transition ${
                  isPeak
                    ? 'bg-indigo-50/70 dark:bg-indigo-950/40 border-indigo-200 dark:border-indigo-800/70'
                    : 'bg-slate-50/70 dark:bg-slate-800/40 border-slate-200/80 dark:border-slate-800'
                }`}
              >
                <div className="flex items-center justify-between text-xs mb-1.5">
                  <span className="font-medium text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                    <span>{win.icon}</span>
                    <span>{win.label}</span>
                    <span className="text-[10px] text-slate-400 dark:text-slate-500">
                      {win.range}
                    </span>
                  </span>
                  <span className="font-mono text-[11px] text-slate-600 dark:text-slate-300">
                    {count} ({pct}%)
                  </span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${
                      isPeak
                        ? 'bg-indigo-600 dark:bg-indigo-400'
                        : 'bg-slate-400 dark:bg-slate-500'
                    }`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
