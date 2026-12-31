import type {
  AnalyticsPeriod,
  DailyAnalyticsPoint,
  SentimentLabel,
  TrendDirection,
  WellbeingTone,
} from '../types/analytics';
import type { EmojiType } from '../types/journal';

const SHORT_MONTH_NAMES = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

export function formatShortChartDate(dateStr: string, includeYear = false): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) {
    return dateStr;
  }
  const yearShort = match[1].slice(2);
  const monthIdx = Number.parseInt(match[2], 10) - 1;
  const day = Number.parseInt(match[3], 10);
  if (monthIdx < 0 || monthIdx > 11 || day < 1 || day > 31) {
    return dateStr;
  }
  if (includeYear) {
    return `${SHORT_MONTH_NAMES[monthIdx]} ${day} '${yearShort}`;
  }
  return `${SHORT_MONTH_NAMES[monthIdx]} ${day}`;
}

export function getAnalyticsPeriodLabel(period: AnalyticsPeriod, days?: number): string {
  switch (period) {
    case 'week':
      return 'last 7 days';
    case 'month':
      return 'last 30 days';
    case '6months':
      return 'last 6 months';
    case 'year':
      return 'last 1 year';
    case 'custom':
    default:
      if (days === 1) return 'selected day';
      return days ? `selected ${days}-day range` : 'selected range';
  }
}

export interface SentimentScoreBand {
  range: string;
  label: string;
  description: string;
  badgeClass: string;
}

export const SENTIMENT_SCORE_BANDS: ReadonlyArray<SentimentScoreBand> = [
  {
    range: '+0.15 to +1.00',
    label: 'Positive',
    description:
      'Upbeat, grateful, calm, or energized reflections. Scores above +0.50 indicate a strongly positive tone.',
    badgeClass:
      'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800/70',
  },
  {
    range: '-0.14 to +0.14',
    label: 'Neutral',
    description:
      'Balanced, reflective, or factual writing with a steady mix of feelings and low emotional charge.',
    badgeClass:
      'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
  },
  {
    range: '-1.00 to -0.15',
    label: 'Negative',
    description:
      'Stressed, tired, sad, or challenging days. Scores at or below -0.50 reflect heavier emotional weight.',
    badgeClass:
      'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800/70',
  },
];

export const WELLBEING_STATE_THRESHOLDS: ReadonlyArray<{
  range: string;
  label: string;
  toneClass: string;
}> = [
  {
    range: '≥ +0.25',
    label: 'Thriving',
    toneClass: 'text-emerald-700 dark:text-emerald-300',
  },
  {
    range: '0.00 to +0.24',
    label: 'Balanced',
    toneClass: 'text-indigo-700 dark:text-indigo-300',
  },
  {
    range: '-0.24 to -0.01',
    label: 'Reflective',
    toneClass: 'text-slate-700 dark:text-slate-300',
  },
  {
    range: '≤ -0.25',
    label: 'Needs Care',
    toneClass: 'text-amber-700 dark:text-amber-300',
  },
];

export function formatSentimentScore(score: number | null | undefined): string {
  if (score === null || score === undefined || !Number.isFinite(score)) {
    return '—';
  }
  const clamped = Math.max(-1, Math.min(1, score));
  const rounded = Math.round(clamped * 100) / 100;
  const normalized = rounded === 0 ? 0 : rounded;
  if (normalized > 0) {
    return `+${normalized.toFixed(2)}`;
  }
  return normalized.toFixed(2);
}

export interface SentimentBadgeMeta {
  label: string;
  badgeClass: string;
  dotClass: string;
  textClass: string;
  tooltip: string;
}

