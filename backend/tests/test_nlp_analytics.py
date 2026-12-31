import asyncio
import json
import sys
import unittest
import urllib.error
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from urllib.parse import urlencode
from uuid import UUID

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.adapters.database.models import JournalEntryModel
from app.adapters.database.session import Base, get_db
from app.adapters.weather_client import WeatherClient, WeatherServiceError, map_wmo_weather_code
from app.core.nlp import (
    analyze_entry_sentiment,
    build_wellbeing_analytics,
    extract_keywords,
)
from app.infrastructure import main as main_module
from app.infrastructure.api import analytics as analytics_module
from app.infrastructure.rate_limit import reset_rate_limiter

PROD_ORIGIN = "https://word-journalling.vercel.app"


async def asgi_request(
    app,
    method: str,
    path: str,
    *,
    params: dict | None = None,
    headers: dict[str, str] | None = None,
    json_body: dict | None = None,
) -> tuple[int, dict[str, str], bytes]:
    """Minimal stdlib ASGI request helper (no httpx/TestClient dependency)."""
    raw_headers: list[tuple[bytes, bytes]] = []
    body_bytes = b""
    if json_body is not None:
        body_bytes = json.dumps(json_body).encode("utf-8")
        raw_headers.append((b"content-type", b"application/json"))
        raw_headers.append((b"content-length", str(len(body_bytes)).encode("ascii")))

    if headers:
        for k, v in headers.items():
            raw_headers.append((k.lower().encode("latin-1"), v.encode("latin-1")))

    query_string = urlencode(params) if params else ""
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method.upper(),
        "scheme": "http",
        "path": path,
        "raw_path": path.encode("ascii"),
        "query_string": query_string.encode("ascii"),
        "headers": raw_headers,
        "client": ("127.0.0.1", 50000),
        "server": ("127.0.0.1", 8000),
    }

    body_sent = False

    async def receive():
        nonlocal body_sent
        if not body_sent:
            body_sent = True
            return {"type": "http.request", "body": body_bytes, "more_body": False}
        return {"type": "http.disconnect"}

    status_code = 0
    response_headers: dict[str, str] = {}
    chunks: list[bytes] = []

    async def send(message):
        nonlocal status_code
        if message["type"] == "http.response.start":
            status_code = message["status"]
            for k, v in message["headers"]:
                response_headers[k.decode("latin-1").lower()] = v.decode("latin-1")
        elif message["type"] == "http.response.body":
            chunks.append(message.get("body", b""))

    await app(scope, receive, send)
    return status_code, response_headers, b"".join(chunks)


def run_request(*args, **kwargs):
    return asyncio.run(asgi_request(*args, **kwargs))


