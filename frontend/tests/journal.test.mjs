import test from "node:test";
import assert from "node:assert/strict";

import {
  parseMarkdownBlocks,
  tokenizeInlineMarkdown,
} from "../src/lib/markdown.ts";
import {
  addUniqueTags,
  countWords,
  normalizeTag,
} from "../src/lib/journal.ts";

test("parseMarkdownBlocks never stalls on empty heading or list prefixes (# , ## , ### , - , * )", () => {
  const edgeInputs = [
    "# ",
    "## ",
    "### ",
    "#   ",
    "##   \nNext line",
    "- ",
    "* ",
    "-   \n*   \nParagraph",
    ">",
    "> ",
    "#### Not a heading",
    "#hashtag without space",
  ];

  for (const input of edgeInputs) {
    const blocks = parseMarkdownBlocks(input);
    assert.ok(Array.isArray(blocks));
  }

  assert.deepEqual(parseMarkdownBlocks("# \nHello"), [
    { type: "paragraph", lines: ["# ", "Hello"] },
  ]);
  assert.deepEqual(parseMarkdownBlocks("##   \n### Heading"), [
    { type: "paragraph", lines: ["##   "] },
    { type: "heading", level: 3, text: "Heading" },
  ]);
  assert.deepEqual(parseMarkdownBlocks("- \n- Real item"), [
    { type: "paragraph", lines: ["- "] },
    { type: "list", items: ["Real item"] },
  ]);
});

test("parseMarkdownBlocks parses headings, blockquotes, lists, paragraphs, and keeps raw HTML as plain text", () => {
  const sample = [
    "# Daily Reflection",
    "",
    "> Keep moving forward",
    "> One step at a time",
    "",
    "- First win",
    "* Second win",
    "",
    "Line one",
    "Line two <script>alert(1)</script>",
  ].join("\n");

  const blocks = parseMarkdownBlocks(sample);
  assert.deepEqual(blocks, [
    { type: "heading", level: 1, text: "Daily Reflection" },
    {
      type: "blockquote",
      lines: ["Keep moving forward", "One step at a time"],
    },
    { type: "list", items: ["First win", "Second win"] },
    {
      type: "paragraph",
      lines: ["Line one", "Line two <script>alert(1)</script>"],
    },
  ]);
});

test("tokenizeInlineMarkdown handles bold, italic, bold-italic, inline code, and plain math asterisks", () => {
  assert.deepEqual(tokenizeInlineMarkdown("Hello **world** and *you*"), [
    { type: "text", value: "Hello " },
    { type: "bold", children: [{ type: "text", value: "world" }] },
    { type: "text", value: " and " },
    { type: "italic", children: [{ type: "text", value: "you" }] },
  ]);

  assert.deepEqual(tokenizeInlineMarkdown("Use `const x = *y*` and 2 * 3 * 4"), [
    { type: "text", value: "Use " },
    { type: "code", value: "const x = *y*" },
    { type: "text", value: " and 2 * 3 * 4" },
  ]);

  assert.deepEqual(tokenizeInlineMarkdown("***strong emphasis***"), [
    {
      type: "bold_italic",
      children: [{ type: "text", value: "strong emphasis" }],
    },
  ]);
});

test("normalizeTag strips leading hashes and whitespace without leaving a leading hyphen", () => {
  assert.equal(normalizeTag("# work"), "work");
  assert.equal(normalizeTag("  ###  Gratitude  "), "gratitude");
  assert.equal(normalizeTag("#   deep   focus "), "deep-focus");
  assert.equal(normalizeTag("###   "), "");
  assert.equal(normalizeTag("   "), "");
});

test("addUniqueTags deduplicates, normalizes, and caps at 10 tags", () => {
  assert.deepEqual(
    addUniqueTags(["work"], "# work, #Gratitude, personal, WORK"),
    ["work", "gratitude", "personal"]
  );

  const many = addUniqueTags(
    [],
    "t1,t2,t3,t4,t5,t6,t7,t8,t9,t10,t11,t12"
  );
  assert.equal(many.length, 10);
  assert.equal(countWords("  hello   world\nagain "), 3);
});
