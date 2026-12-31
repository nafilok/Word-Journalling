import type { EmojiType, MoodCounts, SentimentLabel, TagSummary } from './journal';

export type AnalyticsPeriod = 'week' | 'month' | '6months' | 'year' | 'custom';
export type TrendDirection = 'improving' | 'steady' | 'declining' | 'insufficient_data';
export type WellbeingTone = 'positive' | 'neutral' | 'caution' | 'empty';
export type WritingTimeWindow = 'morning' | 'afternoon' | 'evening' | 'night';

export interface WellbeingState {
  label: string;
  tone: WellbeingTone;
  summary: string;
}

export interface SentimentDistribution {
  positive: number;
  neutral: number;
  negative: number;
}

export interface DailyAnalyticsPoint {
  date: string;
  entry_count: number;
  word_count: number;
  avg_sentiment: number | null;
  dominant_emoji: EmojiType | null;
}

export interface WritingTimeBreakdown {
  morning: number;
  afternoon: number;
  evening: number;
  night: number;
  peak_window: WritingTimeWindow | null;
}

export interface KeywordSummary {
  word: string;
  count: number;
}

export interface WeatherCorrelation {
  condition: string;
  entry_count: number;
  avg_sentiment: number;
  dominant_emoji: EmojiType;
}

export interface WellbeingAnalyticsResponse {
  period: AnalyticsPeriod;
  days: number;
  start_date: string;
  end_date: string;
  total_entries: number;
  active_days: number;
  total_words: number;
  avg_words_per_entry: number;
  avg_sentiment: number | null;
  previous_avg_sentiment: number | null;
  sentiment_delta: number | null;
  trend_direction: TrendDirection;
  wellbeing_state: WellbeingState;
  mood_distribution: MoodCounts;
  sentiment_distribution: SentimentDistribution;
  daily_series: DailyAnalyticsPoint[];
  writing_time_breakdown: WritingTimeBreakdown;
  top_keywords: KeywordSummary[];
  top_tags: TagSummary[];
  weather_correlations: WeatherCorrelation[];
  insights: string[];
}

export interface WeatherCurrentResponse {
  condition: string;
  temperature_c: number;
  weather_code: number;
}

export type { SentimentLabel };
