'use client';

import { addUniqueTags } from '@/lib/journal';

export interface TagInputProps {
  tags: string[];
  onChange: (nextTags: string[]) => void;
  inputValue: string;
  onInputValueChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  id?: string;
}

export default function TagInput({
  tags,
  onChange,
  inputValue,
  onInputValueChange,
  disabled = false,
  placeholder = 'Add tags (press Enter or comma)...',
  id,
}: TagInputProps) {
  const commitInput = (raw: string) => {
    if (!raw.trim()) {
      onInputValueChange('');
      return;
    }
    const next = addUniqueTags(tags, raw);
    onChange(next);
    onInputValueChange('');
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      commitInput(inputValue);
    } else if (e.key === 'Backspace' && inputValue === '' && tags.length > 0) {
      onChange(tags.slice(0, -1));
    }
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    if (val.includes(',')) {
      commitInput(val);
    } else {
      onInputValueChange(val);
    }
  };

  const handleRemoveTag = (tagToRemove: string) => {
    onChange(tags.filter((t) => t !== tagToRemove));
  };

  return (
    <div
      className={`flex flex-wrap items-center gap-1.5 px-2.5 py-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800/70 focus-within:ring-2 focus-within:ring-indigo-500 focus-within:border-indigo-500 transition ${
        disabled ? 'bg-slate-50 dark:bg-slate-800/40 opacity-70' : ''
      }`}
    >
      {tags.map((tag) => (
        <span
          key={tag}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/80 text-xs font-medium"
        >
          <span>#{tag}</span>
          <button
            type="button"
            disabled={disabled}
            onClick={() => handleRemoveTag(tag)}
            aria-label={`Remove tag ${tag}`}
            className="text-indigo-500 dark:text-indigo-400 hover:text-indigo-900 dark:hover:text-indigo-100 leading-none font-bold px-0.5"
          >
            &times;
          </button>
        </span>
      ))}
      <input
        id={id}
        type="text"
        disabled={disabled || tags.length >= 10}
        value={inputValue}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        onBlur={() => {
          if (inputValue.trim()) {
            commitInput(inputValue);
          }
        }}
        placeholder={tags.length >= 10 ? 'Tag limit reached (10)' : placeholder}
        className="flex-1 min-w-[120px] text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 outline-none bg-transparent py-0.5"
      />
    </div>
  );
}