export function getSentimentBadgeMeta(
  label?: SentimentLabel | string | null,
  score?: number | null
): SentimentBadgeMeta {
  const formattedScore =
    score !== null && score !== undefined && Number.isFinite(score)
      ? formatSentimentScore(score)
      : null;

  switch (label) {
    case 'positive':
      return {
        label: 'Positive',
        badgeClass:
          'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800/70',
        dotClass: 'bg-emerald-500 dark:bg-emerald-400',
        textClass: 'text-emerald-700 dark:text-emerald-300',
        tooltip: formattedScore
          ? `NLP Sentiment: Positive (${formattedScore})`
          : 'NLP Sentiment: Positive',
      };
    case 'negative':
      return {
        label: 'Negative',
        badgeClass:
          'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800/70',
        dotClass: 'bg-rose-500 dark:bg-rose-400',
        textClass: 'text-rose-700 dark:text-rose-300',
        tooltip: formattedScore
          ? `NLP Sentiment: Negative (${formattedScore})`
          : 'NLP Sentiment: Negative',
      };
    case 'neutral':
    default:
      return {
        label: 'Neutral',
        badgeClass:
          'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
        dotClass: 'bg-slate-400 dark:bg-slate-500',
        textClass: 'text-slate-600 dark:text-slate-300',
        tooltip: formattedScore
          ? `NLP Sentiment: Neutral (${formattedScore})`
          : 'NLP Sentiment: Neutral',
      };
  }
}

export function getWeatherIcon(condition?: string | null): string {
  const normalized = (condition ?? '').trim().toLowerCase();
  if (!normalized) return '🌤️';
  if (normalized.includes('thunder') || normalized.includes('storm')) return '⛈️';
  if (normalized.includes('snow') || normalized.includes('sleet')) return '❄️';
  if (normalized.includes('drizzle')) return '🌦️';
  if (normalized.includes('rain') || normalized.includes('shower')) return '🌧️';
  if (normalized.includes('fog') || normalized.includes('mist')) return '🌫️';
  if (normalized.includes('partly')) return '⛅';
  if (normalized.includes('cloud') || normalized.includes('overcast')) return '☁️';
  if (normalized.includes('clear') || normalized.includes('sun')) return '☀️';
  return '🌤️';
}

export function formatWeatherTemp(tempC?: number | null): string | null {
  if (typeof tempC !== 'number' || !Number.isFinite(tempC)) {
    return null;
  }
  const rounded = Math.round(tempC);
  return `${rounded === 0 ? 0 : rounded}°C`;
}

export interface WellbeingStateStyle {
  icon: string;
  badgeClass: string;
  cardBorderClass: string;
  accentTextClass: string;
}

export function getWellbeingStateStyle(
  tone?: WellbeingTone | string | null
): WellbeingStateStyle {
  switch (tone) {
    case 'positive':
      return {
        icon: '🌟',
        badgeClass:
          'bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-950/70 dark:text-emerald-300 dark:border-emerald-800/80',
        cardBorderClass: 'border-emerald-200/80 dark:border-emerald-900/70',
        accentTextClass: 'text-emerald-700 dark:text-emerald-300',
      };
    case 'caution':
      return {
        icon: '💛',
        badgeClass:
          'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950/70 dark:text-amber-300 dark:border-amber-800/80',
        cardBorderClass: 'border-amber-200/80 dark:border-amber-900/70',
        accentTextClass: 'text-amber-700 dark:text-amber-300',
      };
    case 'neutral':
      return {
        icon: '🌿',
        badgeClass:
          'bg-indigo-100 text-indigo-800 border-indigo-200 dark:bg-indigo-950/70 dark:text-indigo-300 dark:border-indigo-800/80',
        cardBorderClass: 'border-indigo-200/80 dark:border-indigo-900/70',
        accentTextClass: 'text-indigo-700 dark:text-indigo-300',
      };
    case 'empty':
    default:
      return {
        icon: '📝',
        badgeClass:
          'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
        cardBorderClass: 'border-slate-200 dark:border-slate-800',
        accentTextClass: 'text-slate-700 dark:text-slate-300',
      };
  }
}

export interface TrendBadgeMeta {
  label: string;
  badgeClass: string;
}

