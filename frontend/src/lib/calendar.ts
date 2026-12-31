import type { CalendarDaySummary, EmojiType } from '../types/journal';

export type HeatmapIntensity = 0 | 1 | 2;

export interface CalendarHeatmapMeta {
  hasEntry: boolean;
  intensity: HeatmapIntensity;
  dominantMood: EmojiType | null;
  cellClass: string;
  dotClass: string;
  tooltip: string;
}

const SHORT_MONTH_NAMES = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

const MOOD_LABELS: Record<EmojiType, string> = {
  happy: 'Happy',
  neutral: 'Neutral',
  sad: 'Sad',
};

const MOOD_HEATMAP_STYLES: Record<
  EmojiType,
  { level1: string; level2: string; dot: string }
> = {
  happy: {
    level1:
      'bg-emerald-100 text-emerald-900 border border-emerald-200 font-semibold hover:bg-emerald-200/80 dark:bg-emerald-950/75 dark:text-emerald-200 dark:border-emerald-800/80 dark:hover:bg-emerald-900/75',
    level2:
      'bg-emerald-300 text-emerald-950 border border-emerald-400 font-bold hover:bg-emerald-400/80 dark:bg-emerald-600/85 dark:text-white dark:border-emerald-500 dark:hover:bg-emerald-600',
    dot: 'bg-emerald-600 dark:bg-emerald-300',
  },
  neutral: {
    level1:
      'bg-amber-100 text-amber-900 border border-amber-200 font-semibold hover:bg-amber-200/80 dark:bg-amber-950/75 dark:text-amber-200 dark:border-amber-800/80 dark:hover:bg-amber-900/75',
    level2:
      'bg-amber-300 text-amber-950 border border-amber-400 font-bold hover:bg-amber-400/80 dark:bg-amber-600/85 dark:text-white dark:border-amber-500 dark:hover:bg-amber-600',
    dot: 'bg-amber-600 dark:bg-amber-300',
  },
  sad: {
    level1:
      'bg-rose-100 text-rose-900 border border-rose-200 font-semibold hover:bg-rose-200/80 dark:bg-rose-950/75 dark:text-rose-200 dark:border-rose-800/80 dark:hover:bg-rose-900/75',
    level2:
      'bg-rose-300 text-rose-950 border border-rose-400 font-bold hover:bg-rose-400/80 dark:bg-rose-600/85 dark:text-white dark:border-rose-500 dark:hover:bg-rose-600',
    dot: 'bg-rose-600 dark:bg-rose-300',
  },
};

function formatShortDate(dateStr: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) {
    return dateStr;
  }
  const year = Number.parseInt(match[1], 10);
  const monthIdx = Number.parseInt(match[2], 10) - 1;
  const day = Number.parseInt(match[3], 10);
  if (monthIdx < 0 || monthIdx > 11 || day < 1 || day > 31) {
    return dateStr;
  }
  return `${SHORT_MONTH_NAMES[monthIdx]} ${day}, ${year}`;
}

function normalizeDominantMood(raw: unknown): EmojiType {
  if (raw === 'happy' || raw === 'neutral' || raw === 'sad') {
    return raw;
  }
  return 'neutral';
}

export function getCalendarHeatmapMeta(
  dateStr: string,
  summary?: CalendarDaySummary | null
): CalendarHeatmapMeta {
  const formattedDate = formatShortDate(dateStr);

  if (!summary || summary.count <= 0) {
    return {
      hasEntry: false,
      intensity: 0,
      dominantMood: null,
      cellClass:
        'hover:bg-slate-100 text-slate-700 dark:text-slate-300 dark:hover:bg-slate-800',
      dotClass: '',
      tooltip: formattedDate,
    };
  }

  const intensity: HeatmapIntensity = summary.count >= 2 ? 2 : 1;
  const dominantMood = normalizeDominantMood(summary.dominant_emoji);
  const moodStyle = MOOD_HEATMAP_STYLES[dominantMood];
  const cellClass = intensity === 2 ? moodStyle.level2 : moodStyle.level1;

  const entryLabel = `${summary.count} ${summary.count === 1 ? 'entry' : 'entries'}`;
  const parts: string[] = [entryLabel];

  if (typeof summary.word_count === 'number' && Number.isFinite(summary.word_count)) {
    const roundedWords = Math.max(0, Math.round(summary.word_count));
    parts.push(
      `${roundedWords.toLocaleString('en-US')} ${roundedWords === 1 ? 'word' : 'words'}`
    );
  }

  const moodDescription =
    summary.count >= 2
      ? `Mostly ${MOOD_LABELS[dominantMood]}`
      : MOOD_LABELS[dominantMood];
  parts.push(moodDescription);

  return {
    hasEntry: true,
    intensity,
    dominantMood,
    cellClass,
    dotClass: moodStyle.dot,
    tooltip: `${formattedDate} — ${parts.join(' • ')}`,
  };
}