class TestSentimentAndKeywords(unittest.TestCase):
    def test_bilingual_positive_and_negative_sentiment(self):
        # English positive & negative
        en_pos_score, en_pos_label = analyze_entry_sentiment(
            "Great Morning",
            "Feeling deeply grateful, peaceful, and excited about today's progress!",
            "happy",
        )
        self.assertGreaterEqual(en_pos_score, 0.5)
        self.assertEqual(en_pos_label, "positive")

        en_neg_score, en_neg_label = analyze_entry_sentiment(
            "Rough Day",
            "I felt exhausted, stressed, and completely overwhelmed by deadlines.",
            "sad",
        )
        self.assertLessEqual(en_neg_score, -0.5)
        self.assertEqual(en_neg_label, "negative")

        # Indonesian positive & negative
        id_pos_score, id_pos_label = analyze_entry_sentiment(
            "Hari yang Indah",
            "Aku sangat bahagia dan bersyukur hari ini, semua lancar dan tenang.",
            "happy",
        )
        self.assertGreaterEqual(id_pos_score, 0.5)
        self.assertEqual(id_pos_label, "positive")

        id_neg_score, id_neg_label = analyze_entry_sentiment(
            None,
            "Hari ini capek banget, stres, dan kecewa dengan hasilnya.",
            "sad",
        )
        self.assertLessEqual(id_neg_score, -0.5)
        self.assertEqual(id_neg_label, "negative")

    def test_negation_intensifiers_dampeners_and_clause_boundaries(self):
        # English & Indonesian negation flip polarity
        neg_en_score, neg_en_label = analyze_entry_sentiment(
            None, "I am not happy with how things went", "happy"
        )
        self.assertLessEqual(neg_en_score, -0.15)
        self.assertEqual(neg_en_label, "negative")

        neg_id_score, neg_id_label = analyze_entry_sentiment(
            None, "Aku tidak senang dan kurang nyaman hari ini", "neutral"
        )
        self.assertLessEqual(neg_id_score, -0.15)
        self.assertEqual(neg_id_label, "negative")

        # Negation does not leak across sentence punctuation
        clause_score, clause_label = analyze_entry_sentiment(
            None, "I was not tired. Today felt wonderful and peaceful!", "neutral"
        )
        self.assertGreater(clause_score, 0.4)
        self.assertEqual(clause_label, "positive")

        # Intensifiers amplify and dampeners soften magnitude
        damp_score, _ = analyze_entry_sentiment(None, "slightly happy", "neutral")
        base_score, _ = analyze_entry_sentiment(None, "happy", "neutral")
        intense_score, _ = analyze_entry_sentiment(None, "very happy", "neutral")
        self.assertLess(damp_score, base_score)
        self.assertLess(base_score, intense_score)

        # Indonesian post-position intensifier ("senang banget" > "senang")
        id_base, _ = analyze_entry_sentiment(None, "senang", "neutral")
        id_post, _ = analyze_entry_sentiment(None, "senang banget", "neutral")
        self.assertGreater(id_post, id_base)

    def test_emoji_prior_blending_and_lexical_dominance(self):
        # Non-lexical neutral text relies cleanly on emoji prior
        s_happy, l_happy = analyze_entry_sentiment(None, "Bought groceries and folded laundry.", "happy")
        s_neutral, l_neutral = analyze_entry_sentiment(None, "Bought groceries and folded laundry.", "neutral")
        s_sad, l_sad = analyze_entry_sentiment(None, "Bought groceries and folded laundry.", "sad")
        self.assertEqual((s_happy, l_happy), (0.35, "positive"))
        self.assertEqual((s_neutral, l_neutral), (0.0, "neutral"))
        self.assertEqual((s_sad, l_sad), (-0.35, "negative"))

        # Rich negative text still classifies negative even if user kept default "happy" emoji
        rich_neg_score, rich_neg_label = analyze_entry_sentiment(
            None,
            "Completely exhausted, anxious, stressed, frustrated, and miserable all evening.",
            "happy",
        )
        self.assertLessEqual(rich_neg_score, -0.4)
        self.assertEqual(rich_neg_label, "negative")
        self.assertGreaterEqual(rich_neg_score, -1.0)
        self.assertLessEqual(rich_neg_score, 1.0)

    def test_extract_keywords_filters_bilingual_stopwords_and_ranks(self):
        texts = [
            "The coffee morning routine with meditation and coffee helped me focus today.",
            "Saya sangat menikmati kopi dan meditation bersama teman di taman.",
            "Another peaceful coffee break and evening coding session.",
        ]
        keywords = extract_keywords(texts, top_k=5)
        words = [item["word"] for item in keywords]
        self.assertEqual(keywords[0], {"word": "coffee", "count": 3})
        self.assertIn("meditation", words)
        # Stopwords & short tokens must be excluded
        for stop in ("the", "and", "today", "with", "saya", "sangat", "dan", "me", "di"):
            self.assertNotIn(stop, words)


