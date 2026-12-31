export type EmojiType = 'happy' | 'neutral' | 'sad';

export interface MoodCounts {
  happy: number;
  neutral: number;
  sad: number;
}

export interface JournalEntry {
  id: string;
  user_id: string;
  title: string | null;
  content: string;
  emoji: EmojiType;
  tags: string[];
  word_count: number;
  created_at: string;
  updated_at: string;
}

export interface JournalCreatePayload {
  title?: string | null;
  content: string;
  emoji: EmojiType;
  tags?: string[];
}

export interface JournalUpdatePayload {
  title?: string | null;
  content?: string;
  emoji?: EmojiType;
  tags?: string[];
}

export interface JournalStats {
  current_streak: number;
  longest_streak: number;
  total_entries: number;
  wrote_today: boolean;
  total_words: number;
  mood_counts: MoodCounts;
}

export interface TagSummary {
  name: string;
  count: number;
}

export interface TagListResponse {
  tags: TagSummary[];
}

export interface CalendarDaySummary {
  count: number;
  dominant_emoji: EmojiType;
  emojis: MoodCounts;
  word_count?: number;
}

export interface JournalCalendarResponse {
  year: number;
  month: number;
  days: Record<string, CalendarDaySummary>;
}
