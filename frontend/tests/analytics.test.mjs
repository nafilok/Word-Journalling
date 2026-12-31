import test from "node:test";
import assert from "node:assert/strict";

import {
  SENTIMENT_SCORE_BANDS,
  WELLBEING_STATE_THRESHOLDS,
  buildSentimentChartPoints,
  buildWordActivityBars,
  formatSentimentScore,
  formatShortChartDate,
  formatWeatherTemp,
  getAnalyticsPeriodLabel,
  getSentimentBadgeMeta,
  getTrendBadgeMeta,
  getWeatherIcon,
  getWellbeingStateStyle,
} from "../src/lib/analytics.ts";
import {
  fetchCurrentWeatherWithFallback,
  mapWmoWeatherCode,
} from "../src/lib/weather.ts";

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

test("long ranges (180d & 365d), period labels, multi-year axis labels, and score guide constants", () => {
  assert.equal(getAnalyticsPeriodLabel("week"), "last 7 days");
  assert.equal(getAnalyticsPeriodLabel("month"), "last 30 days");
  assert.equal(getAnalyticsPeriodLabel("6months"), "last 6 months");
  assert.equal(getAnalyticsPeriodLabel("year"), "last 1 year");
  assert.equal(getAnalyticsPeriodLabel("custom", 14), "selected 14-day range");
  assert.equal(getAnalyticsPeriodLabel("custom", 1), "selected day");
  assert.equal(formatShortChartDate("2026-01-15", true), "Jan 15 '26");

  assert.equal(SENTIMENT_SCORE_BANDS.length, 3);
  assert.equal(WELLBEING_STATE_THRESHOLDS.length, 4);

  // Build 365-day multi-year series
  const start = new Date(Date.UTC(2026, 0, 1));
  const yearSeries = Array.from({ length: 365 }, (_, idx) => {
    const d = new Date(start.getTime() + idx * 86_400_000);
    const iso = d.toISOString().slice(0, 10);
    return {
      date: iso,
      entry_count: idx % 10 === 0 ? 1 : 0,
      word_count: idx % 10 === 0 ? 100 : 0,
      avg_sentiment: idx % 10 === 0 ? 0.4 : null,
      dominant_emoji: idx % 10 === 0 ? "happy" : null,
    };
  });

  const barChart = buildWordActivityBars(yearSeries);
  assert.equal(barChart.bars.length, 365);
  assert.equal(barChart.xAxisLabels.length, 6);
  // Bars stay crisp and finite on 365-day ranges
  assert.ok(barChart.bars[0].barWidth <= 2);
  assert.ok(barChart.bars.every((b) => Number.isFinite(b.x) && Number.isFinite(b.y)));

  // Multi-year custom range shows year suffix in axis labels
  const crossYear = [
    { date: "2025-12-28", entry_count: 1, word_count: 50, avg_sentiment: 0.2, dominant_emoji: "happy" },
    { date: "2026-01-03", entry_count: 1, word_count: 80, avg_sentiment: 0.6, dominant_emoji: "happy" },
  ];
  const crossChart = buildSentimentChartPoints(crossYear);
  assert.equal(crossChart.xAxisLabels[0].label, "Dec 28 '25");
  assert.equal(crossChart.xAxisLabels[1].label, "Jan 3 '26");
});

test("fetchCurrentWeatherWithFallback falls back to direct Open-Meteo on backend 503 and rethrows 401", async () => {
  assert.equal(mapWmoWeatherCode(0), "Clear");
  assert.equal(mapWmoWeatherCode(61), "Rain");
  assert.equal(mapWmoWeatherCode(95), "Thunderstorm");

  const originalFetch = globalThis.fetch;
  const calledUrls = [];

  globalThis.fetch = async (input) => {
    const url = String(input);
    calledUrls.push(url);
    return new Response(
      JSON.stringify({ current: { temperature_2m: 28.44, weather_code: 2 } }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  };

  try {
    const result = await fetchCurrentWeatherWithFallback(
      -6.2,
      106.8,
      async () => {
        const err = new Error("Upstream unavailable");
        err.status = 503;
        throw err;
      }
    );
    assert.deepEqual(result, {
      condition: "Partly Cloudy",
      temperature_c: 28.4,
      weather_code: 2,
    });
    assert.equal(calledUrls.length, 1);
    assert.match(calledUrls[0], /api\.open-meteo\.com/);

    // 401 must NOT trigger Open-Meteo fallback
    await assert.rejects(
      () =>
        fetchCurrentWeatherWithFallback(-6.2, 106.8, async () => {
          const err = new Error("Unauthorized");
          err.status = 401;
          throw err;
        }),
      (err) => err && err.status === 401
    );
    assert.equal(calledUrls.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
