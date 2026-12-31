import test from "node:test";
import assert from "node:assert/strict";

import {
  buildSentimentChartPoints,
  buildWordActivityBars,
  formatSentimentScore,
  formatWeatherTemp,
  getSentimentBadgeMeta,
  getTrendBadgeMeta,
  getWeatherIcon,
  getWellbeingStateStyle,
} from "../src/lib/analytics.ts";

test("formatSentimentScore handles positive, negative, zero, clamping, and nullish values", () => {
  assert.equal(formatSentimentScore(0.456), "+0.46");
  assert.equal(formatSentimentScore(-0.324), "-0.32");
  assert.equal(formatSentimentScore(0), "0.00");
  assert.equal(formatSentimentScore(-0.001), "0.00");
  assert.equal(formatSentimentScore(2.5), "+1.00");
  assert.equal(formatSentimentScore(-2.5), "-1.00");
  assert.equal(formatSentimentScore(null), "—");
  assert.equal(formatSentimentScore(undefined), "—");
  assert.equal(formatSentimentScore(Number.NaN), "—");
});

test("getSentimentBadgeMeta returns light/dark styles and formatted tooltips for all labels", () => {
  const pos = getSentimentBadgeMeta("positive", 0.52);
  assert.equal(pos.label, "Positive");
  assert.match(pos.badgeClass, /emerald/);
  assert.match(pos.badgeClass, /dark:/);
  assert.equal(pos.tooltip, "NLP Sentiment: Positive (+0.52)");

  const neg = getSentimentBadgeMeta("negative", -0.61);
  assert.equal(neg.label, "Negative");
  assert.match(neg.badgeClass, /rose/);
  assert.equal(neg.tooltip, "NLP Sentiment: Negative (-0.61)");

  const neu = getSentimentBadgeMeta("neutral", null);
  assert.equal(neu.label, "Neutral");
  assert.equal(neu.tooltip, "NLP Sentiment: Neutral");
});

test("getWeatherIcon and formatWeatherTemp map WMO weather conditions and temperatures", () => {
  assert.equal(getWeatherIcon("Clear"), "☀️");
  assert.equal(getWeatherIcon("Partly Cloudy"), "⛅");
  assert.equal(getWeatherIcon("Cloudy"), "☁️");
  assert.equal(getWeatherIcon("Fog"), "🌫️");
  assert.equal(getWeatherIcon("Drizzle"), "🌦️");
  assert.equal(getWeatherIcon("Rain"), "🌧️");
  assert.equal(getWeatherIcon("Snow"), "❄️");
  assert.equal(getWeatherIcon("Thunderstorm"), "⛈️");
  assert.equal(getWeatherIcon("Unknown Weather"), "🌤️");
  assert.equal(getWeatherIcon(null), "🌤️");

  assert.equal(formatWeatherTemp(28.6), "29°C");
  assert.equal(formatWeatherTemp(-0.2), "0°C");
  assert.equal(formatWeatherTemp(-4.7), "-5°C");
  assert.equal(formatWeatherTemp(null), null);
});

test("getWellbeingStateStyle and getTrendBadgeMeta return light/dark styling", () => {
  const thriving = getWellbeingStateStyle("positive");
  assert.match(thriving.badgeClass, /emerald/);
  assert.match(thriving.badgeClass, /dark:/);

  const caution = getWellbeingStateStyle("caution");
  assert.match(caution.badgeClass, /amber/);

  const improving = getTrendBadgeMeta("improving", 0.22);
  assert.match(improving.label, /\+0\.22/);
  assert.match(improving.badgeClass, /emerald/);

  const insufficient = getTrendBadgeMeta("insufficient_data", null);
  assert.match(insufficient.label, /No prior period/i);
});