export function getTrendBadgeMeta(
  direction?: TrendDirection | string | null,
  delta?: number | null
): TrendBadgeMeta {
  const deltaStr = formatSentimentScore(delta);
  switch (direction) {
    case 'improving':
      return {
        label: `↗ Improving (${deltaStr} vs prior)`,
        badgeClass:
          'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800/70',
      };
    case 'declining':
      return {
        label: `↘ Lower (${deltaStr} vs prior)`,
        badgeClass:
          'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800/70',
      };
    case 'steady':
      return {
        label: `→ Steady (${deltaStr} vs prior)`,
        badgeClass:
          'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-300 dark:border-indigo-800/70',
      };
    case 'insufficient_data':
    default:
      return {
        label: 'No prior period comparison yet',
        badgeClass:
          'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700',
      };
  }
}

export interface SentimentChartPoint {
  index: number;
  date: string;
  shortDate: string;
  entryCount: number;
  wordCount: number;
  avgSentiment: number;
  dominantEmoji: EmojiType | null;
  x: number;
  y: number;
}

export interface ChartAxisLabel {
  x: number;
  label: string;
}

export interface SentimentChartGeometry {
  width: number;
  height: number;
  paddingX: number;
  paddingY: number;
  zeroY: number;
  points: SentimentChartPoint[];
  linePath: string;
  areaPath: string;
  xAxisLabels: ChartAxisLabel[];
}

export interface SentimentChartOptions {
  width?: number;
  height?: number;
  paddingX?: number;
  paddingY?: number;
}

function buildSampledXAxisLabels(
  dailySeries: DailyAnalyticsPoint[],
  getX: (index: number) => number
): ChartAxisLabel[] {
  const n = dailySeries.length;
  if (n === 0) return [];
  const spansMultipleYears =
    n > 1 && dailySeries[0].date.slice(0, 4) !== dailySeries[n - 1].date.slice(0, 4);

  if (n <= 7) {
    return dailySeries.map((day, idx) => ({
      x: getX(idx),
      label: formatShortChartDate(day.date, spansMultipleYears),
    }));
  }

  const targetCount = 6;
  const indices = new Set<number>([0, n - 1]);
  for (let step = 1; step < targetCount - 1; step++) {
    const idx = Math.round((step * (n - 1)) / (targetCount - 1));
    indices.add(idx);
  }

  return Array.from(indices)
    .sort((a, b) => a - b)
    .map((idx) => ({
      x: getX(idx),
      label: formatShortChartDate(dailySeries[idx].date, spansMultipleYears),
    }));
}

