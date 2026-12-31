'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  ApiError,
  apiFetch,
  clearAuthTokens,
  getClientTimezoneParams,
  isAbortError,
  logoutSession,
} from '@/lib/api';
import {
  formatCalendarDateLabel,
  getMoodOption,
} from '@/lib/journal';
import {
  formatSentimentScore,
  getAnalyticsPeriodLabel,
  getSentimentBadgeMeta,
  getTrendBadgeMeta,
  getWeatherIcon,
  getWellbeingStateStyle,
  SENTIMENT_SCORE_BANDS,
  WELLBEING_STATE_THRESHOLDS,
} from '@/lib/analytics';
import type { UserProfile } from '@/types/auth';
import type {
  AnalyticsPeriod,
  WellbeingAnalyticsResponse,
} from '@/types/analytics';
import DashboardHeader from '@/components/layout/DashboardHeader';
import AccountSettingsModal from '@/components/account/AccountSettingsModal';
import SentimentTrendChart from '@/components/analytics/SentimentTrendChart';
import WritingActivityChart from '@/components/analytics/WritingActivityChart';

const MAX_CUSTOM_RANGE_DAYS = 731;

function toLocalIsoDate(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function getDefaultCustomRange(): { start: string; end: string } {
  const end = new Date();
  const start = new Date(end);
  start.setDate(start.getDate() - 29);
  return {
    start: toLocalIsoDate(start),
    end: toLocalIsoDate(end),
  };
}

function countInclusiveDays(startStr: string, endStr: string): number | null {
  const startMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(startStr);
  const endMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(endStr);
  if (!startMatch || !endMatch) return null;
  const startMs = Date.UTC(
    Number(startMatch[1]),
    Number(startMatch[2]) - 1,
    Number(startMatch[3])
  );
  const endMs = Date.UTC(
    Number(endMatch[1]),
    Number(endMatch[2]) - 1,
    Number(endMatch[3])
  );
  if (endMs < startMs) return -1;
  return Math.round((endMs - startMs) / 86_400_000) + 1;
}

function buildSummaryEndpoint(
  period: AnalyticsPeriod,
  customStart?: string,
  customEnd?: string
): string {
  const { tz, tz_offset } = getClientTimezoneParams();
  const params = new URLSearchParams({
    period,
    tz,
    tz_offset: String(tz_offset),
  });
  if (period === 'custom' && customStart && customEnd) {
    params.set('start_date', customStart);
    params.set('end_date', customEnd);
  }
  return `/api/analytics/summary?${params.toString()}`;
}

function percentOf(value: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((value / total) * 100);
}

export default function AnalyticsPage() {
  const router = useRouter();

  const [user, setUser] = useState<UserProfile | null>(null);
  const [isAccountModalOpen, setIsAccountModalOpen] = useState(false);

  const [period, setPeriod] = useState<AnalyticsPeriod>('week');
  const [customStartInput, setCustomStartInput] = useState<string>(() => getDefaultCustomRange().start);
  const [customEndInput, setCustomEndInput] = useState<string>(() => getDefaultCustomRange().end);
  const [appliedCustomRange, setAppliedCustomRange] = useState<{ start: string; end: string }>(() =>
    getDefaultCustomRange()
  );
  const [customRangeError, setCustomRangeError] = useState('');
  const [retryNonce, setRetryNonce] = useState(0);
  const [analytics, setAnalytics] = useState<WellbeingAnalyticsResponse | null>(null);
  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [loadedRequestKey, setLoadedRequestKey] = useState<string | null>(null);
  const [error, setError] = useState('');

  const handleUnauthorized = useCallback(() => {
    clearAuthTokens();
    router.replace('/login');
  }, [router]);

  // 1. Auth guard, prefetch Journal, and load user profile
  useEffect(() => {
    const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
    if (!token) {
      router.replace('/login');
      return;
    }

    router.prefetch('/journal');
    const controller = new AbortController();

    const loadProfile = async () => {
      try {
        const profile = await apiFetch<UserProfile>('/api/auth/me', {
          signal: controller.signal,
        });
        if (!controller.signal.aborted) {
          setUser(profile);
        }
      } catch (err: unknown) {
        if (isAbortError(err) || controller.signal.aborted) return;
        if (err instanceof ApiError && err.status === 401) {
          handleUnauthorized();
        }
      }
    };

    void loadProfile();

    return () => {
      controller.abort();
    };
  }, [router, handleUnauthorized]);

  // 2. Load wellbeing analytics for selected preset or custom range
  const activeRequestKey =
    period === 'custom'
      ? `custom-${appliedCustomRange.start}-${appliedCustomRange.end}-${retryNonce}`
      : `${period}-${retryNonce}`;

  useEffect(() => {
    const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
    if (!token) return;

    const controller = new AbortController();

    const loadSummary = async () => {
      try {
        const summary = await apiFetch<WellbeingAnalyticsResponse>(
          buildSummaryEndpoint(
            period,
            appliedCustomRange.start,
            appliedCustomRange.end
          ),
          { signal: controller.signal }
        );

        if (controller.signal.aborted) return;
        setAnalytics(summary);
        setError('');
      } catch (err: unknown) {
        if (isAbortError(err) || controller.signal.aborted) return;
        if (err instanceof ApiError && err.status === 401) {
          handleUnauthorized();
        } else {
          setError(
            err instanceof Error
              ? err.message
              : 'Failed to load wellbeing analytics. Please try again.'
          );
        }
      } finally {
        if (!controller.signal.aborted) {
          setIsInitialLoading(false);
          setLoadedRequestKey(activeRequestKey);
        }
      }
    };

    void loadSummary();

    return () => {
      controller.abort();
    };
  }, [period, appliedCustomRange.start, appliedCustomRange.end, activeRequestKey, handleUnauthorized]);

  const handleApplyCustomRange = (e: React.FormEvent) => {
    e.preventDefault();
    const span = countInclusiveDays(customStartInput, customEndInput);
    if (span === null) {
      setCustomRangeError('Please select both a valid start and end date.');
      return;
    }
    if (span < 1) {
      setCustomRangeError('Start date must be on or before end date.');
      return;
    }
    if (span > MAX_CUSTOM_RANGE_DAYS) {
      setCustomRangeError(`Custom range cannot exceed ${MAX_CUSTOM_RANGE_DAYS} days.`);
      return;
    }
    setCustomRangeError('');
    setAppliedCustomRange({ start: customStartInput, end: customEndInput });
  };

  const handleOpenJournalDate = useCallback(
    (dateStr: string) => {
      router.push(`/journal?date=${encodeURIComponent(dateStr)}`);
    },
    [router]
  );

  const handleLogout = async () => {
    await logoutSession();
    router.push('/login');
  };

  const isRefreshing =
    !isInitialLoading &&
    loadedRequestKey !== null &&
    loadedRequestKey !== activeRequestKey;

  const wellbeingStyle = getWellbeingStateStyle(analytics?.wellbeing_state.tone);
  const trendMeta = getTrendBadgeMeta(
    analytics?.trend_direction,
    analytics?.sentiment_delta
  );

  const moodTotal = analytics
    ? analytics.mood_distribution.happy +
      analytics.mood_distribution.neutral +
      analytics.mood_distribution.sad
    : 0;
  const sentimentTotal = analytics
    ? analytics.sentiment_distribution.positive +
      analytics.sentiment_distribution.neutral +
      analytics.sentiment_distribution.negative
    : 0;

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 transition-colors">
      <DashboardHeader
        activeTab="analytics"
        user={user}
        onOpenAccountSettings={() => setIsAccountModalOpen(true)}
        onSignOut={handleLogout}
      />

      <main className="max-w-6xl mx-auto px-4 py-8 space-y-6">
        {/* Page Heading & Period Toggle */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">
              Wellbeing Analytics
            </h1>
            <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
              {analytics
                ? `${formatCalendarDateLabel(analytics.start_date)} – ${formatCalendarDateLabel(analytics.end_date)}`
                : 'Track emotional trends, writing habits, and recurring themes.'}
            </p>
          </div>

          <div className="flex flex-col items-start sm:items-end gap-2 self-start sm:self-auto">
            <div className="flex items-center gap-3">
              {isRefreshing && (
                <span className="text-xs font-medium text-indigo-600 dark:text-indigo-400">
                  Updating...
                </span>
              )}
              <div
                role="group"
                aria-label="Analytics time period"
                className="inline-flex flex-wrap items-center p-1 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs gap-0.5"
              >
                {(
                  [
                    { id: 'week', label: 'Last 7 Days' },
                    { id: 'month', label: 'Last 30 Days' },
                    { id: '6months', label: 'Last 6 Months' },
                    { id: 'year', label: 'Last 1 Year' },
                    { id: 'custom', label: 'Custom' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={period === opt.id}
                    onClick={() => {
                      setCustomRangeError('');
                      setPeriod(opt.id);
                    }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                      period === opt.id
                        ? 'bg-indigo-600 dark:bg-indigo-500 text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {period === 'custom' && (
              <form
                onSubmit={handleApplyCustomRange}
                className="flex flex-wrap items-center gap-2 bg-white dark:bg-slate-900 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-800 shadow-xs"
              >
                <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
                  <span className="font-medium">From</span>
                  <input
                    type="date"
                    value={customStartInput}
                    max={customEndInput || undefined}
                    onChange={(e) => setCustomStartInput(e.target.value)}
                    aria-label="Custom range start date"
                    className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-100 text-xs outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </label>
                <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
                  <span className="font-medium">To</span>
                  <input
                    type="date"
                    value={customEndInput}
                    min={customStartInput || undefined}
                    onChange={(e) => setCustomEndInput(e.target.value)}
                    aria-label="Custom range end date"
                    className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-100 text-xs outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </label>
                <button
                  type="submit"
                  className="px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-400 text-white text-xs font-semibold transition"
                >
                  Apply
                </button>
                {customRangeError && (
                  <span className="w-full text-[11px] text-rose-600 dark:text-rose-400 font-medium">
                    {customRangeError}
                  </span>
                )}
              </form>
            )}
          </div>
        </div>

        {/* Retryable Error Banner */}
        {error && (
          <div className="bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300 text-sm p-4 rounded-xl border border-red-200 dark:border-red-900/60 flex flex-wrap items-center justify-between gap-3">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => setRetryNonce((prev) => prev + 1)}
              className="px-3.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 hover:bg-red-100 dark:hover:bg-red-900/40 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800 text-xs font-semibold transition"
            >
              Try again
            </button>
          </div>
        )}

        {/* Loading Skeleton */}
        {isInitialLoading ? (
          <div className="space-y-6 animate-pulse" aria-busy="true">
            <div className="bg-white dark:bg-slate-900 rounded-2xl p-6 border border-slate-200 dark:border-slate-800 space-y-4">
              <div className="h-6 w-40 rounded bg-slate-200 dark:bg-slate-800" />
              <div className="h-4 w-3/4 rounded bg-slate-200 dark:bg-slate-800" />
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-2">
                {[0, 1, 2, 3].map((k) => (
                  <div
                    key={k}
                    className="h-20 rounded-xl bg-slate-100 dark:bg-slate-800/70"
                  />
                ))}
              </div>
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="h-64 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800" />
              <div className="h-64 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800" />
            </div>
          </div>
        ) : analytics && analytics.total_entries === 0 ? (
          /* Welcoming Empty State */
          <section className="bg-white dark:bg-slate-900 rounded-2xl p-10 text-center border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
            <div className="text-4xl" aria-hidden="true">
              📝
            </div>
            <div className="space-y-1.5 max-w-md mx-auto">
              <span className="inline-flex items-center px-3 py-1 rounded-full text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                {analytics.wellbeing_state.label || 'No Data Yet'}
              </span>
              <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100 pt-1">
                No entries in the {getAnalyticsPeriodLabel(analytics.period, analytics.days)}
              </h2>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                {analytics.wellbeing_state.summary ||
                  'Start writing a short reflection to unlock sentiment trends, top themes, and personalized wellbeing insights.'}
              </p>
            </div>
            <div className="pt-2">
              <Link
                href="/journal"
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-400 text-white text-sm font-semibold transition shadow-xs"
              >
                <span>Write in Your Journal</span>
                <span aria-hidden="true">&rarr;</span>
              </Link>
            </div>
          </section>
        ) : analytics ? (
          <div
            className={`space-y-6 transition-opacity ${
              isRefreshing ? 'opacity-65' : 'opacity-100'
            }`}
          >
            {/* Wellbeing State Hero Card */}
            <section
              className={`bg-white dark:bg-slate-900 rounded-2xl p-6 shadow-sm border ${wellbeingStyle.cardBorderClass} space-y-5`}
            >
              <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
                <div className="space-y-2 max-w-2xl">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-xs font-bold ${wellbeingStyle.badgeClass}`}
                    >
                      <span>{wellbeingStyle.icon}</span>
                      <span>{analytics.wellbeing_state.label}</span>
                    </span>
                    <span
                      className={`inline-flex items-center px-2.5 py-1 rounded-full border text-xs font-medium ${trendMeta.badgeClass}`}
                    >
                      {trendMeta.label}
                    </span>
                  </div>
                  <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
                    {analytics.wellbeing_state.summary}
                  </p>
                </div>

                <div className="flex flex-row md:flex-col items-baseline md:items-end justify-between gap-1 bg-slate-50 dark:bg-slate-800/70 px-4 py-3 rounded-xl border border-slate-200/80 dark:border-slate-700/70 shrink-0">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Avg Sentiment
                  </span>
                  <span
                    className={`text-2xl font-extrabold font-mono ${wellbeingStyle.accentTextClass}`}
                  >
                    {formatSentimentScore(analytics.avg_sentiment)}
                  </span>
                </div>
              </div>

              {/* 4 KPI Tiles */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
                <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-800">
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    Entries
                  </p>
                  <p className="text-2xl font-bold text-slate-900 dark:text-slate-100 mt-1 font-mono">
                    {analytics.total_entries}
                  </p>
                  <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5">
                    in {getAnalyticsPeriodLabel(analytics.period, analytics.days)}
                  </p>
                </div>

                <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-800">
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    Active Days
                  </p>
                  <p className="text-2xl font-bold text-slate-900 dark:text-slate-100 mt-1 font-mono">
                    {analytics.active_days}
                    <span className="text-sm font-normal text-slate-400 dark:text-slate-500">
                      /{analytics.days}
                    </span>
                  </p>
                  <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5">
                    {percentOf(analytics.active_days, analytics.days)}% consistency
                  </p>
                </div>

                <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-800">
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    Total Words
                  </p>
                  <p className="text-2xl font-bold text-slate-900 dark:text-slate-100 mt-1 font-mono">
                    {analytics.total_words.toLocaleString('en-US')}
                  </p>
                  <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5">
                    words reflected
                  </p>
                </div>

                <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-800">
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    Avg Words / Entry
                  </p>
                  <p className="text-2xl font-bold text-slate-900 dark:text-slate-100 mt-1 font-mono">
                    {Math.round(analytics.avg_words_per_entry).toLocaleString('en-US')}
                  </p>
                  <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5">
                    average depth
                  </p>
                </div>
              </div>
            </section>

            {/* Key Reflections & Insights Card */}
            {analytics.insights.length > 0 && (
              <section className="bg-white dark:bg-slate-900 p-6 rounded-xl shadow-sm border border-slate-200 dark:border-slate-800 space-y-3">
                <h2 className="text-base font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
                  <span>✨</span>
                  <span>Key Reflections &amp; Insights</span>
                </h2>
                <ul className="space-y-2">
                  {analytics.insights.map((insight, idx) => (
                    <li
                      key={`${idx}-${insight.slice(0, 24)}`}
                      className="flex items-start gap-2.5 text-sm text-slate-700 dark:text-slate-300 leading-relaxed"
                    >
                      <span
                        aria-hidden="true"
                        className="mt-2 w-1.5 h-1.5 rounded-full bg-indigo-500 dark:bg-indigo-400 shrink-0"
                      />
                      <span>{insight}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {/* Sentiment Trend + Writing Activity Charts */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <SentimentTrendChart
                dailySeries={analytics.daily_series}
                period={analytics.period}
                days={analytics.days}
                onSelectDate={handleOpenJournalDate}
              />
              <WritingActivityChart
                dailySeries={analytics.daily_series}
                writingTime={analytics.writing_time_breakdown}
                onSelectDate={handleOpenJournalDate}
              />
            </div>

            {/* Mood vs NLP Sentiment Breakdown Card */}
            <section className="bg-white dark:bg-slate-900 p-6 rounded-xl shadow-sm border border-slate-200 dark:border-slate-800 space-y-4">
              <div>
                <h2 className="text-base font-bold text-slate-800 dark:text-slate-100">
                  Mood vs. NLP Sentiment Breakdown
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Comparing the mood you selected against automated language sentiment analysis
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-1">
                {/* Selected Mood Bars */}
                <div className="space-y-3">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Selected Mood
                  </h3>
                  {(
                    [
                      {
                        key: 'happy',
                        label: '😊 Happy',
                        count: analytics.mood_distribution.happy,
                        barClass: 'bg-emerald-500 dark:bg-emerald-400',
                      },
                      {
                        key: 'neutral',
                        label: '😐 Neutral',
                        count: analytics.mood_distribution.neutral,
                        barClass: 'bg-amber-500 dark:bg-amber-400',
                      },
                      {
                        key: 'sad',
                        label: '😢 Sad',
                        count: analytics.mood_distribution.sad,
                        barClass: 'bg-rose-500 dark:bg-rose-400',
                      },
                    ] as const
                  ).map((row) => {
                    const pct = percentOf(row.count, moodTotal);
                    return (
                      <div key={row.key} className="space-y-1">
                        <div className="flex justify-between text-xs">
                          <span className="font-medium text-slate-700 dark:text-slate-200">
                            {row.label}
                          </span>
                          <span className="font-mono text-slate-500 dark:text-slate-400">
                            {row.count} ({pct}%)
                          </span>
                        </div>
                        <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all ${row.barClass}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* NLP Sentiment Bars */}
                <div className="space-y-3">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    NLP Sentiment
                  </h3>
                  {(
                    [
                      {
                        key: 'positive',
                        label: 'Positive',
                        count: analytics.sentiment_distribution.positive,
                        barClass: 'bg-emerald-500 dark:bg-emerald-400',
                      },
                      {
                        key: 'neutral',
                        label: 'Neutral',
                        count: analytics.sentiment_distribution.neutral,
                        barClass: 'bg-slate-400 dark:bg-slate-500',
                      },
                      {
                        key: 'negative',
                        label: 'Negative',
                        count: analytics.sentiment_distribution.negative,
                        barClass: 'bg-rose-500 dark:bg-rose-400',
                      },
                    ] as const
                  ).map((row) => {
                    const pct = percentOf(row.count, sentimentTotal);
                    return (
                      <div key={row.key} className="space-y-1">
                        <div className="flex justify-between text-xs">
                          <span className="font-medium text-slate-700 dark:text-slate-200">
                            {row.label}
                          </span>
                          <span className="font-mono text-slate-500 dark:text-slate-400">
                            {row.count} ({pct}%)
                          </span>
                        </div>
                        <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all ${row.barClass}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Sentiment Score Scale Guide */}
              <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    What Sentiment Scores Mean (-1.00 to +1.00)
                  </h3>
                  <span className="text-[11px] text-slate-400 dark:text-slate-500">
                    Blends language tone (EN &amp; ID) with your selected mood
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  {SENTIMENT_SCORE_BANDS.map((band) => (
                    <div
                      key={band.label}
                      className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-800 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-full border text-[11px] font-semibold ${band.badgeClass}`}
                        >
                          {band.label}
                        </span>
                        <span className="text-[11px] font-mono font-semibold text-slate-600 dark:text-slate-300">
                          {band.range}
                        </span>
                      </div>
                      <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                        {band.description}
                      </p>
                    </div>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400 pt-1">
                  <span className="font-semibold text-slate-600 dark:text-slate-300">
                    Overall Wellbeing State:
                  </span>
                  {WELLBEING_STATE_THRESHOLDS.map((item) => (
                    <span key={item.label} className="inline-flex items-center gap-1">
                      <span className={`font-semibold ${item.toneClass}`}>
                        {item.label}
                      </span>
                      <span className="font-mono text-slate-400 dark:text-slate-500">
                        ({item.range})
                      </span>
                    </span>
                  ))}
                </div>
              </div>
            </section>

            {/* Themes/Tags + Weather Correlation */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Top Themes / Keywords & Top Tags */}
              <section className="bg-white dark:bg-slate-900 p-6 rounded-xl shadow-sm border border-slate-200 dark:border-slate-800 space-y-5">
                <div>
                  <h2 className="text-base font-bold text-slate-800 dark:text-slate-100">
                    Top Themes &amp; Tags
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Click any keyword or tag to open matching entries in your journal
                  </p>
                </div>

                {/* Top Keywords */}
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Frequent Keywords
                  </h3>
                  {analytics.top_keywords.length === 0 ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Write a bit more detail to surface recurring themes.
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {analytics.top_keywords.map((kw) => (
                        <Link
                          key={kw.word}
                          href={`/journal?q=${encodeURIComponent(kw.word)}`}
                          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/70 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 transition"
                        >
                          <span>{kw.word}</span>
                          <span className="text-[10px] font-mono text-indigo-500 dark:text-indigo-400">
                            {kw.count}
                          </span>
                        </Link>
                      ))}
                    </div>
                  )}
                </div>

                {/* Top Tags */}
                <div className="space-y-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Most Used Tags
                  </h3>
                  {analytics.top_tags.length === 0 ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Add tags to entries to group reflections by topic.
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {analytics.top_tags.map((tag) => (
                        <Link
                          key={tag.name}
                          href={`/journal?tag=${encodeURIComponent(tag.name)}`}
                          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 hover:text-indigo-700 dark:hover:text-indigo-300 hover:border-indigo-200 dark:hover:border-indigo-800 transition"
                        >
                          <span>#{tag.name}</span>
                          <span className="text-[10px] font-mono text-slate-400 dark:text-slate-500">
                            {tag.count}
                          </span>
                        </Link>
                      ))}
                    </div>
                  )}
                </div>
              </section>

              {/* Weather & Mood Correlation */}
              <section className="bg-white dark:bg-slate-900 p-6 rounded-xl shadow-sm border border-slate-200 dark:border-slate-800 space-y-4">
                <div>
                  <h2 className="text-base font-bold text-slate-800 dark:text-slate-100">
                    Weather &amp; Mood Correlation
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    How local weather conditions line up with your mood and sentiment
                  </p>
                </div>

                {analytics.weather_correlations.length === 0 ? (
                  <div className="p-6 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-dashed border-slate-200 dark:border-slate-700 text-center space-y-2">
                    <div className="text-2xl" aria-hidden="true">
                      🌤️
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-300 font-medium">
                      No weather data attached yet
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xs mx-auto">
                      Click &ldquo;Attach Weather&rdquo; in the journal composer to track how weather relates to your reflections.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {analytics.weather_correlations.map((item) => {
                      const mood = getMoodOption(item.dominant_emoji);
                      const sentimentLabel =
                        item.avg_sentiment >= 0.15
                          ? 'positive'
                          : item.avg_sentiment <= -0.15
                          ? 'negative'
                          : 'neutral';
                      const sentimentBadge = getSentimentBadgeMeta(
                        sentimentLabel,
                        item.avg_sentiment
                      );

                      return (
                        <div
                          key={item.condition}
                          className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-800"
                        >
                          <div className="flex items-center gap-2.5">
                            <span className="text-xl" aria-hidden="true">
                              {getWeatherIcon(item.condition)}
                            </span>
                            <div>
                              <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                                {item.condition}
                              </p>
                              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                                {item.entry_count}{' '}
                                {item.entry_count === 1 ? 'entry' : 'entries'}
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center gap-2">
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-mono font-medium ${sentimentBadge.badgeClass}`}
                              title={sentimentBadge.tooltip}
                            >
                              {formatSentimentScore(item.avg_sentiment)}
                            </span>
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-semibold ${mood.badgeClass}`}
                            >
                              <span>{mood.emoji}</span>
                              <span>{mood.label}</span>
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          </div>
        ) : null}
      </main>

      {user && isAccountModalOpen && (
        <AccountSettingsModal
          user={user}
          onClose={() => setIsAccountModalOpen(false)}
          onUserUpdated={(updated) => setUser(updated)}
          onUnauthorized={handleUnauthorized}
        />
      )}
    </div>
  );
}