test("buildSentimentChartPoints handles empty series, single point, and multi-day series", () => {
  const empty = buildSentimentChartPoints([]);
  assert.deepEqual(empty.points, []);
  assert.equal(empty.linePath, "");
  assert.equal(empty.areaPath, "");
  assert.deepEqual(empty.xAxisLabels, []);

  // Single day series -> centered point, no linePath
  const single = buildSentimentChartPoints([
    {
      date: "2026-12-31",
      entry_count: 1,
      word_count: 42,
      avg_sentiment: 0.5,
      dominant_emoji: "happy",
    },
  ]);
  assert.equal(single.points.length, 1);
  assert.equal(single.points[0].x, 300);
  assert.ok(single.points[0].y < single.zeroY);
  assert.equal(single.linePath, "");
  assert.equal(single.xAxisLabels.length, 1);
  assert.equal(single.xAxisLabels[0].label, "Dec 31");

  // 7-day series with gaps & negative/positive extremes
  const weekSeries = [
    { date: "2026-12-25", entry_count: 1, word_count: 50, avg_sentiment: -1.0, dominant_emoji: "sad" },
    { date: "2026-12-26", entry_count: 0, word_count: 0, avg_sentiment: null, dominant_emoji: null },
    { date: "2026-12-27", entry_count: 2, word_count: 120, avg_sentiment: 0.0, dominant_emoji: "neutral" },
    { date: "2026-12-28", entry_count: 0, word_count: 0, avg_sentiment: null, dominant_emoji: null },
    { date: "2026-12-29", entry_count: 1, word_count: 90, avg_sentiment: 0.5, dominant_emoji: "happy" },
    { date: "2026-12-30", entry_count: 0, word_count: 0, avg_sentiment: null, dominant_emoji: null },
    { date: "2026-12-31", entry_count: 1, word_count: 110, avg_sentiment: 1.0, dominant_emoji: "happy" },
  ];
  const weekChart = buildSentimentChartPoints(weekSeries);
  assert.equal(weekChart.points.length, 4);
  assert.equal(weekChart.xAxisLabels.length, 7);
  assert.ok(weekChart.points[0].y > weekChart.zeroY);
  assert.equal(weekChart.points[1].y, weekChart.zeroY);
  assert.ok(weekChart.points[3].y < weekChart.zeroY);
  assert.ok(weekChart.linePath.startsWith("M "));
  assert.ok(weekChart.areaPath.endsWith(" Z"));

  // 30-day series samples xAxisLabels cleanly to 6 labels including first & last
  const monthSeries = Array.from({ length: 30 }, (_, idx) => ({
    date: `2026-12-${String(idx + 1).padStart(2, "0")}`,
    entry_count: idx % 3 === 0 ? 1 : 0,
    word_count: idx % 3 === 0 ? 60 + idx : 0,
    avg_sentiment: idx % 3 === 0 ? (idx - 15) / 15 : null,
    dominant_emoji: idx >= 15 ? "happy" : "sad",
  }));
  const monthChart = buildSentimentChartPoints(monthSeries);
  assert.equal(monthChart.points.length, 10);
  assert.equal(monthChart.xAxisLabels.length, 6);
  assert.equal(monthChart.xAxisLabels[0].label, "Dec 1");
  assert.equal(monthChart.xAxisLabels[5].label, "Dec 30");
});

test("buildWordActivityBars handles empty series, zero days, minimum bar height, and scaling", () => {
  const empty = buildWordActivityBars([]);
  assert.deepEqual(empty.bars, []);
  assert.equal(empty.maxWords, 0);

  const series = [
    { date: "2026-12-29", entry_count: 0, word_count: 0, avg_sentiment: null, dominant_emoji: null },
    { date: "2026-12-30", entry_count: 1, word_count: 2, avg_sentiment: 0.1, dominant_emoji: "neutral" },
    { date: "2026-12-31", entry_count: 2, word_count: 500, avg_sentiment: 0.8, dominant_emoji: "happy" },
  ];
  const chart = buildWordActivityBars(series);
  assert.equal(chart.maxWords, 500);
  assert.equal(chart.bars.length, 3);
  assert.equal(chart.bars[0].barHeight, 0);
  assert.ok(chart.bars[1].barHeight >= 3); // visible minimum bar for small non-zero entry
  assert.ok(chart.bars[2].barHeight > chart.bars[1].barHeight);
  assert.equal(
    Number((chart.bars[2].y + chart.bars[2].barHeight).toFixed(2)),
    chart.baselineY
  );
});