class TestWellbeingAnalytics(unittest.TestCase):
    def test_empty_period_returns_no_data_yet_and_full_daily_series(self):
        ref = datetime(2026, 4, 20, 10, 0, 0, tzinfo=timezone.utc)
        summary = build_wellbeing_analytics([], period="week", tzinfo=timezone.utc, reference_dt=ref)
        self.assertEqual(summary["period"], "week")
        self.assertEqual(summary["days"], 7)
        self.assertEqual(summary["start_date"], "2026-04-14")
        self.assertEqual(summary["end_date"], "2026-04-20")
        self.assertEqual(summary["total_entries"], 0)
        self.assertEqual(summary["active_days"], 0)
        self.assertEqual(summary["avg_sentiment"], 0.0)
        self.assertIsNone(summary["previous_avg_sentiment"])
        self.assertIsNone(summary["sentiment_delta"])
        self.assertEqual(summary["trend_direction"], "insufficient_data")
        self.assertEqual(summary["wellbeing_state"]["label"], "No Data Yet")
        self.assertEqual(summary["wellbeing_state"]["tone"], "empty")
        self.assertEqual(len(summary["daily_series"]), 7)
        self.assertTrue(all(d["entry_count"] == 0 and d["avg_sentiment"] is None for d in summary["daily_series"]))
        self.assertIsNone(summary["writing_time_breakdown"]["peak_window"])
        self.assertGreaterEqual(len(summary["insights"]), 3)

    def test_weekly_and_monthly_analytics_delta_timezones_legacy_and_weather(self):
        tz_wib = timezone(timedelta(hours=7))
        # Reference: 2026-04-20 10:00 UTC == 2026-04-20 17:00 UTC+7
        # Current 7d window: 2026-04-14 .. 2026-04-20
        # Previous 7d window: 2026-04-07 .. 2026-04-13
        ref = datetime(2026, 4, 20, 10, 0, 0, tzinfo=timezone.utc)

        entries = [
            # Previous 7d window (negative tone, stored sentiment)
            SimpleNamespace(
                created_at=datetime(2026, 4, 10, 10, 0, 0),  # Apr 10 17:00 WIB
                title="Stressful Sprint",
                content="Very stressed and overwhelmed with bugs.",
                emoji="sad",
                tags=["work"],
                word_count=6,
                sentiment_score=-0.7,
                sentiment_label="negative",
                weather_condition="Rain",
                weather_temp_c=24.0,
            ),
            # Current 7d window:
            # 1) Legacy entry (sentiment_score=None -> computed on-the-fly!)
            #    2026-04-18 19:00 UTC == 2026-04-19 02:00 UTC+7 (night window!)
            SimpleNamespace(
                created_at=datetime(2026, 4, 18, 19, 0, 0),
                title="Quiet Midnight",
                content="Grateful, calm, and joyful after finishing gardening project.",
                emoji="happy",
                tags=["gratitude", "garden"],
                word_count=8,
                sentiment_score=None,
                sentiment_label=None,
                weather_condition="Clear",
                weather_temp_c=26.5,
            ),
            # 2) Morning entry (2026-04-20 01:00 UTC == 2026-04-20 08:00 UTC+7 -> morning)
            SimpleNamespace(
                created_at=datetime(2026, 4, 20, 1, 0, 0),
                title="Morning Coffee",
                content="Awesome morning coffee and productive coding session.",
                emoji="happy",
                tags=["gratitude", "coding"],
                word_count=7,
                sentiment_score=0.72,
                sentiment_label="positive",
                weather_condition="Clear",
                weather_temp_c=29.0,
            ),
            # 3) Evening entry (2026-04-20 11:00 UTC == 2026-04-20 18:00 UTC+7 -> evening)
            SimpleNamespace(
                created_at=datetime(2026, 4, 20, 11, 0, 0),
                title="Evening Walk",
                content="Peaceful walk in the garden under light rain.",
                emoji="neutral",
                tags=["garden"],
                word_count=8,
                sentiment_score=0.42,
                sentiment_label="positive",
                weather_condition="Rain",
                weather_temp_c=25.0,
            ),
        ]

        weekly = build_wellbeing_analytics(entries, period="week", tzinfo=tz_wib, reference_dt=ref)
        self.assertEqual(weekly["days"], 7)
        self.assertEqual(weekly["start_date"], "2026-04-14")
        self.assertEqual(weekly["end_date"], "2026-04-20")
        self.assertEqual(weekly["total_entries"], 3)
        self.assertEqual(weekly["active_days"], 2)  # Apr 19 (from 19:00 UTC Apr 18!) and Apr 20
        self.assertEqual(weekly["total_words"], 23)
        self.assertAlmostEqual(weekly["avg_words_per_entry"], 7.7, places=1)
        self.assertGreater(weekly["avg_sentiment"], 0.4)
        self.assertEqual(weekly["previous_avg_sentiment"], -0.7)
        self.assertGreater(weekly["sentiment_delta"], 1.0)
        self.assertEqual(weekly["trend_direction"], "improving")
        self.assertEqual(weekly["wellbeing_state"]["label"], "Thriving")
        self.assertEqual(weekly["wellbeing_state"]["tone"], "positive")
        self.assertEqual(weekly["mood_distribution"], {"happy": 2, "neutral": 1, "sad": 0})
        self.assertEqual(weekly["sentiment_distribution"], {"positive": 3, "neutral": 0, "negative": 0})

        # Verify local time-of-day bucketing (08:00 morning, 18:00 evening, 02:00 night)
        self.assertEqual(weekly["writing_time_breakdown"]["morning"], 1)
        self.assertEqual(weekly["writing_time_breakdown"]["afternoon"], 0)
        self.assertEqual(weekly["writing_time_breakdown"]["evening"], 1)
        self.assertEqual(weekly["writing_time_breakdown"]["night"], 1)
        self.assertEqual(weekly["writing_time_breakdown"]["peak_window"], "morning")

        # Verify daily_series length and Apr 19 timezone shift
        self.assertEqual(len(weekly["daily_series"]), 7)
        by_date = {d["date"]: d for d in weekly["daily_series"]}
        self.assertEqual(by_date["2026-04-18"]["entry_count"], 0)
        self.assertEqual(by_date["2026-04-19"]["entry_count"], 1)
        self.assertEqual(by_date["2026-04-19"]["dominant_emoji"], "happy")
        self.assertEqual(by_date["2026-04-20"]["entry_count"], 2)
        self.assertEqual(by_date["2026-04-20"]["word_count"], 15)

        # Weather correlations & tags & insights
        self.assertEqual(weekly["weather_correlations"][0]["condition"], "Clear")
        self.assertEqual(weekly["weather_correlations"][0]["entry_count"], 2)
        self.assertEqual(weekly["weather_correlations"][1]["condition"], "Rain")
        self.assertEqual(weekly["weather_correlations"][1]["entry_count"], 1)
        self.assertEqual(weekly["top_tags"][0]["count"], 2)
        self.assertTrue(3 <= len(weekly["insights"]) <= 5)

        # Monthly (30d) includes all 4 entries in current window (Apr 10 + Apr 19 + Apr 20)
        monthly = build_wellbeing_analytics(entries, period="month", tzinfo=tz_wib, reference_dt=ref)
        self.assertEqual(monthly["period"], "month")
        self.assertEqual(monthly["days"], 30)
        self.assertEqual(len(monthly["daily_series"]), 30)
        self.assertEqual(monthly["total_entries"], 4)
        self.assertEqual(monthly["active_days"], 3)
        self.assertIsNone(monthly["previous_avg_sentiment"])
        self.assertEqual(monthly["trend_direction"], "insufficient_data")


