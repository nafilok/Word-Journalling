'use client';

import type { ReactNode } from 'react';
import {
  parseMarkdownBlocks,
  tokenizeInlineMarkdown,
  type InlineToken,
} from '@/lib/markdown';

interface MarkdownTextProps {
  content: string;
  className?: string;
}

function renderInlineTokens(tokens: InlineToken[], keyPrefix: string): ReactNode[] {
  return tokens.map((token, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (token.type) {
      case 'code':
        return (
          <code
            key={key}
            className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-indigo-700 dark:text-indigo-300 font-mono text-[0.85em] break-words"
          >
            {token.value}
          </code>
        );
      case 'bold_italic':
        return (
          <strong key={key} className="font-semibold text-slate-900 dark:text-slate-100">
            <em className="italic">{renderInlineTokens(token.children, key)}</em>
          </strong>
        );
      case 'bold':
        return (
          <strong key={key} className="font-semibold text-slate-900 dark:text-slate-100">
            {renderInlineTokens(token.children, key)}
          </strong>
        );
      case 'italic':
        return (
          <em key={key} className="italic">
            {renderInlineTokens(token.children, key)}
          </em>
        );
      case 'text':
      default:
        return token.value;
    }
  });
}

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  return renderInlineTokens(tokenizeInlineMarkdown(text), keyPrefix);
}

function renderLinesWithBreaks(lines: string[], keyPrefix: string): ReactNode[] {
  const result: ReactNode[] = [];
  lines.forEach((line, idx) => {
    if (idx > 0) {
      result.push(<br key={`${keyPrefix}-br-${idx}`} />);
    }
    result.push(...renderInline(line, `${keyPrefix}-l-${idx}`));
  });
  return result;
}

export default function MarkdownText({ content, className = '' }: MarkdownTextProps) {
  const blocks = parseMarkdownBlocks(content);

  return (
    <div className={`break-words ${className}`.trim()}>
      {blocks.map((block, idx) => {
        const key = `md-b-${idx}`;
        switch (block.type) {
          case 'heading': {
            const children = renderInline(block.text, key);
            if (block.level === 1) {
              return (
                <h1
                  key={key}
                  className="text-lg font-bold text-slate-900 dark:text-slate-100 mt-3 first:mt-0 mb-1.5"
                >
                  {children}
                </h1>
              );
            }
            if (block.level === 2) {
              return (
                <h2
                  key={key}
                  className="text-base font-bold text-slate-900 dark:text-slate-100 mt-3 first:mt-0 mb-1"
                >
                  {children}
                </h2>
              );
            }
            return (
              <h3
                key={key}
                className="text-sm font-bold text-slate-900 dark:text-slate-100 mt-2.5 first:mt-0 mb-1"
              >
                {children}
              </h3>
            );
          }
          case 'blockquote':
            return (
              <blockquote
                key={key}
                className="border-l-2 border-indigo-300 dark:border-indigo-400 bg-indigo-50/50 dark:bg-indigo-950/40 pl-3 pr-2 py-1.5 my-2 first:mt-0 text-slate-600 dark:text-slate-300 italic rounded-r"
              >
                {renderLinesWithBreaks(block.lines, key)}
              </blockquote>
            );
          case 'list':
            return (
              <ul
                key={key}
                className="list-disc pl-5 my-2 first:mt-0 space-y-1"
              >
                {block.items.map((item, itemIdx) => (
                  <li key={`${key}-li-${itemIdx}`} className="leading-relaxed">
                    {renderInline(item, `${key}-li-${itemIdx}`)}
                  </li>
                ))}
              </ul>
            );
          case 'paragraph':
          default:
            return (
              <p
                key={key}
                className="leading-relaxed my-1.5 first:mt-0 last:mb-0"
              >
                {renderLinesWithBreaks(block.lines, key)}
              </p>
            );
        }
      })}
    </div>
  );
}
