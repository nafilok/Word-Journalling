'use client';

import { useEffect, useRef, useState } from 'react';
import type { CalendarDaySummary } from '@/types/journal';
import { formatLocalDateParts, getMoodOption } from '@/lib/journal';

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
    <div className="bg-white p-5 rounded-xl shadow-sm border border-slate-200">
      {/* Header Month & Navigation */}
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-base font-bold text-slate-800 flex items-center gap-2">
          <span>📅 Journal Calendar</span>
        </h3>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handlePrevMonth}
            className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-600 text-sm font-semibold transition"
            title="Previous month"
            aria-label="Previous month"
          >
            &lt;
          </button>
          <span className="text-xs font-semibold text-slate-700 min-w-[112px] text-center">
            {MONTH_NAMES[monthIndex]} {year}
          </span>
          <button
            type="button"
            onClick={handleNextMonth}
            className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-600 text-sm font-semibold transition"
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
              idx === 0 || idx === 6 ? 'text-slate-400' : 'text-slate-500'
            }`}
          >
            {d}
          </span>
        ))}
      </div>

      {/* Calendar Grid */}
      <div
        className={`grid grid-cols-7 gap-1 transition-opacity ${
          isLoading ? 'opacity-60' : 'opacity-100'
        }`}
      >
        {calendarCells.map((cell, index) => {
          if (!cell) {
            return <div key={`empty-${index}`} className="h-8" />;
          }

          const daySummary = calendarDays[cell.dateStr];
          const hasEntry = Boolean(daySummary && daySummary.count > 0);
          const isSelected = selectedDate === cell.dateStr;
          const isToday = cell.dateStr === todayStr;
          const dominantMood = daySummary
            ? getMoodOption(daySummary.dominant_emoji)
            : null;

          let btnStyle = 'hover:bg-slate-100 text-slate-700';

          if (isSelected) {
            btnStyle = 'bg-indigo-600 text-white font-bold shadow-sm scale-105';
          } else if (hasEntry) {
            btnStyle =
              'bg-indigo-50 text-indigo-700 font-semibold border border-indigo-200 hover:bg-indigo-100';
          } else if (isToday) {
            btnStyle = 'bg-slate-100 text-slate-900 font-bold border border-slate-300';
          }

          const tooltip = hasEntry && daySummary && dominantMood
            ? `${MONTH_NAMES[monthIndex]} ${cell.day}, ${year} — ${daySummary.count} ${
                daySummary.count === 1 ? 'entry' : 'entries'
              } (${dominantMood.label})`
            : `${MONTH_NAMES[monthIndex]} ${cell.day}, ${year}`;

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
              className={`relative h-8 w-full rounded-lg text-xs flex flex-col items-center justify-center transition-all ${btnStyle}`}
              title={tooltip}
            >
              <span>{cell.day}</span>
              {hasEntry && (
                <span
                  className={`w-1.5 h-1.5 rounded-full mt-0.5 ${
                    isSelected
                      ? 'bg-white'
                      : dominantMood?.dotClass ?? 'bg-indigo-500'
                  }`}
                />
              )}
            </button>
          );
        })}
      </div>

      {/* Legend & Footer Action */}
      <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
        <div className="flex items-center gap-3">
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-indigo-50 border border-indigo-200" />
            <span className="text-[11px]">Has entry</span>
          </span>
          {selectedDate && (
            <button
              type="button"
              onClick={() => onSelectDate(null)}
              className="text-[11px] text-indigo-600 hover:underline font-medium"
            >
              Clear Filter
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={handleToday}
          className="text-[11px] font-semibold text-slate-600 hover:text-indigo-600 transition"
        >
          Today
        </button>
      </div>
    </div>
  );
}