class TestWeatherClient(unittest.TestCase):
    def test_wmo_weather_code_mapping(self):
        self.assertEqual(map_wmo_weather_code(0), "Clear")
        for code in (1, 2, 3):
            self.assertEqual(map_wmo_weather_code(code), "Partly Cloudy")
        for code in (45, 48):
            self.assertEqual(map_wmo_weather_code(code), "Fog")
        for code in (51, 53, 55, 57):
            self.assertEqual(map_wmo_weather_code(code), "Drizzle")
        for code in (61, 63, 65, 80, 82):
            self.assertEqual(map_wmo_weather_code(code), "Rain")
        for code in (71, 75, 85, 86):
            self.assertEqual(map_wmo_weather_code(code), "Snow")
        for code in (95, 96, 99):
            self.assertEqual(map_wmo_weather_code(code), "Thunderstorm")
        self.assertEqual(map_wmo_weather_code(42), "Cloudy")

    def test_weather_client_success_and_error_handling_offline(self):
        captured: dict = {}

        def fake_fetcher(url: str, timeout: float) -> dict:
            captured["url"] = url
            captured["timeout"] = timeout
            return {
                "current": {
                    "temperature_2m": 28.64,
                    "weather_code": 61,
                }
            }

        client = WeatherClient(timeout_seconds=3.5, fetcher=fake_fetcher)
        result = client.get_current_weather(-6.2088, 106.8456)
        self.assertEqual(
            result,
            {"condition": "Rain", "temperature_c": 28.6, "weather_code": 61},
        )
        self.assertIn("latitude=-6.2088", captured["url"])
        self.assertIn("longitude=106.8456", captured["url"])
        self.assertEqual(captured["timeout"], 3.5)

        # Timeout error -> WeatherServiceError
        timeout_client = WeatherClient(
            fetcher=lambda _u, _t: (_ for _ in ()).throw(TimeoutError("timed out"))
        )
        with self.assertRaises(WeatherServiceError):
            timeout_client.get_current_weather(0.0, 0.0)

        # Network URLError -> WeatherServiceError
        net_client = WeatherClient(
            fetcher=lambda _u, _t: (_ for _ in ()).throw(urllib.error.URLError("offline"))
        )
        with self.assertRaises(WeatherServiceError):
            net_client.get_current_weather(0.0, 0.0)

        # Malformed payload -> WeatherServiceError
        bad_client = WeatherClient(fetcher=lambda _u, _t: {"unexpected": True})
        with self.assertRaises(WeatherServiceError):
            bad_client.get_current_weather(0.0, 0.0)


