'use client';

import { useEffect, useRef, useState } from 'react';
import type { CalendarDaySummary } from '@/types/journal';
import { formatLocalDateParts } from '@/lib/journal';
import { getCalendarHeatmapMeta } from '@/lib/calendar';

export interface JournalCalendarProps {
  calendarDays: Record<string, CalendarDaySummary>;
  selectedDate: string | null;
  onSelectDate: (date: string | null) => void;
  onMonthChange: (year: number, month: number) => void;
  isLoading?: boolean;
}

const DAYS_OF_WEEK = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

export default function JournalCalendar({
  calendarDays,
  selectedDate,
  onSelectDate,
  onMonthChange,
  isLoading = false,
}: JournalCalendarProps) {
  const [currentDate, setCurrentDate] = useState(() =>
    selectedDate ? new Date(`${selectedDate}T00:00:00`) : new Date()
  );
  const [prevSelectedDate, setPrevSelectedDate] = useState<string | null>(selectedDate);

  if (selectedDate !== prevSelectedDate) {
    setPrevSelectedDate(selectedDate);
    if (selectedDate) {
      const parsed = new Date(`${selectedDate}T00:00:00`);
      if (!Number.isNaN(parsed.getTime())) {
        setCurrentDate(parsed);
      }
    }
  }

  const year = currentDate.getFullYear();
  const monthIndex = currentDate.getMonth();
  const monthNumber = monthIndex + 1;

  const lastNotifiedRef = useRef<string>(`${year}-${monthNumber}`);

  useEffect(() => {
    const key = `${year}-${monthNumber}`;
    if (lastNotifiedRef.current !== key) {
      lastNotifiedRef.current = key;
      onMonthChange(year, monthNumber);
    }
  }, [year, monthNumber, onMonthChange]);

  const firstDayIndex = new Date(year, monthIndex, 1).getDay();
  const totalDays = new Date(year, monthIndex + 1, 0).getDate();

  const handlePrevMonth = () => {
    const next = new Date(year, monthIndex - 1, 1);
    const nextYear = next.getFullYear();
    const nextMonth = next.getMonth() + 1;
    lastNotifiedRef.current = `${nextYear}-${nextMonth}`;
    setCurrentDate(next);
    onMonthChange(nextYear, nextMonth);
  };

  const handleNextMonth = () => {
    const next = new Date(year, monthIndex + 1, 1);
    const nextYear = next.getFullYear();
    const nextMonth = next.getMonth() + 1;
    lastNotifiedRef.current = `${nextYear}-${nextMonth}`;
    setCurrentDate(next);
    onMonthChange(nextYear, nextMonth);
  };

  const handleToday = () => {
    const today = new Date();
    const todayYear = today.getFullYear();
    const todayMonth = today.getMonth() + 1;
    const todayStr = formatLocalDateParts(today);

    if (todayYear !== year || todayMonth !== monthNumber) {
      lastNotifiedRef.current = `${todayYear}-${todayMonth}`;
      setCurrentDate(today);
      onMonthChange(todayYear, todayMonth);
    } else {
      setCurrentDate(today);
    }

    if ((calendarDays[todayStr]?.count ?? 0) > 0) {
      onSelectDate(todayStr);
    }
  };

  const todayStr = formatLocalDateParts(new Date());

  const calendarCells: Array<{ day: number; dateStr: string } | null> = [];
  for (let i = 0; i < firstDayIndex; i++) {
    calendarCells.push(null);
  }
  for (let day = 1; day <= totalDays; day++) {
    const dateObj = new Date(year, monthIndex, day);
    calendarCells.push({ day, dateStr: formatLocalDateParts(dateObj) });
  }

  return (
    <div className="bg-white dark:bg-slate-900 p-5 rounded-xl shadow-sm border border-slate-200 dark:border-slate-800">
      {/* Header Month & Navigation */}
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-base font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
          <span>📅 Journal Calendar</span>
        </h3>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handlePrevMonth}
            className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 text-sm font-semibold transition"
            title="Previous month"
            aria-label="Previous month"
          >
            &lt;
          </button>
          <span className="text-xs font-semibold text-slate-700 dark:text-slate-200 min-w-[112px] text-center">
            {MONTH_NAMES[monthIndex]} {year}
          </span>
          <button
            type="button"
            onClick={handleNextMonth}
            className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 text-sm font-semibold transition"
            title="Next month"
            aria-label="Next month"
          >
            &gt;
          </button>
        </div>
      </div>

      {/* Days of Week Header */}
      <div className="grid grid-cols-7 gap-1 text-center mb-2">
        {DAYS_OF_WEEK.map((d, idx) => (
          <span
            key={d}
            className={`text-[11px] font-bold ${
              idx === 0 || idx === 6
                ? 'text-slate-400 dark:text-slate-500'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            {d}
          </span>
        ))}
      </div>

      {/* Calendar Heatmap Grid */}
      <div
        className={`grid grid-cols-7 gap-1 transition-opacity ${
          isLoading ? 'opacity-60' : 'opacity-100'
        }`}
      >
        {calendarCells.map((cell, index) => {
          if (!cell) {
            return <div key={`empty-${index}`} className="h-9" />;
          }

          const daySummary = calendarDays[cell.dateStr];
          const meta = getCalendarHeatmapMeta(cell.dateStr, daySummary);
          const isSelected = selectedDate === cell.dateStr;
          const isToday = cell.dateStr === todayStr;

          let btnStyle = meta.cellClass;

          if (isSelected && meta.hasEntry) {
            btnStyle = `${meta.cellClass} ring-2 ring-indigo-600 ring-offset-1 ring-offset-white dark:ring-indigo-400 dark:ring-offset-slate-900 font-bold scale-105 z-10`;
          } else if (isSelected) {
            btnStyle =
              'bg-indigo-600 dark:bg-indigo-500 text-white font-bold shadow-sm ring-2 ring-indigo-600 ring-offset-1 ring-offset-white dark:ring-indigo-400 dark:ring-offset-slate-900 scale-105 z-10';
          } else if (isToday && meta.hasEntry) {
            btnStyle = `${meta.cellClass} ring-1 ring-slate-500 dark:ring-slate-300`;
          } else if (isToday) {
            btnStyle =
              'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-bold border border-slate-300 dark:border-slate-600';
          }

          return (
            <button
              key={cell.dateStr}
              type="button"
              onClick={() => {
                if (isSelected) {
                  onSelectDate(null);
                } else {
                  onSelectDate(cell.dateStr);
                }
              }}
              className={`relative h-9 w-full rounded-lg text-xs flex flex-col items-center justify-center transition-all ${btnStyle}`}
              title={meta.tooltip}
              aria-label={meta.tooltip}
              aria-pressed={isSelected}
            >
              <span>{cell.day}</span>
              {meta.hasEntry && (
                <span
                  className={`w-1.5 h-1.5 rounded-full mt-0.5 ${
                    meta.intensity === 2 ? 'bg-current opacity-85' : meta.dotClass
                  }`}
                />
              )}
            </button>
          );
        })}
      </div>

      {/* Mood Heatmap Legend & Footer Actions */}
      <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2.5 text-xs text-slate-500 dark:text-slate-400">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="inline-flex items-center gap-1 text-[11px]">
              <span className="w-2.5 h-2.5 rounded-sm bg-emerald-200 dark:bg-emerald-600 border border-emerald-400 dark:border-emerald-500" />
              <span>Happy</span>
            </span>
            <span className="inline-flex items-center gap-1 text-[11px]">
              <span className="w-2.5 h-2.5 rounded-sm bg-amber-200 dark:bg-amber-600 border border-amber-400 dark:border-amber-500" />
              <span>Neutral</span>
            </span>
            <span className="inline-flex items-center gap-1 text-[11px]">
              <span className="w-2.5 h-2.5 rounded-sm bg-rose-200 dark:bg-rose-600 border border-rose-400 dark:border-rose-500" />
              <span>Sad</span>
            </span>
          </div>
          <span className="text-[10px] text-slate-400 dark:text-slate-500">
            Darker = 2+ entries
          </span>
        </div>

        <div className="flex items-center justify-between gap-2">
          <div>
            {selectedDate && (
              <button
                type="button"
                onClick={() => onSelectDate(null)}
                className="text-[11px] text-indigo-600 dark:text-indigo-400 hover:underline font-medium"
              >
                Clear Filter
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={handleToday}
            className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-400 transition"
          >
            Today
          </button>
        </div>
      </div>
    </div>
  );
}
