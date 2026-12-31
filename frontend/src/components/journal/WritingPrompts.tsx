'use client';

import { useState } from 'react';

const REFLECTION_PROMPTS: readonly string[] = [
  'What is one small moment from today that you want to remember?',
  'What challenged you today, and what did it teach you about yourself?',
  'Name three things—big or small—that you feel grateful for right now.',
  'How was your energy today, and what gave you or drained your energy?',
  'If you could give your morning self one piece of advice, what would it be?',
  'What is something you have been putting off, and what is one tiny step forward?',
  'Who made a positive impact on your day, and how?',
  'What emotion showed up most strongly today, and what sparked it?',
  'Describe a win from today, no matter how small it might seem.',
  'What is weighing on your mind right now that you would like to put on paper?',
  'What did you notice or learn today that surprised you?',
  'How did you take care of yourself today—mentally, physically, or emotionally?',
  'What is one thing you are looking forward to tomorrow or later this week?',
  'If today had a chapter title in your life story, what would it be and why?',
  'What boundary, habit, or mindset served you well today?',
];

export interface WritingPromptsProps {
  onUsePrompt: (prompt: string) => void;
  disabled?: boolean;
}

export default function WritingPrompts({
  onUsePrompt,
  disabled = false,
}: WritingPromptsProps) {
  const [promptIndex, setPromptIndex] = useState(0);

  const currentPrompt = REFLECTION_PROMPTS[promptIndex];

  const handleShuffle = () => {
    setPromptIndex((prev) => {
      if (REFLECTION_PROMPTS.length <= 1) return 0;
      let next = prev;
      while (next === prev) {
        next = Math.floor(Math.random() * REFLECTION_PROMPTS.length);
      }
      return next;
    });
  };

  return (
    <div className="bg-indigo-50/70 dark:bg-indigo-950/40 border border-indigo-100 dark:border-indigo-900/60 rounded-lg p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-indigo-700 dark:text-indigo-300">
          ✨ Daily Prompt
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={disabled}
            onClick={handleShuffle}
            className="text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:text-indigo-700 dark:hover:text-indigo-300 px-2 py-0.5 rounded bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:border-indigo-200 dark:hover:border-indigo-700 transition disabled:opacity-50"
          >
            New prompt
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={() => onUsePrompt(currentPrompt)}
            className="text-[11px] font-semibold text-white bg-indigo-600 hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-400 px-2 py-0.5 rounded transition disabled:opacity-50"
          >
            Use prompt
          </button>
        </div>
      </div>
      <p className="text-xs text-slate-700 dark:text-slate-300 italic leading-relaxed">
        &ldquo;{currentPrompt}&rdquo;
      </p>
    </div>
  );
}
