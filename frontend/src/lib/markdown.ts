export type InlineToken =
  | { type: 'text'; value: string }
  | { type: 'code'; value: string }
  | { type: 'bold'; children: InlineToken[] }
  | { type: 'italic'; children: InlineToken[] }
  | { type: 'bold_italic'; children: InlineToken[] };

export type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3; text: string }
  | { type: 'blockquote'; lines: string[] }
  | { type: 'list'; items: string[] }
  | { type: 'paragraph'; lines: string[] };

const HEADING_RE = /^(#{1,3})\s+(.+)$/;
const BLOCKQUOTE_RE = /^>\s?(.*)$/;
const LIST_ITEM_RE = /^[-*]\s+(.+)$/;
const INLINE_PATTERN =
  /(`[^`\n]+`|\*\*\*[^\s*](?:[^*\n]*?[^\s*])?\*\*\*|\*\*[^\s*](?:[^*\n]*?[^\s*])?\*\*|\*[^\s*](?:[^*\n]*?[^\s*])?\*)/g;

function matchHeading(line: string): { level: 1 | 2 | 3; text: string } | null {
  const match = HEADING_RE.exec(line);
  if (!match) return null;
  const text = match[2].trim();
  if (!text) return null;
  return {
    level: match[1].length as 1 | 2 | 3,
    text,
  };
}

function matchBlockquote(line: string): string | null {
  const match = BLOCKQUOTE_RE.exec(line);
  return match ? match[1] : null;
}

function matchListItem(line: string): string | null {
  const match = LIST_ITEM_RE.exec(line);
  if (!match) return null;
  const text = match[1].trim();
  return text ? text : null;
}

function isSpecialBlockStart(line: string): boolean {
  return (
    matchHeading(line) !== null ||
    matchBlockquote(line) !== null ||
    matchListItem(line) !== null
  );
}

export function parseMarkdownBlocks(content: string): MarkdownBlock[] {
  const normalized = content.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const blocks: MarkdownBlock[] = [];

  let i = 0;
  while (i < lines.length) {
    const startIndex = i;
    const line = lines[i];

    if (line.trim() === '') {
      i += 1;
      continue;
    }

    const heading = matchHeading(line);
    if (heading) {
      blocks.push({ type: 'heading', level: heading.level, text: heading.text });
      i += 1;
      continue;
    }

    if (matchBlockquote(line) !== null) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const quoted = matchBlockquote(lines[i]);
        if (quoted === null) break;
        quoteLines.push(quoted);
        i += 1;
      }
      blocks.push({ type: 'blockquote', lines: quoteLines });
      continue;
    }

    if (matchListItem(line) !== null) {
      const items: string[] = [];
      while (i < lines.length) {
        const item = matchListItem(lines[i]);
        if (item === null) break;
        items.push(item);
        i += 1;
      }
      blocks.push({ type: 'list', items });
      continue;
    }

    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !isSpecialBlockStart(lines[i])
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }

    // Defensive progress guarantee: never stall even on unexpected line shapes
    if (i === startIndex) {
      paraLines.push(lines[i]);
      i += 1;
    }

    if (paraLines.length > 0) {
      blocks.push({ type: 'paragraph', lines: paraLines });
    }
  }

  return blocks;
}

export function tokenizeInlineMarkdown(text: string, depth = 0): InlineToken[] {
  if (!text) {
    return [];
  }

  const tokens: InlineToken[] = [];
  const regex = new RegExp(INLINE_PATTERN.source, 'g');
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: 'text', value: text.slice(lastIndex, match.index) });
    }

    const raw = match[0];
    if (raw.startsWith('`') && raw.endsWith('`')) {
      tokens.push({ type: 'code', value: raw.slice(1, -1) });
    } else if (raw.startsWith('***') && raw.endsWith('***')) {
      const inner = raw.slice(3, -3);
      tokens.push({
        type: 'bold_italic',
        children:
          depth < 2
            ? tokenizeInlineMarkdown(inner, depth + 1)
            : [{ type: 'text', value: inner }],
      });
    } else if (raw.startsWith('**') && raw.endsWith('**')) {
      const inner = raw.slice(2, -2);
      tokens.push({
        type: 'bold',
        children:
          depth < 2
            ? tokenizeInlineMarkdown(inner, depth + 1)
            : [{ type: 'text', value: inner }],
      });
    } else if (raw.startsWith('*') && raw.endsWith('*')) {
      const inner = raw.slice(1, -1);
      tokens.push({
        type: 'italic',
        children:
          depth < 2
            ? tokenizeInlineMarkdown(inner, depth + 1)
            : [{ type: 'text', value: inner }],
      });
    } else {
      tokens.push({ type: 'text', value: raw });
    }

    lastIndex = match.index + raw.length;
  }

  if (lastIndex < text.length) {
    tokens.push({ type: 'text', value: text.slice(lastIndex) });
  }

  return tokens;
}
