'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ApiError,
  apiDownload,
  apiFetch,
  apiFetchWithMeta,
  clearAuthTokens,
  getClientTimezoneParams,
  isAbortError,
  logoutSession,
} from '@/lib/api';
import {
  DRAFT_STORAGE_KEY,
  MOOD_OPTIONS,
  addUniqueTags,
  countWords,
  formatCalendarDateLabel,
  formatLocalDateParts,
} from '@/lib/journal';
import { formatWeatherTemp, getWeatherIcon } from '@/lib/analytics';
import { fetchCurrentWeatherWithFallback } from '@/lib/weather';
import type { UserProfile } from '@/types/auth';
import type { WeatherCurrentResponse } from '@/types/analytics';
import type {
  CalendarDaySummary,
  EmojiType,
  JournalCalendarResponse,
  JournalCreatePayload,
  JournalEntry,
  JournalStats,
  JournalUpdatePayload,
  TagListResponse,
  TagSummary,
} from '@/types/journal';
import DashboardHeader from '@/components/layout/DashboardHeader';
import JournalCalendar from '@/components/journal/JournalCalendar';
import EntryCard from '@/components/journal/EntryCard';
import WritingPrompts from '@/components/journal/WritingPrompts';
import TagInput from '@/components/journal/TagInput';
import AccountSettingsModal from '@/components/account/AccountSettingsModal';

const PAGE_LIMIT = 10;
const SEARCH_DEBOUNCE_MS = 300;
const DATE_PARAM_RE = /^\d{4}-\d{2}-\d{2}$/;

interface SavedDraft {
  title: string;
  content: string;
  emoji: EmojiType;
  tags: string[];
  weatherCondition?: string | null;
  weatherTempC?: number | null;
}

function isValidEmoji(val: unknown): val is EmojiType {
  return val === 'happy' || val === 'neutral' || val === 'sad';
}

function buildTimezoneSearchParams(): URLSearchParams {
  const { tz, tz_offset } = getClientTimezoneParams();
  return new URLSearchParams({
    tz,
    tz_offset: String(tz_offset),
  });
}