class TestAnalyticsAndWeatherEndpoints(unittest.TestCase):
    def setUp(self):
        reset_rate_limiter()
        self.engine = create_engine(
            "sqlite:///:memory:",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        Base.metadata.create_all(bind=self.engine)
        self.SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=self.engine)

        def override_get_db():
            db = self.SessionLocal()
            try:
                yield db
            finally:
                db.close()

        main_module.app.dependency_overrides[get_db] = override_get_db
        self.alice_token = self._register_and_login("alice", "alice@example.com", "AlicePass123!")
        self.bob_token = self._register_and_login("bob", "bob@example.com", "BobPass123!")

    def tearDown(self):
        main_module.app.dependency_overrides.clear()
        Base.metadata.drop_all(bind=self.engine)
        self.engine.dispose()

    def _auth_headers(self, token: str) -> dict[str, str]:
        return {"Authorization": f"Bearer {token}", "Origin": PROD_ORIGIN}

    def _register_and_login(self, username: str, email: str, password: str) -> str:
        code, _, _ = run_request(
            main_module.app,
            "POST",
            "/api/auth/register",
            json_body={"username": username, "email": email, "password": password},
        )
        self.assertEqual(code, 201)

        code, _, body = run_request(
            main_module.app,
            "POST",
            "/api/auth/login",
            json_body={"email": email, "password": password},
        )
        self.assertEqual(code, 200)
        return json.loads(body)["access_token"]

    def test_post_and_patch_entries_persist_sentiment_and_weather(self):
        # Invalid weather values rejected (422)
        for bad_payload in (
            {"content": "Hello", "weather_temp_c": 99.0},
            {"content": "Hello", "weather_temp_c": -120.0},
            {"content": "Hello", "weather_condition": "x" * 51},
        ):
            code, _, _ = run_request(
                main_module.app,
                "POST",
                "/api/entries",
                headers=self._auth_headers(self.alice_token),
                json_body=bad_payload,
            )
            self.assertEqual(code, 422)

        # POST computes sentiment and persists weather
        code, _, body = run_request(
            main_module.app,
            "POST",
            "/api/entries",
            headers=self._auth_headers(self.alice_token),
            json_body={
                "title": "Sunny Walk",
                "content": "Feeling wonderful, grateful, and deeply energized today!",
                "emoji": "happy",
                "tags": ["outdoors"],
                "weather_condition": "  Clear  ",
                "weather_temp_c": 29.4,
            },
        )
        self.assertEqual(code, 201)
        created = json.loads(body)
        self.assertEqual(created["sentiment_label"], "positive")
        self.assertGreater(created["sentiment_score"], 0.5)
        self.assertEqual(created["weather_condition"], "Clear")
        self.assertEqual(created["weather_temp_c"], 29.4)

        # PATCH content & emoji recomputes sentiment and updates weather
        code, _, body = run_request(
            main_module.app,
            "PATCH",
            f"/api/entries/{created['id']}",
            headers=self._auth_headers(self.alice_token),
            json_body={
                "content": "Actually felt exhausted, anxious, and stressed all afternoon.",
                "emoji": "sad",
                "weather_condition": "Rain",
                "weather_temp_c": 22.0,
            },
        )
        self.assertEqual(code, 200)
        updated = json.loads(body)
        self.assertEqual(updated["sentiment_label"], "negative")
        self.assertLess(updated["sentiment_score"], -0.4)
        self.assertEqual(updated["weather_condition"], "Rain")
        self.assertEqual(updated["weather_temp_c"], 22.0)

        # Clearing weather fields to null works cleanly
        code, _, body = run_request(
            main_module.app,
            "PATCH",
            f"/api/entries/{created['id']}",
            headers=self._auth_headers(self.alice_token),
            json_body={"weather_condition": None, "weather_temp_c": None},
        )
        self.assertEqual(code, 200)
        cleared = json.loads(body)
        self.assertIsNone(cleared["weather_condition"])
        self.assertIsNone(cleared["weather_temp_c"])

    def test_analytics_summary_endpoint_isolation_and_legacy_fallback(self):
        # Unauthenticated -> 401
        code, _, _ = run_request(main_module.app, "GET", "/api/analytics/summary")
        self.assertEqual(code, 401)

        # Invalid period -> 422
        code, _, _ = run_request(
            main_module.app,
            "GET",
            "/api/analytics/summary",
            params={"period": "decade"},
            headers=self._auth_headers(self.alice_token),
        )
        self.assertEqual(code, 422)

        # Seed 2 entries for Alice (1 normal + 1 simulated legacy with NULL sentiment in DB)
        code, _, body1 = run_request(
            main_module.app,
            "POST",
            "/api/entries",
            headers=self._auth_headers(self.alice_token),
            json_body={
                "title": "Focused Morning",
                "content": "Productive coding and joyful coffee break.",
                "emoji": "happy",
                "tags": ["coding"],
                "weather_condition": "Clear",
                "weather_temp_c": 28.0,
            },
        )
        self.assertEqual(code, 201)

        code, _, body2 = run_request(
            main_module.app,
            "POST",
            "/api/entries",
            headers=self._auth_headers(self.alice_token),
            json_body={
                "title": "Legacy Note",
                "content": "Aku sangat bahagia dan bersyukur hari ini.",
                "emoji": "happy",
                "tags": ["gratitude"],
            },
        )
        self.assertEqual(code, 201)
        legacy_id = UUID(json.loads(body2)["id"])

        # Null out sentiment columns on entry 2 to simulate a pre-M3 database row
        db = self.SessionLocal()
        try:
            row = db.query(JournalEntryModel).filter(JournalEntryModel.id == legacy_id).first()
            row.sentiment_score = None
            row.sentiment_label = None
            db.commit()
        finally:
            db.close()

        # Bob's negative entry must not affect Alice's summary
        run_request(
            main_module.app,
            "POST",
            "/api/entries",
            headers=self._auth_headers(self.bob_token),
            json_body={
                "title": "Bob Bad Day",
                "content": "Miserable, terrible, hopeless, awful disaster.",
                "emoji": "sad",
                "tags": ["bobonly"],
                "weather_condition": "Thunderstorm",
                "weather_temp_c": 18.0,
            },
        )

        code, headers, body = run_request(
            main_module.app,
            "GET",
            "/api/analytics/summary",
            params={"period": "week", "tz_offset": 420},
            headers=self._auth_headers(self.alice_token),
        )
        self.assertEqual(code, 200)
        self.assertEqual(headers.get("access-control-allow-origin"), PROD_ORIGIN)
        summary = json.loads(body)
        self.assertEqual(summary["period"], "week")
        self.assertEqual(summary["days"], 7)
        self.assertEqual(summary["total_entries"], 2)
        self.assertEqual(summary["sentiment_distribution"], {"positive": 2, "neutral": 0, "negative": 0})
        self.assertGreater(summary["avg_sentiment"], 0.4)
        self.assertEqual(summary["wellbeing_state"]["label"], "Thriving")
        self.assertEqual(len(summary["daily_series"]), 7)
        self.assertEqual([w["condition"] for w in summary["weather_correlations"]], ["Clear"])
        self.assertNotIn("bobonly", [t["name"] for t in summary["top_tags"]])
        self.assertTrue(3 <= len(summary["insights"]) <= 5)

    def test_weather_current_endpoint_success_validation_and_503_with_cors(self):
        # Unauthenticated -> 401
        code, _, _ = run_request(
            main_module.app,
            "GET",
            "/api/weather/current",
            params={"lat": -6.2, "lon": 106.8},
        )
        self.assertEqual(code, 401)

        # Out-of-bounds lat/lon -> 422
        for bad_params in ({"lat": 95, "lon": 0}, {"lat": 0, "lon": 185}):
            code, _, _ = run_request(
                main_module.app,
                "GET",
                "/api/weather/current",
                params=bad_params,
                headers=self._auth_headers(self.alice_token),
            )
            self.assertEqual(code, 422)

        # Mocked success -> 200 with CORS
        ok_client = WeatherClient(
            fetcher=lambda _u, _t: {"current": {"temperature_2m": 30.2, "weather_code": 0}}
        )
        main_module.app.dependency_overrides[analytics_module.get_weather_client] = lambda: ok_client

        code, headers, body = run_request(
            main_module.app,
            "GET",
            "/api/weather/current",
            params={"lat": -6.2088, "lon": 106.8456},
            headers=self._auth_headers(self.alice_token),
        )
        self.assertEqual(code, 200)
        self.assertEqual(headers.get("access-control-allow-origin"), PROD_ORIGIN)
        self.assertEqual(
            json.loads(body),
            {"condition": "Clear", "temperature_c": 30.2, "weather_code": 0},
        )

        # Mocked provider error -> 503 JSON WITH CORS headers
        failing_client = WeatherClient(
            fetcher=lambda _u, _t: (_ for _ in ()).throw(TimeoutError("upstream timeout"))
        )
        main_module.app.dependency_overrides[analytics_module.get_weather_client] = lambda: failing_client

        code, headers, body = run_request(
            main_module.app,
            "GET",
            "/api/weather/current",
            params={"lat": -6.2088, "lon": 106.8456},
            headers=self._auth_headers(self.alice_token),
        )
        self.assertEqual(code, 503)
        self.assertEqual(headers.get("access-control-allow-origin"), PROD_ORIGIN)
        self.assertIn("detail", json.loads(body))

    def test_analytics_long_ranges_and_custom_date_range(self):
        # Create one entry today
        code, _, _ = run_request(
            main_module.app,
            "POST",
            "/api/entries",
            headers=self._auth_headers(self.alice_token),
            json_body={
                "title": "Long Range Check",
                "content": "Feeling calm, grateful, and optimistic for the year ahead.",
                "emoji": "happy",
                "tags": ["annual"],
            },
        )
        self.assertEqual(code, 201)

        # Last 6 months -> 180 days
        code, _, body = run_request(
            main_module.app,
            "GET",
            "/api/analytics/summary",
            params={"period": "6months", "tz_offset": 420},
            headers=self._auth_headers(self.alice_token),
        )
        self.assertEqual(code, 200)
        six_m = json.loads(body)
        self.assertEqual(six_m["period"], "6months")
        self.assertEqual(six_m["days"], 180)
        self.assertEqual(len(six_m["daily_series"]), 180)
        self.assertEqual(six_m["total_entries"], 1)

        # Last 1 year -> 365 days
        code, _, body = run_request(
            main_module.app,
            "GET",
            "/api/analytics/summary",
            params={"period": "year", "tz_offset": 420},
            headers=self._auth_headers(self.alice_token),
        )
        self.assertEqual(code, 200)
        one_y = json.loads(body)
        self.assertEqual(one_y["period"], "year")
        self.assertEqual(one_y["days"], 365)
        self.assertEqual(len(one_y["daily_series"]), 365)
        self.assertEqual(one_y["total_entries"], 1)

        # Custom range -> exact dates
        code, _, body = run_request(
            main_module.app,
            "GET",
            "/api/analytics/summary",
            params={
                "period": "custom",
                "start_date": "2026-12-01",
                "end_date": "2026-12-10",
                "tz_offset": 0,
            },
            headers=self._auth_headers(self.alice_token),
        )
        self.assertEqual(code, 200)
        custom = json.loads(body)
        self.assertEqual(custom["period"], "custom")
        self.assertEqual(custom["days"], 10)
        self.assertEqual(custom["start_date"], "2026-12-01")
        self.assertEqual(custom["end_date"], "2026-12-10")
        self.assertEqual(len(custom["daily_series"]), 10)

        # Custom range validation errors -> 422
        for bad_params in (
            {"period": "custom"},
            {"period": "custom", "start_date": "2026-12-20", "end_date": "2026-12-10"},
            {"period": "custom", "start_date": "not-a-date", "end_date": "2026-12-10"},
            {"period": "custom", "start_date": "2023-01-01", "end_date": "2026-12-31"},
        ):
            code, _, _ = run_request(
                main_module.app,
                "GET",
                "/api/analytics/summary",
                params=bad_params,
                headers=self._auth_headers(self.alice_token),
            )
            self.assertEqual(code, 422)

    def test_weather_client_met_no_fallback_and_cache(self):
        from app.adapters.weather_client import clear_weather_cache

        clear_weather_cache()
        calls: list[str] = []

        def fallback_fetcher(url: str, _timeout: float):
            calls.append(url)
            if "open-meteo.com" in url:
                raise TimeoutError("open-meteo rate limited")
            return {
                "properties": {
                    "timeseries": [
                        {
                            "data": {
                                "instant": {"details": {"air_temperature": 27.6}},
                                "next_1_hours": {"summary": {"symbol_code": "heavyrain"}},
                            }
                        }
                    ]
                }
            }

        client = WeatherClient(
            fetcher=fallback_fetcher,
            use_cache=True,
            enable_fallback=True,
        )
        first = client.get_current_weather(-6.2088, 106.8456)
        self.assertEqual(first, {"condition": "Rain", "temperature_c": 27.6, "weather_code": 61})
        self.assertEqual(len(calls), 2)

        # Second call in same area hits cache without extra HTTP calls
        second = client.get_current_weather(-6.2088, 106.8456)
        self.assertEqual(second, first)
        self.assertEqual(len(calls), 2)
        clear_weather_cache()


if __name__ == "__main__":
    unittest.main()