export function buildSentimentChartPoints(
  dailySeries: DailyAnalyticsPoint[],
  options: SentimentChartOptions = {}
): SentimentChartGeometry {
  const width = options.width ?? 600;
  const height = options.height ?? 220;
  const paddingX = options.paddingX ?? 38;
  const paddingY = options.paddingY ?? 24;
  const innerWidth = Math.max(1, width - paddingX * 2);
  const innerHeight = Math.max(1, height - paddingY * 2 - 18);
  const zeroY = Number((paddingY + innerHeight / 2).toFixed(2));

  if (dailySeries.length === 0) {
    return {
      width,
      height,
      paddingX,
      paddingY,
      zeroY,
      points: [],
      linePath: '',
      areaPath: '',
      xAxisLabels: [],
    };
  }

  const getX = (index: number): number => {
    if (dailySeries.length === 1) {
      return Number((paddingX + innerWidth / 2).toFixed(2));
    }
    return Number(
      (paddingX + (index / (dailySeries.length - 1)) * innerWidth).toFixed(2)
    );
  };

  const points: SentimentChartPoint[] = [];

  dailySeries.forEach((day, index) => {
    if (
      day.entry_count <= 0 ||
      day.avg_sentiment === null ||
      day.avg_sentiment === undefined ||
      !Number.isFinite(day.avg_sentiment)
    ) {
      return;
    }
    const clamped = Math.max(-1, Math.min(1, day.avg_sentiment));
    const x = getX(index);
    const y = Number((paddingY + ((1 - clamped) / 2) * innerHeight).toFixed(2));

    points.push({
      index,
      date: day.date,
      shortDate: formatShortChartDate(day.date),
      entryCount: day.entry_count,
      wordCount: day.word_count,
      avgSentiment: clamped,
      dominantEmoji: day.dominant_emoji,
      x,
      y,
    });
  });

  let linePath = '';
  let areaPath = '';
  if (points.length >= 2) {
    linePath = points
      .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`)
      .join(' ');
    const first = points[0];
    const last = points[points.length - 1];
    areaPath = `${linePath} L ${last.x} ${zeroY} L ${first.x} ${zeroY} Z`;
  }

  return {
    width,
    height,
    paddingX,
    paddingY,
    zeroY,
    points,
    linePath,
    areaPath,
    xAxisLabels: buildSampledXAxisLabels(dailySeries, getX),
  };
}

export interface WordActivityBar {
  index: number;
  date: string;
  shortDate: string;
  entryCount: number;
  wordCount: number;
  dominantEmoji: EmojiType | null;
  x: number;
  y: number;
  barWidth: number;
  barHeight: number;
  centerX: number;
  slotWidth: number;
}

export interface WordActivityGeometry {
  width: number;
  height: number;
  paddingX: number;
  paddingTop: number;
  baselineY: number;
  maxWords: number;
  bars: WordActivityBar[];
  xAxisLabels: ChartAxisLabel[];
}

export interface WordActivityOptions {
  width?: number;
  height?: number;
  paddingX?: number;
  paddingTop?: number;
  paddingBottom?: number;
}

export function buildWordActivityBars(
  dailySeries: DailyAnalyticsPoint[],
  options: WordActivityOptions = {}
): WordActivityGeometry {
  const width = options.width ?? 600;
  const height = options.height ?? 190;
  const paddingX = options.paddingX ?? 34;
  const paddingTop = options.paddingTop ?? 16;
  const paddingBottom = options.paddingBottom ?? 28;
  const innerWidth = Math.max(1, width - paddingX * 2);
  const innerHeight = Math.max(1, height - paddingTop - paddingBottom);
  const baselineY = Number((paddingTop + innerHeight).toFixed(2));

  if (dailySeries.length === 0) {
    return {
      width,
      height,
      paddingX,
      paddingTop,
      baselineY,
      maxWords: 0,
      bars: [],
      xAxisLabels: [],
    };
  }

  const rawMax = dailySeries.reduce(
    (acc, day) => Math.max(acc, Math.max(0, day.word_count)),
    0
  );
  const scaleMax = Math.max(10, rawMax);
  const slotWidth = innerWidth / dailySeries.length;
  const barWidth = Number(
    (dailySeries.length <= 45
      ? Math.max(4, Math.min(34, slotWidth * 0.64))
      : Math.max(1.5, Math.min(10, slotWidth * 0.8))
    ).toFixed(2)
  );
  const roundedSlotWidth = Number(slotWidth.toFixed(2));

  const getCenterX = (index: number): number =>
    Number((paddingX + slotWidth * index + slotWidth / 2).toFixed(2));

  const bars: WordActivityBar[] = dailySeries.map((day, index) => {
    const words = Math.max(0, day.word_count);
    const ratio = words / scaleMax;
    const barHeight =
      words > 0 ? Number(Math.max(3, ratio * innerHeight).toFixed(2)) : 0;
    const centerX = getCenterX(index);
    const x = Number((centerX - barWidth / 2).toFixed(2));
    const y = Number((baselineY - barHeight).toFixed(2));

    return {
      index,
      date: day.date,
      shortDate: formatShortChartDate(day.date),
      entryCount: day.entry_count,
      wordCount: words,
      dominantEmoji: day.dominant_emoji,
      x,
      y,
      barWidth,
      barHeight,
      centerX,
      slotWidth: roundedSlotWidth,
    };
  });

  return {
    width,
    height,
    paddingX,
    paddingTop,
    baselineY,
    maxWords: rawMax,
    bars,
    xAxisLabels: buildSampledXAxisLabels(dailySeries, getCenterX),
  };
}