export default function JournalDashboardPage() {
  const router = useRouter();

  // User profile & Account Settings modal
  const [user, setUser] = useState<UserProfile | null>(null);
  const [isAccountModalOpen, setIsAccountModalOpen] = useState(false);

  // Entries & Pagination
  const [entries, setEntries] = useState<JournalEntry[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [hasReachedEnd, setHasReachedEnd] = useState(false);
  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [urlSynced, setUrlSynced] = useState(false);
  const [loadedFilterKey, setLoadedFilterKey] = useState<string | null>(null);
  const [isLoadingMore, setIsLoadingMore] = useState(false);

  // Stats, Tags, Calendar
  const [stats, setStats] = useState<JournalStats | null>(null);
  const [tags, setTags] = useState<TagSummary[]>([]);
  const [calendarDays, setCalendarDays] = useState<Record<string, CalendarDaySummary>>({});
  const [calendarMonth, setCalendarMonth] = useState<{ year: number; month: number }>(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() + 1 };
  });
  const [loadedCalendarKey, setLoadedCalendarKey] = useState<string | null>(null);

  // Composer, Weather & Draft Auto-save
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [selectedEmoji, setSelectedEmoji] = useState<EmojiType>('happy');
  const [composerTags, setComposerTags] = useState<string[]>([]);
  const [composerTagInput, setComposerTagInput] = useState('');
  const [weatherCondition, setWeatherCondition] = useState<string | null>(null);
  const [weatherTempC, setWeatherTempC] = useState<number | null>(null);
  const [isFetchingWeather, setIsFetchingWeather] = useState(false);
  const [weatherNotice, setWeatherNotice] = useState('');
  const [draftSaved, setDraftSaved] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Search, Filters & Export
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [moodFilter, setMoodFilter] = useState<EmojiType | null>(null);
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [error, setError] = useState('');

  // Refs
  const draftHydratedRef = useRef(false);
  const userEditedComposerRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const entriesRequestVersionRef = useRef(0);
  const weatherAbortRef = useRef<AbortController | null>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      weatherAbortRef.current?.abort();
    };
  }, []);

  const handleUnauthorized = useCallback(() => {
    clearAuthTokens();
    router.replace('/login');
  }, [router]);

  const buildEntriesEndpoint = useCallback(
    (page: number) => {
      const params = buildTimezoneSearchParams();
      params.set('page', String(page));
      params.set('limit', String(PAGE_LIMIT));
      if (debouncedQuery.trim()) {
        params.set('q', debouncedQuery.trim());
      }
      if (moodFilter) {
        params.set('emoji', moodFilter);
      }
      if (tagFilter) {
        params.set('tag', tagFilter);
      }
      if (selectedDate) {
        params.set('date', selectedDate);
      }
      return `/api/entries?${params.toString()}`;
    },
    [debouncedQuery, moodFilter, tagFilter, selectedDate]
  );

  // Debounce search query (300ms)
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(searchInput);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // Close export dropdown on outside click or Escape key
  useEffect(() => {
    if (!exportMenuOpen) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (
        exportMenuRef.current &&
        event.target instanceof Node &&
        !exportMenuRef.current.contains(event.target)
      ) {
        setExportMenuOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setExportMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [exportMenuOpen]);

  // Restore saved draft & initial URL deep-link filters (?q=...&tag=...) safely post-hydration
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;

      // Read deep-link query params from Analytics links (/journal?q=... or /journal?tag=...)
      try {
        const searchParams = new URLSearchParams(window.location.search);
        const qParam = searchParams.get('q')?.trim();
        const tagParam = searchParams.get('tag')?.trim();
        const emojiParam = searchParams.get('emoji')?.trim();
        const dateParam = searchParams.get('date')?.trim();

        if (qParam) {
          setSearchInput(qParam);
          setDebouncedQuery(qParam);
        }
        if (tagParam) {
          setTagFilter(tagParam.toLowerCase());
        }
        if (isValidEmoji(emojiParam)) {
          setMoodFilter(emojiParam);
        }
        if (dateParam && DATE_PARAM_RE.test(dateParam)) {
          setSelectedDate(dateParam);
        }
      } catch {
        // Ignore URL parsing issues
      } finally {
        setUrlSynced(true);
      }

      // Restore unsaved composer draft from localStorage
      try {
        const raw = localStorage.getItem(DRAFT_STORAGE_KEY);
        if (raw && !userEditedComposerRef.current) {
          const parsed = JSON.parse(raw) as Partial<SavedDraft>;
          const restoredTitle = typeof parsed.title === 'string' ? parsed.title : '';
          const restoredContent = typeof parsed.content === 'string' ? parsed.content : '';
          const restoredEmoji: EmojiType = isValidEmoji(parsed.emoji)
            ? parsed.emoji
            : 'happy';
          const restoredTags = Array.isArray(parsed.tags)
            ? parsed.tags.filter((t): t is string => typeof t === 'string')
            : [];
          const restoredWeather =
            typeof parsed.weatherCondition === 'string' && parsed.weatherCondition.trim()
              ? parsed.weatherCondition.trim()
              : null;
          const restoredTemp =
            typeof parsed.weatherTempC === 'number' && Number.isFinite(parsed.weatherTempC)
              ? parsed.weatherTempC
              : null;

          if (restoredTitle || restoredContent || restoredTags.length > 0 || restoredWeather) {
            setTitle(restoredTitle);
            setContent(restoredContent);
            setSelectedEmoji(restoredEmoji);
            setComposerTags(restoredTags);
            setWeatherCondition(restoredWeather);
            setWeatherTempC(restoredTemp);
            setDraftSaved(true);
          }
        }
      } catch {
        // Ignore malformed localStorage draft
      } finally {
        draftHydratedRef.current = true;
      }
    });
    return () => {
      active = false;
    };
  }, []);

  // Auto-save draft to localStorage whenever composer fields change
  useEffect(() => {
    if (!draftHydratedRef.current) return;

    const hasDraft = Boolean(
      title.trim() || content.trim() || composerTags.length > 0 || weatherCondition
    );

    try {
      if (hasDraft) {
        const draftPayload: SavedDraft = {
          title,
          content,
          emoji: selectedEmoji,
          tags: composerTags,
          weatherCondition,
          weatherTempC,
        };
        localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(draftPayload));
      } else {
        localStorage.removeItem(DRAFT_STORAGE_KEY);
      }
    } catch {
      // Ignore storage quota errors
    }

    const timer = setTimeout(() => {
      setDraftSaved(hasDraft);
    }, 150);

    return () => clearTimeout(timer);
  }, [title, content, selectedEmoji, composerTags, weatherCondition, weatherTempC]);

  // Refresh stats, tags, and current calendar month in parallel
  const refreshMetadata = useCallback(
    async (monthOverride?: { year: number; month: number }) => {
      const targetMonth = monthOverride ?? calendarMonth;
      const statsParams = buildTimezoneSearchParams();
      const calParams = buildTimezoneSearchParams();
      calParams.set('year', String(targetMonth.year));
      calParams.set('month', String(targetMonth.month));

      const [statsResult, tagsResult, calResult] = await Promise.allSettled([
        apiFetch<JournalStats>(`/api/entries/stats?${statsParams.toString()}`),
        apiFetch<TagListResponse>('/api/entries/tags'),
        apiFetch<JournalCalendarResponse>(`/api/entries/calendar?${calParams.toString()}`),
      ]);

      for (const result of [statsResult, tagsResult, calResult]) {
        if (
          result.status === 'rejected' &&
          result.reason instanceof ApiError &&
          result.reason.status === 401
        ) {
          handleUnauthorized();
          return;
        }
      }

      if (statsResult.status === 'fulfilled') {
        setStats(statsResult.value);
      }
      if (tagsResult.status === 'fulfilled') {
        setTags(tagsResult.value.tags ?? []);
      }
      if (calResult.status === 'fulfilled') {
        setCalendarDays(calResult.value.days ?? {});
        setLoadedCalendarKey(`${targetMonth.year}-${targetMonth.month}`);
      }
    },
    [calendarMonth, handleUnauthorized]
  );

  // 1. Auth guard, prefetch Analytics, & initial profile + stats + tags fetch
  useEffect(() => {
    const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
    if (!token) {
      router.replace('/login');
      return;
    }

    router.prefetch('/analytics');
    const controller = new AbortController();

    const loadInitialMeta = async () => {
      const statsParams = buildTimezoneSearchParams();
      const [meResult, statsResult, tagsResult] = await Promise.allSettled([
        apiFetch<UserProfile>('/api/auth/me', {
          signal: controller.signal,
        }),
        apiFetch<JournalStats>(`/api/entries/stats?${statsParams.toString()}`, {
          signal: controller.signal,
        }),
        apiFetch<TagListResponse>('/api/entries/tags', {
          signal: controller.signal,
        }),
      ]);

      if (controller.signal.aborted) return;

      for (const result of [meResult, statsResult, tagsResult]) {
        if (
          result.status === 'rejected' &&
          !isAbortError(result.reason) &&
          result.reason instanceof ApiError &&
          result.reason.status === 401
        ) {
          handleUnauthorized();
          return;
        }
      }

      if (meResult.status === 'fulfilled') {
        setUser(meResult.value);
      }
      if (statsResult.status === 'fulfilled') {
        setStats(statsResult.value);
      }
      if (tagsResult.status === 'fulfilled') {
        setTags(tagsResult.value.tags ?? []);
      }
    };

    void loadInitialMeta();

    return () => {
      controller.abort();
    };
  }, [router, handleUnauthorized]);

  // 2. Fetch monthly calendar data whenever viewed month changes
  useEffect(() => {
    const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
    if (!token) return;

    const controller = new AbortController();
    const { year, month } = calendarMonth;
    const monthKey = `${year}-${month}`;

    const loadCalendar = async () => {
      try {
        const params = buildTimezoneSearchParams();
        params.set('year', String(year));
        params.set('month', String(month));

        const data = await apiFetch<JournalCalendarResponse>(
          `/api/entries/calendar?${params.toString()}`,
          { signal: controller.signal }
        );

        if (controller.signal.aborted) return;
        setCalendarDays(data.days ?? {});
        setLoadedCalendarKey(monthKey);
      } catch (err: unknown) {
        if (isAbortError(err) || controller.signal.aborted) return;
        if (err instanceof ApiError && err.status === 401) {
          handleUnauthorized();
        } else {
          setLoadedCalendarKey(monthKey);
        }
      }
    };

    void loadCalendar();

    return () => {
      controller.abort();
    };
  }, [calendarMonth, handleUnauthorized]);

  // 3. Fetch paginated & filtered entries (waits for initial URL filter sync)
  const activeFilterKey = JSON.stringify([
    debouncedQuery.trim(),
    moodFilter,
    tagFilter,
    selectedDate,
    refreshNonce,
  ]);

  useEffect(() => {
    if (!urlSynced) return;
    const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
    if (!token) return;

    const controller = new AbortController();
    entriesRequestVersionRef.current += 1;

    const loadEntries = async () => {
      try {
        const result = await apiFetchWithMeta<JournalEntry[]>(
          buildEntriesEndpoint(1),
          { signal: controller.signal }
        );

        if (controller.signal.aborted) return;

        const totalHeader = result.headers.get('X-Total-Count');
        const parsedTotal = totalHeader !== null ? Number.parseInt(totalHeader, 10) : NaN;
        const nextTotal =
          Number.isFinite(parsedTotal) && parsedTotal >= 0
            ? parsedTotal
            : result.data.length;

        setEntries(result.data);
        setTotalCount(nextTotal);
        setCurrentPage(1);
        setHasReachedEnd(result.data.length === 0 || result.data.length >= nextTotal);
        setError('');
      } catch (err: unknown) {
        if (isAbortError(err) || controller.signal.aborted) return;
        if (err instanceof ApiError && err.status === 401) {
          handleUnauthorized();
        } else {
          setError(
            err instanceof Error
              ? err.message
              : 'Failed to load journal entries. Please try again.'
          );
        }
      } finally {
        if (!controller.signal.aborted) {
          setIsInitialLoading(false);
          setLoadedFilterKey(activeFilterKey);
        }
      }
    };

    void loadEntries();

    return () => {
      controller.abort();
    };
  }, [urlSynced, activeFilterKey, buildEntriesEndpoint, handleUnauthorized]);

  // Load More pagination handler
  const handleLoadMore = async () => {
    if (isLoadingMore || hasReachedEnd || entries.length >= totalCount) return;

    setIsLoadingMore(true);
    setError('');
    const requestVersion = entriesRequestVersionRef.current;
    const nextPage = currentPage + 1;

    try {
      const result = await apiFetchWithMeta<JournalEntry[]>(
        buildEntriesEndpoint(nextPage)
      );

      if (entriesRequestVersionRef.current !== requestVersion) {
        return;
      }

      const totalHeader = result.headers.get('X-Total-Count');
      const parsedTotal = totalHeader !== null ? Number.parseInt(totalHeader, 10) : NaN;
      const nextTotal =
        Number.isFinite(parsedTotal) && parsedTotal >= 0 ? parsedTotal : totalCount;

      setEntries((prev) => {
        const seenIds = new Set(prev.map((item) => item.id));
        const uniqueNew = result.data.filter((item) => !seenIds.has(item.id));
        return [...prev, ...uniqueNew];
      });
      if (Number.isFinite(parsedTotal) && parsedTotal >= 0) {
        setTotalCount(parsedTotal);
      }
      setCurrentPage(nextPage);
      if (
        result.data.length === 0 ||
        result.data.length < PAGE_LIMIT ||
        nextPage * PAGE_LIMIT >= nextTotal
      ) {
        setHasReachedEnd(true);
      }
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 401) {
        handleUnauthorized();
      } else {
        setError(
          err instanceof Error
            ? err.message
            : 'Failed to load more entries. Please try again.'
        );
      }
    } finally {
      setIsLoadingMore(false);
    }
  };

  // Opt-in geolocation weather attachment
  const handleAttachWeather = () => {
    if (isFetchingWeather) return;
    setWeatherNotice('');

    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setWeatherNotice(
        'Location detection is not supported in this browser. You can still save your entry without weather.'
      );
      return;
    }

    setIsFetchingWeather(true);

    navigator.geolocation.getCurrentPosition(
      async (position) => {
        if (!isMountedRef.current) return;
        weatherAbortRef.current?.abort();
        const controller = new AbortController();
        weatherAbortRef.current = controller;

        try {
          const lat = Number(position.coords.latitude.toFixed(4));
          const lon = Number(position.coords.longitude.toFixed(4));
          const weather = await fetchCurrentWeatherWithFallback(
            lat,
            lon,
            (endpoint, sig) =>
              apiFetch<WeatherCurrentResponse>(endpoint, {
                retry: false,
                timeoutMs: 12_000,
                signal: sig,
              }),
            controller.signal
          );
          if (!isMountedRef.current || controller.signal.aborted) return;
          userEditedComposerRef.current = true;
          setWeatherCondition(weather.condition);
          setWeatherTempC(weather.temperature_c);
          setWeatherNotice('');
        } catch (err: unknown) {
          if (isAbortError(err) || controller.signal.aborted || !isMountedRef.current) {
            return;
          }
          if (err instanceof ApiError && err.status === 401) {
            handleUnauthorized();
            return;
          }
          setWeatherNotice(
            'Weather service is temporarily unavailable. You can still save your entry without weather.'
          );
        } finally {
          if (weatherAbortRef.current === controller) {
            weatherAbortRef.current = null;
          }
          if (isMountedRef.current) {
            setIsFetchingWeather(false);
          }
        }
      },
      (geoErr) => {
        if (!isMountedRef.current) return;
        if (geoErr.code === 1) {
          setWeatherNotice(
            'Location permission was denied. You can still save your entry without weather.'
          );
        } else if (geoErr.code === 3) {
          setWeatherNotice(
            'Location request timed out. Please try again or continue without weather.'
          );
        } else {
          setWeatherNotice(
            'Could not detect your current location. You can still save your entry without weather.'
          );
        }
        setIsFetchingWeather(false);
      },
      { timeout: 8_000, maximumAge: 300_000 }
    );
  };

  const handleRemoveWeather = () => {
    userEditedComposerRef.current = true;
    setWeatherCondition(null);
    setWeatherTempC(null);
    setWeatherNotice('');
  };

  // Composer handlers
  const handleUsePrompt = (prompt: string) => {
    userEditedComposerRef.current = true;
    setContent((prev) => {
      const trimmed = prev.trimEnd();
      if (!trimmed) {
        return `> ${prompt}\n\n`;
      }
      return `${trimmed}\n\n> ${prompt}\n\n`;
    });
    textareaRef.current?.focus();
  };

  const handleClearDraft = () => {
    userEditedComposerRef.current = true;
    setTitle('');
    setContent('');
    setSelectedEmoji('happy');
    setComposerTags([]);
    setComposerTagInput('');
    setWeatherCondition(null);
    setWeatherTempC(null);
    setWeatherNotice('');
    setDraftSaved(false);
    try {
      localStorage.removeItem(DRAFT_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!content.trim() || isSubmitting) return;

    setIsSubmitting(true);
    setError('');

    const finalTags = composerTagInput.trim()
      ? addUniqueTags(composerTags, composerTagInput)
      : composerTags;

    try {
      const payload: JournalCreatePayload = {
        title: title.trim() ? title.trim() : null,
        content,
        emoji: selectedEmoji,
        tags: finalTags,
        ...(weatherCondition
          ? {
              weather_condition: weatherCondition,
              weather_temp_c: weatherTempC,
            }
          : {}),
      };

      await apiFetch<JournalEntry>('/api/entries', {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      handleClearDraft();
      setRefreshNonce((prev) => prev + 1);
      void refreshMetadata();
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 401) {
        handleUnauthorized();
      } else {
        setError(
          err instanceof Error
            ? err.message
            : 'Failed to save your journal entry. Please try again.'
        );
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  // Edit & Delete handlers passed to EntryCard
  const handleUpdateEntry = async (id: string, payload: JournalUpdatePayload) => {
    try {
      const updated = await apiFetch<JournalEntry>(`/api/entries/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setEntries((prev) => prev.map((item) => (item.id === id ? updated : item)));
      void refreshMetadata();
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 401) {
        handleUnauthorized();
        return;
      }
      throw err;
    }
  };

  const handleDeleteEntry = async (id: string) => {
    try {
      await apiFetch<void>(`/api/entries/${id}`, {
        method: 'DELETE',
      });
      setEntries((prev) => prev.filter((item) => item.id !== id));
      setTotalCount((prev) => Math.max(0, prev - 1));
      setRefreshNonce((prev) => prev + 1);
      void refreshMetadata();
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 401) {
        handleUnauthorized();
        return;
      }
      throw err;
    }
  };

  // Calendar & Date navigation handlers
  const handleMonthChange = useCallback((year: number, month: number) => {
    setCalendarMonth((prev) =>
      prev.year === year && prev.month === month ? prev : { year, month }
    );
  }, []);

  const handlePrevDay = () => {
    if (!selectedDate) return;
    const d = new Date(`${selectedDate}T00:00:00`);
    d.setDate(d.getDate() - 1);
    setSelectedDate(formatLocalDateParts(d));
  };

  const handleNextDay = () => {
    if (!selectedDate) return;
    const d = new Date(`${selectedDate}T00:00:00`);
    d.setDate(d.getDate() + 1);
    setSelectedDate(formatLocalDateParts(d));
  };

  const handleTagClick = (tag: string) => {
    setTagFilter((prev) => (prev === tag ? null : tag));
  };

  const handleClearFilters = () => {
    setSearchInput('');
    setDebouncedQuery('');
    setMoodFilter(null);
    setTagFilter(null);
    setSelectedDate(null);
    if (typeof window !== 'undefined' && window.location.search) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  };

  // Export & Print handlers
  const handleExport = async (format: 'markdown' | 'json') => {
    setExportMenuOpen(false);
    if (isExporting) return;

    setIsExporting(true);
    setError('');
    try {
      const params = buildTimezoneSearchParams();
      params.set('format', format);
      const todayStamp = formatLocalDateParts(new Date());
      const ext = format === 'markdown' ? 'md' : 'json';
      await apiDownload(
        `/api/entries/export?${params.toString()}`,
        `word-journal-${todayStamp}.${ext}`
      );
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 401) {
        handleUnauthorized();
      } else {
        setError(
          err instanceof Error
            ? err.message
            : 'Failed to export journal entries. Please try again.'
        );
      }
    } finally {
      setIsExporting(false);
    }
  };

  const handlePrint = () => {
    setExportMenuOpen(false);
    if (typeof window !== 'undefined') {
      window.print();
    }
  };

  const handleLogout = async () => {
    await logoutSession();
    router.push('/login');
  };

  // Derived values
  const composerWordCount = countWords(content);
  const hasComposerDraft = Boolean(
    title.trim() || content.trim() || composerTags.length > 0 || weatherCondition
  );
  const hasActiveFilters = Boolean(
    searchInput.trim() || moodFilter || tagFilter || selectedDate
  );
  const isFiltering =
    !isInitialLoading && loadedFilterKey !== null && loadedFilterKey !== activeFilterKey;
  const isLoadingCalendar =
    loadedCalendarKey !== `${calendarMonth.year}-${calendarMonth.month}`;
  const hasMoreEntries = !hasReachedEnd && entries.length < totalCount;
  const composerWeatherTemp = formatWeatherTemp(weatherTempC);

  const happyCount = stats?.mood_counts?.happy ?? 0;
  const neutralCount = stats?.mood_counts?.neutral ?? 0;
  const sadCount = stats?.mood_counts?.sad ?? 0;
  const currentStreak = stats?.current_streak ?? 0;
  const longestStreak = stats?.longest_streak ?? 0;
  const totalEntriesCount = stats?.total_entries ?? totalCount;
  const totalWordsCount = stats?.total_words ?? 0;

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 transition-colors">
      {/* Shared Header Navigation */}
      <DashboardHeader
        activeTab="journal"
        user={user}
        onOpenAccountSettings={() => setIsAccountModalOpen(true)}
        onSignOut={handleLogout}
      />

      {/* Print-only Document Header */}
      <div className="print-only max-w-6xl mx-auto px-4 pt-4 pb-3 border-b border-slate-300 mb-4">
        <h1 className="text-2xl font-bold text-slate-900">Word Journaling</h1>
        <p className="text-xs text-slate-600 mt-1">
          Showing {entries.length} of {totalCount}{' '}
          {totalCount === 1 ? 'entry' : 'entries'}
          {selectedDate ? ` · Date: ${formatCalendarDateLabel(selectedDate)}` : ''}
          {moodFilter ? ` · Mood: ${moodFilter}` : ''}
          {tagFilter ? ` · Tag: #${tagFilter}` : ''}
          {debouncedQuery.trim() ? ` · Search: "${debouncedQuery.trim()}"` : ''}
        </p>
      </div>

      {/* Main Content Layout */}
      <main className="print-full-width max-w-6xl mx-auto px-4 py-8 grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* Left Column: Composer, Calendar, Streak & Insights */}
        <div className="no-print lg:col-span-1 space-y-6">
          {/* Entry Composer Card */}
          <div className="bg-white dark:bg-slate-900 p-6 rounded-xl shadow-sm border border-slate-200 dark:border-slate-800 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-lg font-semibold text-slate-800 dark:text-slate-100">
                Write Today&apos;s Entry
              </h2>
              <div className="flex items-center gap-2">
                {draftSaved && (
                  <span
                    role="status"
                    aria-live="polite"
                    className="text-[11px] font-medium text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/70 px-2 py-0.5 rounded-full"
                  >
                    Draft saved
                  </span>
                )}
                {hasComposerDraft && (
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={handleClearDraft}
                    className="text-[11px] font-medium text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 transition disabled:opacity-50"
                  >
                    Clear draft
                  </button>
                )}
              </div>
            </div>

            <WritingPrompts onUsePrompt={handleUsePrompt} disabled={isSubmitting} />

            <form onSubmit={handleSubmit} className="space-y-4">
              {/* Optional Title */}
              <div>
                <label
                  htmlFor="composer-title"
                  className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1"
                >
                  Title{' '}
                  <span className="font-normal text-slate-400 dark:text-slate-500">
                    (optional)
                  </span>
                </label>
                <input
                  id="composer-title"
                  type="text"
                  maxLength={150}
                  disabled={isSubmitting}
                  value={title}
                  onChange={(e) => {
                    userEditedComposerRef.current = true;
                    setTitle(e.target.value);
                  }}
                  placeholder="Give your entry a title..."
                  className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800/70 text-sm text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition disabled:bg-slate-50 dark:disabled:bg-slate-800/40"
                />
              </div>

              {/* Mood Selector */}
              <div>
                <span className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-2">
                  How are you feeling?
                </span>
                <div className="grid grid-cols-3 gap-2">
                  {MOOD_OPTIONS.map((opt) => {
                    const isSelected = selectedEmoji === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={isSubmitting}
                        onClick={() => {
                          userEditedComposerRef.current = true;
                          setSelectedEmoji(opt.id);
                        }}
                        className={`flex flex-col items-center justify-center py-2 px-1 rounded-lg border text-xs font-medium transition-all ${
                          isSelected ? opt.activeColor : opt.color
                        }`}
                      >
                        <span className="text-2xl mb-0.5">{opt.emoji}</span>
                        <span>{opt.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Tag Chips Input */}
              <div>
                <label
                  htmlFor="composer-tags"
                  className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1"
                >
                  Tags{' '}
                  <span className="font-normal text-slate-400 dark:text-slate-500">
                    (optional)
                  </span>
                </label>
                <TagInput
                  id="composer-tags"
                  tags={composerTags}
                  onChange={(next) => {
                    userEditedComposerRef.current = true;
                    setComposerTags(next);
                  }}
                  inputValue={composerTagInput}
                  onInputValueChange={setComposerTagInput}
                  disabled={isSubmitting}
                  placeholder="e.g. gratitude, work (Enter or comma)"
                />
              </div>

              {/* Opt-in Weather Context */}
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                    Weather{' '}
                    <span className="font-normal text-slate-400 dark:text-slate-500">
                      (optional)
                    </span>
                  </span>

                  {weatherCondition ? (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs font-medium bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-800/70">
                      <span>{getWeatherIcon(weatherCondition)}</span>
                      <span>{weatherCondition}</span>
                      {composerWeatherTemp && (
                        <>
                          <span aria-hidden="true">•</span>
                          <span>{composerWeatherTemp}</span>
                        </>
                      )}
                      <button
                        type="button"
                        disabled={isSubmitting}
                        onClick={handleRemoveWeather}
                        aria-label="Remove attached weather"
                        className="ml-0.5 text-sky-500 dark:text-sky-400 hover:text-sky-900 dark:hover:text-sky-100 font-bold leading-none px-0.5"
                      >
                        &times;
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={isSubmitting || isFetchingWeather}
                      onClick={handleAttachWeather}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 hover:bg-sky-50 dark:hover:bg-sky-950/50 hover:border-sky-200 dark:hover:border-sky-800 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-sky-700 dark:hover:text-sky-300 transition disabled:opacity-50"
                    >
                      <span>🌤️</span>
                      <span>
                        {isFetchingWeather ? 'Detecting weather...' : 'Attach Weather'}
                      </span>
                    </button>
                  )}
                </div>

                {weatherNotice && (
                  <p
                    role="status"
                    aria-live="polite"
                    className="text-[11px] text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/60 rounded-lg px-2.5 py-1.5"
                  >
                    {weatherNotice}
                  </p>
                )}
              </div>

              {/* Content Textarea + Live Word Count */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label
                    htmlFor="composer-content"
                    className="block text-xs font-semibold text-slate-600 dark:text-slate-300"
                  >
                    Reflection
                  </label>
                  <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                    {composerWordCount} {composerWordCount === 1 ? 'word' : 'words'}
                  </span>
                </div>
                <textarea
                  ref={textareaRef}
                  id="composer-content"
                  rows={6}
                  maxLength={20000}
                  required
                  disabled={isSubmitting}
                  value={content}
                  onChange={(e) => {
                    userEditedComposerRef.current = true;
                    setContent(e.target.value);
                  }}
                  placeholder="How are you feeling today? Write freely—Markdown like **bold**, *italic*, headings, and lists is supported."
                  className="w-full p-3 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800/70 text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition text-sm resize-y disabled:bg-slate-50 dark:disabled:bg-slate-800/40"
                />
              </div>

              <button
                type="submit"
                disabled={isSubmitting || !content.trim()}
                className="w-full bg-indigo-600 hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-400 text-white font-medium py-2.5 rounded-lg transition text-sm disabled:opacity-50"
              >
                {isSubmitting ? 'Saving...' : 'Save Entry'}
              </button>
            </form>
          </div>

          {/* Interactive Monthly Mood Heatmap Calendar */}
          <JournalCalendar
            calendarDays={calendarDays}
            selectedDate={selectedDate}
            onSelectDate={setSelectedDate}
            onMonthChange={handleMonthChange}
            isLoading={isLoadingCalendar}
          />

          {/* Daily Writing Streak & Insights Card */}
          <div className="bg-gradient-to-br from-indigo-700 via-purple-700 to-indigo-900 dark:from-indigo-900 dark:via-purple-900 dark:to-slate-900 p-6 rounded-xl text-white shadow-lg border border-indigo-500/30 dark:border-indigo-500/40 relative overflow-hidden">
            <div className="absolute -right-4 -top-4 opacity-10 text-8xl pointer-events-none select-none">
              🔥
            </div>

            <div className="flex justify-between items-start gap-2 mb-3">
              <div>
                <span className="text-xs font-semibold uppercase tracking-wider text-indigo-200">
                  🔥 Daily Writing Streak
                </span>
                <div className="flex items-baseline gap-2 mt-1">
                  <span className="text-3xl font-extrabold text-amber-300">
                    {currentStreak}
                  </span>
                  <span className="text-sm font-medium text-slate-200">
                    {currentStreak === 1 ? 'Day' : 'Days'} in a row
                  </span>
                </div>
              </div>

              <div className="bg-amber-400/20 text-amber-300 text-xs px-2.5 py-1 rounded-full border border-amber-400/40 font-semibold flex items-center gap-1 shrink-0">
                <span>🏆 Best:</span>
                <span className="font-bold">
                  {longestStreak} {longestStreak === 1 ? 'day' : 'days'}
                </span>
              </div>
            </div>

            {/* Today status indicator */}
            <div className="mt-3 pt-3 border-t border-white/10">
              {stats?.wrote_today ? (
                <div className="flex items-center gap-2 text-xs text-emerald-300 font-medium bg-emerald-500/20 px-3 py-2 rounded-lg border border-emerald-500/30">
                  <span className="text-base">✅</span>
                  <span>Great job! You have already journaled today.</span>
                </div>
              ) : (
                <div className="flex items-center gap-2 text-xs text-amber-200 font-medium bg-amber-500/20 px-3 py-2 rounded-lg border border-amber-500/30">
                  <span className="text-base">⚡</span>
                  <span>Write a quick entry today to keep your streak going!</span>
                </div>
              )}
            </div>

            {/* Mood Counts & Word / Entry Totals */}
            <div className="mt-4 pt-3 border-t border-white/10 space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <div
                  className="flex items-center gap-2.5 bg-white/10 px-2.5 py-1 rounded-lg"
                  title="Mood breakdown across all entries"
                >
                  <span>😊 {happyCount}</span>
                  <span>😐 {neutralCount}</span>
                  <span>😢 {sadCount}</span>
                </div>
                <span className="font-mono text-indigo-200">
                  {totalEntriesCount}{' '}
                  {totalEntriesCount === 1 ? 'entry' : 'entries'}
                </span>
              </div>
              <div className="flex items-center justify-between text-indigo-200/90">
                <span>Total words written</span>
                <span className="font-mono font-semibold text-white">
                  {totalWordsCount.toLocaleString('en-US')}{' '}
                  {totalWordsCount === 1 ? 'word' : 'words'}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Right Column: Search/Filter/Export Toolbar & Journal Feed */}
        <div className="lg:col-span-2 space-y-4">
          {/* Feed Heading & Entry Count */}
          <div className="no-print flex flex-wrap justify-between items-center gap-2">
            <div className="flex items-center gap-2.5">
              <h2 className="text-lg font-semibold text-slate-800 dark:text-slate-100">
                Journal Entries
              </h2>
              {isFiltering && (
                <span className="text-xs text-indigo-600 dark:text-indigo-400 font-medium">
                  Updating...
                </span>
              )}
            </div>
            {!isInitialLoading && totalCount > 0 && (
              <span className="text-xs text-slate-500 dark:text-slate-400 font-medium">
                Showing {entries.length} of {totalCount}{' '}
                {totalCount === 1 ? 'entry' : 'entries'}
              </span>
            )}
          </div>

          {/* Search, Filter & Export Toolbar */}
          <div className="no-print bg-white dark:bg-slate-900 p-4 rounded-xl shadow-sm border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex flex-col sm:flex-row gap-2.5">
              {/* Debounced Search Input */}
              <div className="relative flex-1">
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-sm"
                >
                  🔍
                </span>
                <input
                  type="search"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Search entries by title or content..."
                  aria-label="Search journal entries"
                  className="w-full pl-9 pr-8 py-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800/70 text-sm text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition"
                />
                {searchInput && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchInput('');
                      setDebouncedQuery('');
                    }}
                    aria-label="Clear search"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 text-sm font-bold px-1"
                  >
                    &times;
                  </button>
                )}
              </div>

              {/* Export Dropdown Menu */}
              <div className="relative" ref={exportMenuRef}>
                <button
                  type="button"
                  disabled={isExporting}
                  onClick={() => setExportMenuOpen((prev) => !prev)}
                  aria-haspopup="menu"
                  aria-expanded={exportMenuOpen}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700/80 text-slate-700 dark:text-slate-200 text-sm font-medium transition disabled:opacity-50"
                >
                  <span>{isExporting ? 'Exporting...' : 'Export'}</span>
                  <span className="text-xs text-slate-400">▾</span>
                </button>

                {exportMenuOpen && (
                  <div
                    role="menu"
                    className="absolute right-0 mt-1.5 w-48 bg-white dark:bg-slate-900 rounded-xl shadow-lg border border-slate-200 dark:border-slate-700 py-1.5 z-30"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => void handleExport('markdown')}
                      className="w-full text-left px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 hover:text-indigo-700 dark:hover:text-indigo-300 transition flex items-center justify-between"
                    >
                      <span>Export Markdown</span>
                      <span className="text-[10px] font-mono text-slate-400 dark:text-slate-500">
                        .md
                      </span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => void handleExport('json')}
                      className="w-full text-left px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 hover:text-indigo-700 dark:hover:text-indigo-300 transition flex items-center justify-between"
                    >
                      <span>Export JSON</span>
                      <span className="text-[10px] font-mono text-slate-400 dark:text-slate-500">
                        .json
                      </span>
                    </button>
                    <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={handlePrint}
                      className="w-full text-left px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 hover:text-indigo-700 dark:hover:text-indigo-300 transition flex items-center justify-between"
                    >
                      <span>Print / Save PDF</span>
                      <span className="text-[10px] font-mono text-slate-400 dark:text-slate-500">
                        PDF
                      </span>
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Mood Filter Pills + Active Filters Clear */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setMoodFilter(null)}
                  className={`px-3 py-1 rounded-full text-xs font-semibold border transition ${
                    moodFilter === null
                      ? 'bg-slate-800 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-800 dark:border-slate-100'
                      : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700'
                  }`}
                >
                  All
                </button>
                {MOOD_OPTIONS.map((opt) => {
                  const isActive = moodFilter === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() =>
                        setMoodFilter((prev) => (prev === opt.id ? null : opt.id))
                      }
                      className={`inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-semibold border transition ${
                        isActive ? opt.activeColor : opt.color
                      }`}
                    >
                      <span>{opt.emoji}</span>
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>

              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={handleClearFilters}
                  className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:text-indigo-800 dark:hover:text-indigo-300 hover:underline transition"
                >
                  Clear filters
                </button>
              )}
            </div>

            {/* Tag Filter Chips */}
            {(tags.length > 0 || tagFilter) && (
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-semibold text-slate-400 dark:text-slate-500 mr-1">
                  Tags:
                </span>
                {tags.map((t) => {
                  const isActive = tagFilter === t.name;
                  return (
                    <button
                      key={t.name}
                      type="button"
                      onClick={() => handleTagClick(t.name)}
                      className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium border transition ${
                        isActive
                          ? 'bg-indigo-600 dark:bg-indigo-500 text-white border-indigo-600 dark:border-indigo-500'
                          : 'bg-slate-50 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 hover:text-indigo-700 dark:hover:text-indigo-300 hover:border-indigo-200 dark:hover:border-indigo-800'
                      }`}
                    >
                      <span>#{t.name}</span>
                      <span
                        className={`text-[10px] ${
                          isActive
                            ? 'text-indigo-100'
                            : 'text-slate-400 dark:text-slate-500'
                        }`}
                      >
                        {t.count}
                      </span>
                    </button>
                  );
                })}
                {tagFilter && !tags.some((t) => t.name === tagFilter) && (
                  <button
                    type="button"
                    onClick={() => setTagFilter(null)}
                    className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium border bg-indigo-600 dark:bg-indigo-500 text-white border-indigo-600 dark:border-indigo-500"
                  >
                    <span>#{tagFilter}</span>
                    <span>&times;</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Selected Date Filter Banner with Prev / Next Day Navigation */}
          {selectedDate && (
            <div className="no-print bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800/70 rounded-xl p-3.5 flex flex-wrap gap-3 justify-between items-center text-xs text-indigo-900 dark:text-indigo-200 shadow-sm">
              <div className="flex items-center gap-3">
                <span className="text-base">📅</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handlePrevDay}
                    className="flex items-center gap-1 px-2 py-1 rounded-lg bg-white dark:bg-slate-800 hover:bg-indigo-100 dark:hover:bg-slate-700 text-indigo-700 dark:text-indigo-300 font-bold border border-indigo-300 dark:border-indigo-700 transition shadow-xs"
                    title="Previous day"
                  >
                    <span>&lt;</span>
                    <span className="hidden sm:inline text-[11px] font-semibold">
                      Previous
                    </span>
                  </button>

                  <span className="text-center font-medium px-1">
                    Entries for{' '}
                    <strong className="font-bold text-indigo-950 dark:text-white">
                      {formatCalendarDateLabel(selectedDate)}
                    </strong>
                  </span>

                  <button
                    type="button"
                    onClick={handleNextDay}
                    className="flex items-center gap-1 px-2 py-1 rounded-lg bg-white dark:bg-slate-800 hover:bg-indigo-100 dark:hover:bg-slate-700 text-indigo-700 dark:text-indigo-300 font-bold border border-indigo-300 dark:border-indigo-700 transition shadow-xs"
                    title="Next day"
                  >
                    <span className="hidden sm:inline text-[11px] font-semibold">
                      Next
                    </span>
                    <span>&gt;</span>
                  </button>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedDate(null)}
                className="bg-white dark:bg-slate-800 hover:bg-indigo-100 dark:hover:bg-slate-700 text-indigo-700 dark:text-indigo-300 font-semibold px-3 py-1 rounded-lg border border-indigo-300 dark:border-indigo-700 transition shadow-xs ml-auto"
              >
                Show All Entries
              </button>
            </div>
          )}

          {error && (
            <div className="no-print bg-red-50 dark:bg-red-950/50 text-red-600 dark:text-red-300 text-sm p-4 rounded-lg border border-red-100 dark:border-red-900/60">
              {error}
            </div>
          )}

          {/* Entries Feed */}
          {isInitialLoading ? (
            <div className="text-center py-12 text-slate-500 dark:text-slate-400 text-sm">
              Loading your journal entries...
            </div>
          ) : entries.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 p-8 rounded-xl text-center border border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 text-sm space-y-3">
              <p>
                {selectedDate && !searchInput.trim() && !moodFilter && !tagFilter
                  ? `No journal entries found for ${formatCalendarDateLabel(selectedDate)}.`
                  : hasActiveFilters
                  ? 'No journal entries match your current search or filters.'
                  : 'No journal entries yet. Start writing your first reflection!'}
              </p>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={handleClearFilters}
                  className="no-print inline-block bg-indigo-600 hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-400 text-white font-medium px-4 py-1.5 rounded-lg text-xs transition"
                >
                  Clear all filters
                </button>
              )}
            </div>
          ) : (
            <>
              <div
                className={`space-y-4 transition-opacity ${
                  isFiltering ? 'opacity-60' : 'opacity-100'
                }`}
              >
                {entries.map((entry) => (
                  <EntryCard
                    key={entry.id}
                    entry={entry}
                    activeTag={tagFilter}
                    onTagClick={handleTagClick}
                    onUpdate={handleUpdateEntry}
                    onDelete={handleDeleteEntry}
                  />
                ))}
              </div>

              {/* Pagination Footer */}
              <div className="no-print pt-2 flex flex-col items-center gap-3">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Showing {entries.length} of {totalCount}{' '}
                  {totalCount === 1 ? 'entry' : 'entries'}
                </p>
                {hasMoreEntries && (
                  <button
                    type="button"
                    disabled={isLoadingMore}
                    onClick={() => void handleLoadMore()}
                    className="px-5 py-2 rounded-lg bg-white dark:bg-slate-900 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 text-xs font-semibold shadow-xs transition disabled:opacity-50"
                  >
                    {isLoadingMore ? 'Loading more...' : 'Load More'}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </main>

      {/* Account Settings Modal */}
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
