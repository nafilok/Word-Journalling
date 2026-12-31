import test from "node:test";
import assert from "node:assert/strict";

import {
  THEME_INIT_SCRIPT,
  THEME_STORAGE_KEY,
  parseThemePreference,
  resolveEffectiveTheme,
} from "../src/lib/theme.ts";
import { getCalendarHeatmapMeta } from "../src/lib/calendar.ts";

test("parseThemePreference validates light/dark/system and defaults invalid values to system", () => {
  assert.equal(THEME_STORAGE_KEY, "theme");
  assert.equal(parseThemePreference("light"), "light");
  assert.equal(parseThemePreference("dark"), "dark");
  assert.equal(parseThemePreference("system"), "system");
  assert.equal(parseThemePreference("  DARK  "), "dark");
  assert.equal(parseThemePreference(" Light "), "light");

  assert.equal(parseThemePreference(null), "system");
  assert.equal(parseThemePreference(undefined), "system");
  assert.equal(parseThemePreference(""), "system");
  assert.equal(parseThemePreference("sepia"), "system");
  assert.equal(parseThemePreference(123), "system");
});

test("resolveEffectiveTheme resolves explicit and system preferences accurately", () => {
  assert.equal(resolveEffectiveTheme("light", false), "light");
  assert.equal(resolveEffectiveTheme("light", true), "light");
  assert.equal(resolveEffectiveTheme("dark", false), "dark");
  assert.equal(resolveEffectiveTheme("dark", true), "dark");
  assert.equal(resolveEffectiveTheme("system", false), "light");
  assert.equal(resolveEffectiveTheme("system", true), "dark");
  assert.match(THEME_INIT_SCRIPT, /localStorage\.getItem\('theme'\)/);
  assert.match(THEME_INIT_SCRIPT, /prefers-color-scheme: dark/);
});

test("getCalendarHeatmapMeta returns empty-day metadata when summary is missing or zero", () => {
  const empty = getCalendarHeatmapMeta("2026-12-31", undefined);
  assert.equal(empty.hasEntry, false);
  assert.equal(empty.intensity, 0);
  assert.equal(empty.dominantMood, null);
  assert.equal(empty.tooltip, "Dec 31, 2026");
  assert.match(empty.cellClass, /dark:/);

  const zero = getCalendarHeatmapMeta("2026-01-05", {
    count: 0,
    dominant_emoji: "happy",
    emojis: { happy: 0, neutral: 0, sad: 0 },
    word_count: 0,
  });
  assert.equal(zero.hasEntry, false);
  assert.equal(zero.intensity, 0);
  assert.equal(zero.tooltip, "Jan 5, 2026");
});

test("getCalendarHeatmapMeta maps all moods, intensity levels (1 vs 2+), dark mode classes, and descriptive tooltips", () => {
  const happyMulti = getCalendarHeatmapMeta("2026-12-31", {
    count: 2,
    dominant_emoji: "happy",
    emojis: { happy: 2, neutral: 0, sad: 0 },
    word_count: 180,
  });
  assert.equal(happyMulti.hasEntry, true);
  assert.equal(happyMulti.intensity, 2);
  assert.equal(happyMulti.dominantMood, "happy");
  assert.match(happyMulti.cellClass, /bg-emerald-300/);
  assert.match(happyMulti.cellClass, /dark:bg-emerald-600/);
  assert.equal(
    happyMulti.tooltip,
    "Dec 31, 2026 — 2 entries • 180 words • Mostly Happy"
  );

  const neutralSingle = getCalendarHeatmapMeta("2026-03-09", {
    count: 1,
    dominant_emoji: "neutral",
    emojis: { happy: 0, neutral: 1, sad: 0 },
    word_count: 1,
  });
  assert.equal(neutralSingle.hasEntry, true);
  assert.equal(neutralSingle.intensity, 1);
  assert.equal(neutralSingle.dominantMood, "neutral");
  assert.match(neutralSingle.cellClass, /bg-amber-100/);
  assert.match(neutralSingle.cellClass, /dark:bg-amber-950/);
  assert.equal(neutralSingle.tooltip, "Mar 9, 2026 — 1 entry • 1 word • Neutral");

  const sadMulti = getCalendarHeatmapMeta("2026-07-04", {
    count: 3,
    dominant_emoji: "sad",
    emojis: { happy: 1, neutral: 0, sad: 2 },
    word_count: 1250,
  });
  assert.equal(sadMulti.hasEntry, true);
  assert.equal(sadMulti.intensity, 2);
  assert.equal(sadMulti.dominantMood, "sad");
  assert.match(sadMulti.cellClass, /bg-rose-300/);
  assert.match(sadMulti.cellClass, /dark:bg-rose-600/);
  assert.equal(
    sadMulti.tooltip,
    "Jul 4, 2026 — 3 entries • 1,250 words • Mostly Sad"
  );

  // Graceful fallback when word_count is omitted
  const noWordCount = getCalendarHeatmapMeta("2026-05-15", {
    count: 1,
    dominant_emoji: "happy",
    emojis: { happy: 1, neutral: 0, sad: 0 },
  });
  assert.equal(noWordCount.tooltip, "May 15, 2026 — 1 entry • Happy");
});
