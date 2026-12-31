import type { EmojiType } from '@/types/journal';

export const DRAFT_STORAGE_KEY = 'word_journaling_draft_v1';

export interface MoodOption {
  id: EmojiType;
  emoji: string;
  label: string;
  color: string;
  activeColor: string;
  badgeClass: string;
  dotClass: string;
}

export const MOOD_OPTIONS: readonly MoodOption[] = [
  {
    id: 'happy',
    emoji: '😊',
    label: 'Happy',
    color:
      'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800/70 dark:hover:bg-emerald-900/50',
    activeColor:
      'bg-emerald-600 text-white border-emerald-700 shadow-sm scale-[1.02] dark:bg-emerald-600 dark:text-white dark:border-emerald-500',
    badgeClass:
      'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800/70',
    dotClass: 'bg-emerald-500 dark:bg-emerald-400',
  },
  {
    id: 'neutral',
    emoji: '😐',
    label: 'Neutral',
    color:
      'bg-amber-50 text-amber-700 border-amber-200 hover:bg-amber-100 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800/70 dark:hover:bg-amber-900/50',
    activeColor:
      'bg-amber-500 text-white border-amber-600 shadow-sm scale-[1.02] dark:bg-amber-600 dark:text-white dark:border-amber-500',
    badgeClass:
      'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800/70',
    dotClass: 'bg-amber-500 dark:bg-amber-400',
  },
  {
    id: 'sad',
    emoji: '😢',
    label: 'Sad',
    color:
      'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800/70 dark:hover:bg-rose-900/50',
    activeColor:
      'bg-rose-600 text-white border-rose-700 shadow-sm scale-[1.02] dark:bg-rose-600 dark:text-white dark:border-rose-500',
    badgeClass:
      'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800/70',
    dotClass: 'bg-rose-500 dark:bg-rose-400',
  },
] as const;

export function getMoodOption(emoji?: string | null): MoodOption {
  const found = MOOD_OPTIONS.find((opt) => opt.id === emoji);
  return found ?? MOOD_OPTIONS[1];
}

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) {
    return 0;
  }
  return trimmed.split(/\s+/).length;
}

export function normalizeTag(raw: string): string {
  return raw
    .trim()
    .replace(/^#+/, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .slice(0, 32);
}

export function addUniqueTags(existing: string[], rawInput: string): string[] {
  const parts = rawInput.split(',');
  const result = [...existing];
  const seen = new Set(existing);

  for (const part of parts) {
    const cleaned = normalizeTag(part);
    if (cleaned && !seen.has(cleaned) && result.length < 10) {
      seen.add(cleaned);
      result.push(cleaned);
    }
  }

  return result;
}

export function formatLocalDateParts(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatEntryTimestamp(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return isoString;
  }
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function formatCalendarDateLabel(dateStr: string): string {
  const date = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(date.getTime())) {
    return dateStr;
  }
  return date.toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
}

export function isEntryEdited(createdAt: string, updatedAt: string): boolean {
  const createdMs = new Date(createdAt).getTime();
  const updatedMs = new Date(updatedAt).getTime();
  if (Number.isNaN(createdMs) || Number.isNaN(updatedMs)) {
    return false;
  }
  return Math.abs(updatedMs - createdMs) > 5_000;
}
