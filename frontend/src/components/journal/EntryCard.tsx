'use client';

import { useState } from 'react';
import type { EmojiType, JournalEntry, JournalUpdatePayload } from '@/types/journal';
import {
  MOOD_OPTIONS,
  addUniqueTags,
  countWords,
  formatEntryTimestamp,
  getMoodOption,
  isEntryEdited,
} from '@/lib/journal';
import {
  formatWeatherTemp,
  getSentimentBadgeMeta,
  getWeatherIcon,
} from '@/lib/analytics';
import MarkdownText from './MarkdownText';
import TagInput from './TagInput';

export interface EntryCardProps {
  entry: JournalEntry;
  activeTag?: string | null;
  onTagClick: (tag: string) => void;
  onUpdate: (id: string, payload: JournalUpdatePayload) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

export default function EntryCard({
  entry,
  activeTag = null,
  onTagClick,
  onUpdate,
  onDelete,
}: EntryCardProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [editTitle, setEditTitle] = useState(entry.title ?? '');
  const [editContent, setEditContent] = useState(entry.content);
  const [editEmoji, setEditEmoji] = useState<EmojiType>(entry.emoji ?? 'neutral');
  const [editTags, setEditTags] = useState<string[]>(entry.tags ?? []);
  const [editTagInput, setEditTagInput] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  const [isConfirmingDelete, setIsConfirmingDelete] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [cardError, setCardError] = useState('');

  const mood = getMoodOption(entry.emoji);
  const edited = isEntryEdited(entry.created_at, entry.updated_at);
  const entryTags = entry.tags ?? [];
  const liveEditWordCount = countWords(editContent);
  const sentimentMeta = entry.sentiment_label
    ? getSentimentBadgeMeta(entry.sentiment_label, entry.sentiment_score)
    : null;
  const weatherTemp = formatWeatherTemp(entry.weather_temp_c);

  const handleStartEdit = () => {
    setEditTitle(entry.title ?? '');
    setEditContent(entry.content);
    setEditEmoji(entry.emoji ?? 'neutral');
    setEditTags(entry.tags ?? []);
    setEditTagInput('');
    setCardError('');
    setIsConfirmingDelete(false);
    setIsEditing(true);
  };

  const handleCancelEdit = () => {
    setIsEditing(false);
    setCardError('');
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editContent.trim() || isSaving) return;

    setIsSaving(true);
    setCardError('');

    const finalTags = editTagInput.trim()
      ? addUniqueTags(editTags, editTagInput)
      : editTags;

    try {
      await onUpdate(entry.id, {
        title: editTitle.trim() ? editTitle.trim() : null,
        content: editContent,
        emoji: editEmoji,
        tags: finalTags,
      });
      setEditTagInput('');
      setIsEditing(false);
    } catch (err: unknown) {
      setCardError(
        err instanceof Error ? err.message : 'Failed to update entry. Please try again.'
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (isDeleting) return;
    setIsDeleting(true);
    setCardError('');
    try {
      await onDelete(entry.id);
    } catch (err: unknown) {
      setCardError(
        err instanceof Error ? err.message : 'Failed to delete entry. Please try again.'
      );
      setIsDeleting(false);
      setIsConfirmingDelete(false);
    }
  };

  if (isEditing) {
    return (
      <article className="journal-entry-card bg-white dark:bg-slate-900 p-6 rounded-xl shadow-sm border-2 border-indigo-200 dark:border-indigo-700/70">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-sm font-semibold text-indigo-700 dark:text-indigo-300">
            Edit Journal Entry
          </h3>
          <span className="text-xs text-slate-400 dark:text-slate-500">
            {formatEntryTimestamp(entry.created_at)}
          </span>
        </div>

        {cardError && (
          <div className="bg-red-50 dark:bg-red-950/50 text-red-600 dark:text-red-300 text-xs p-3 rounded-lg mb-4 border border-red-100 dark:border-red-900/60">
            {cardError}
          </div>
        )}

        <form onSubmit={handleSaveEdit} className="space-y-4">
          <div>
            <label
              htmlFor={`edit-title-${entry.id}`}
              className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1"
            >
              Title (optional)
            </label>
            <input
              id={`edit-title-${entry.id}`}
              type="text"
              maxLength={150}
              disabled={isSaving}
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              placeholder="Give your entry a title..."
              className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800/70 text-sm text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition disabled:bg-slate-50 dark:disabled:bg-slate-800/40"
            />
          </div>

          <div>
            <span className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
              Mood
            </span>
            <div className="grid grid-cols-3 gap-2">
              {MOOD_OPTIONS.map((opt) => {
                const isSelected = editEmoji === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={isSaving}
                    onClick={() => setEditEmoji(opt.id)}
                    className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded-lg border text-xs font-medium transition-all ${
                      isSelected ? opt.activeColor : opt.color
                    }`}
                  >
                    <span className="text-base">{opt.emoji}</span>
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label
              htmlFor={`edit-tags-${entry.id}`}
              className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1"
            >
              Tags
            </label>
            <TagInput
              id={`edit-tags-${entry.id}`}
              tags={editTags}
              onChange={setEditTags}
              inputValue={editTagInput}
              onInputValueChange={setEditTagInput}
              disabled={isSaving}
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label
                htmlFor={`edit-content-${entry.id}`}
                className="block text-xs font-semibold text-slate-600 dark:text-slate-300"
              >
                Entry Content
              </label>
              <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                {liveEditWordCount} {liveEditWordCount === 1 ? 'word' : 'words'}
              </span>
            </div>
            <textarea
              id={`edit-content-${entry.id}`}
              rows={6}
              maxLength={20000}
              required
              disabled={isSaving}
              value={editContent}
              onChange={(e) => setEditContent(e.target.value)}
              className="w-full p-3 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800/70 text-sm text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition resize-y disabled:bg-slate-50 dark:disabled:bg-slate-800/40"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              disabled={isSaving}
              onClick={handleCancelEdit}
              className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 transition disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSaving || !editContent.trim()}
              className="px-4 py-1.5 rounded-lg text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-400 transition disabled:opacity-50"
            >
              {isSaving ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      </article>
    );
  }

  return (
    <article className="journal-entry-card bg-white dark:bg-slate-900 p-6 rounded-xl shadow-sm border border-slate-200 dark:border-slate-800 transition hover:shadow-md">
      {/* Card Header */}
      <div className="flex flex-wrap justify-between items-center gap-2 mb-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs font-semibold ${mood.badgeClass}`}
          >
            <span>{mood.emoji}</span>
            <span>{mood.label}</span>
          </span>

          {sentimentMeta && (
            <span
              title={sentimentMeta.tooltip}
              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[11px] font-medium ${sentimentMeta.badgeClass}`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${sentimentMeta.dotClass}`} />
              <span>{sentimentMeta.label}</span>
            </span>
          )}

          {entry.weather_condition && (
            <span
              title={`Weather when written: ${entry.weather_condition}${weatherTemp ? ` (${weatherTemp})` : ''}`}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-medium bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-800/70"
            >
              <span>{getWeatherIcon(entry.weather_condition)}</span>
              <span>{entry.weather_condition}</span>
              {weatherTemp && (
                <>
                  <span aria-hidden="true">•</span>
                  <span>{weatherTemp}</span>
                </>
              )}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 text-xs text-slate-400 dark:text-slate-500">
          <time dateTime={entry.created_at}>
            {formatEntryTimestamp(entry.created_at)}
          </time>
          {edited && (
            <span
              className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 text-[10px] font-medium"
              title={`Last edited ${formatEntryTimestamp(entry.updated_at)}`}
            >
              Edited
            </span>
          )}
        </div>
      </div>

      {/* Optional Title */}
      {entry.title && entry.title.trim().length > 0 && (
        <h3 className="text-base font-bold text-slate-900 dark:text-slate-100 mb-2 leading-snug">
          {entry.title}
        </h3>
      )}

      {/* Markdown Body */}
      <MarkdownText
        content={entry.content}
        className="text-slate-700 dark:text-slate-300 text-sm mb-4"
      />

      {/* Tags */}
      {entryTags.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mb-4">
          {entryTags.map((tag) => {
            const isActive = activeTag === tag;
            return (
              <button
                key={tag}
                type="button"
                onClick={() => onTagClick(tag)}
                className={`px-2.5 py-0.5 rounded-full text-xs font-medium border transition ${
                  isActive
                    ? 'bg-indigo-600 dark:bg-indigo-500 text-white border-indigo-600 dark:border-indigo-500'
                    : 'bg-slate-50 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 hover:text-indigo-700 dark:hover:text-indigo-300 hover:border-indigo-200 dark:hover:border-indigo-800'
                }`}
                title={isActive ? `Clear filter #${tag}` : `Filter by #${tag}`}
              >
                #{tag}
              </button>
            );
          })}
        </div>
      )}

      {cardError && (
        <div className="bg-red-50 dark:bg-red-950/50 text-red-600 dark:text-red-300 text-xs p-2.5 rounded-lg mb-3 border border-red-100 dark:border-red-900/60">
          {cardError}
        </div>
      )}

      {/* Footer Actions & Word Count */}
      <div className="flex flex-wrap justify-between items-center gap-2 text-xs text-slate-400 dark:text-slate-500 border-t border-slate-100 dark:border-slate-800 pt-3">
        <div className="no-print flex items-center gap-2">
          {isConfirmingDelete ? (
            <div className="flex items-center gap-1.5 bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-900/70 px-2.5 py-1 rounded-lg">
              <span className="text-rose-700 dark:text-rose-300 font-semibold">
                Delete?
              </span>
              <button
                type="button"
                disabled={isDeleting}
                onClick={handleConfirmDelete}
                className="px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-700 text-white font-semibold transition disabled:opacity-50"
              >
                {isDeleting ? 'Deleting...' : 'Confirm'}
              </button>
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => setIsConfirmingDelete(false)}
                className="px-2 py-0.5 rounded bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 font-medium transition disabled:opacity-50"
              >
                Cancel
              </button>
            </div>
          ) : (
            <>
              <button
                type="button"
                onClick={handleStartEdit}
                className="px-2.5 py-1 rounded-md text-slate-600 dark:text-slate-300 hover:text-indigo-700 dark:hover:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 font-medium transition"
              >
                Edit
              </button>
              <button
                type="button"
                onClick={() => {
                  setCardError('');
                  setIsConfirmingDelete(true);
                }}
                className="px-2.5 py-1 rounded-md text-slate-600 dark:text-slate-300 hover:text-rose-700 dark:hover:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/50 font-medium transition"
              >
                Delete
              </button>
            </>
          )}
        </div>

        <span className="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 px-2 py-0.5 rounded font-mono ml-auto">
          {entry.word_count} {entry.word_count === 1 ? 'word' : 'words'}
        </span>
      </div>
    </article>
  );
}
