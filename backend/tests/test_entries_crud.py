import asyncio
import json
import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import MagicMock, patch
from urllib.parse import urlencode
from uuid import UUID, uuid4

from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.adapters.database.migrations import ENTRIES_USER_CREATED_AT_INDEX, run_migrations
from app.adapters.database.models import JournalEntryModel
from app.adapters.database.session import Base, get_db
from app.core.entities import JournalEntryEntity, StreakCalculator, normalize_tags, normalize_title
from app.core.timezones import (
    ensure_utc,
    local_date_bounds_utc,
    local_month_bounds_utc,
    resolve_timezone,
    to_local_date,
)
from app.infrastructure import main as main_module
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


class TestDatabaseMigrations(unittest.TestCase):
    def test_idempotent_migrations_upgrade_legacy_sqlite_table_without_repeating_ddl(self):
        engine = create_engine(
            "sqlite:///:memory:",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        try:
            # Create a legacy 'entries' table missing emoji, title, tags, and composite index
            with engine.begin() as conn:
                conn.execute(
                    text(
                        """
                        CREATE TABLE entries (
                            id VARCHAR(36) PRIMARY KEY,
                            user_id VARCHAR(36) NOT NULL,
                            content TEXT NOT NULL,
                            word_count INTEGER NOT NULL DEFAULT 0,
                            created_at DATETIME NOT NULL,
                            updated_at DATETIME NOT NULL
                        )
                        """
                    )
                )
                conn.execute(
                    text(
                        """
                        INSERT INTO entries (id, user_id, content, word_count, created_at, updated_at)
                        VALUES ('11111111-1111-1111-1111-111111111111',
                                '22222222-2222-2222-2222-222222222222',
                                'legacy entry', 2, '2026-04-01 10:00:00', '2026-04-01 10:00:00')
                        """
                    )
                )

            applied_first = run_migrations(engine)
            self.assertTrue(applied_first)

            inspector = inspect(engine)
            columns = {col["name"] for col in inspector.get_columns("entries")}
            indexes = {idx["name"] for idx in inspector.get_indexes("entries")}
            self.assertTrue(
                {
                    "emoji",
                    "title",
                    "tags",
                    "sentiment_score",
                    "sentiment_label",
                    "weather_condition",
                    "weather_temp_c",
                }.issubset(columns)
            )
            self.assertIn(ENTRIES_USER_CREATED_AT_INDEX, indexes)

            with engine.connect() as conn:
                row = conn.execute(
                    text("SELECT emoji, title, tags FROM entries")
                ).fetchone()
            self.assertEqual(row[0], "happy")
            self.assertIsNone(row[1])
            self.assertEqual(row[2], "[]")

            # Second run should be a complete no-op without opening a DDL transaction
            with patch.object(engine, "begin") as mock_begin:
                applied_second = run_migrations(engine)
            self.assertFalse(applied_second)
            mock_begin.assert_not_called()
        finally:
            engine.dispose()

    def test_postgres_migration_uses_if_not_exists_and_json_default(self):
        fake_engine = MagicMock()
        fake_engine.dialect.name = "postgresql"
        executed_sql: list[str] = []

        fake_conn = MagicMock()
        fake_conn.execute.side_effect = lambda stmt: executed_sql.append(str(stmt))
        fake_engine.begin.return_value.__enter__.return_value = fake_conn

        fake_inspector = MagicMock()
        fake_inspector.has_table.return_value = True
        fake_inspector.get_columns.return_value = [{"name": "id"}, {"name": "content"}]
        fake_inspector.get_indexes.return_value = []

        applied = run_migrations(fake_engine, inspector=fake_inspector)
        self.assertTrue(applied)
        self.assertEqual(len(executed_sql), 9)
        self.assertTrue(any("ADD COLUMN IF NOT EXISTS token_version" in sql for sql in executed_sql))
        self.assertTrue(any("ADD COLUMN IF NOT EXISTS emoji" in sql for sql in executed_sql))
        self.assertTrue(any("ADD COLUMN IF NOT EXISTS title" in sql for sql in executed_sql))
        self.assertTrue(
            any("ADD COLUMN IF NOT EXISTS tags JSON NOT NULL DEFAULT '[]'::json" in sql for sql in executed_sql)
        )
        self.assertTrue(any("ADD COLUMN IF NOT EXISTS sentiment_score" in sql for sql in executed_sql))
        self.assertTrue(any("ADD COLUMN IF NOT EXISTS sentiment_label" in sql for sql in executed_sql))
        self.assertTrue(any("ADD COLUMN IF NOT EXISTS weather_condition" in sql for sql in executed_sql))
        self.assertTrue(any("ADD COLUMN IF NOT EXISTS weather_temp_c" in sql for sql in executed_sql))
        self.assertTrue(
            any("CREATE INDEX IF NOT EXISTS ix_entries_user_id_created_at" in sql for sql in executed_sql)
        )


class TestTimezonesAndDomain(unittest.TestCase):
    def test_ensure_utc_handles_naive_and_aware_datetimes(self):
        naive = datetime(2026, 4, 10, 19, 0, 0)
        aware_utc = ensure_utc(naive)
        self.assertEqual(aware_utc.tzinfo, timezone.utc)
        self.assertEqual(aware_utc.hour, 19)

        utc_plus_7 = timezone(timedelta(hours=7))
        local_dt = datetime(2026, 4, 11, 2, 0, 0, tzinfo=utc_plus_7)
        converted = ensure_utc(local_dt)
        self.assertEqual(converted, datetime(2026, 4, 10, 19, 0, 0, tzinfo=timezone.utc))

    def test_resolve_timezone_fallback_and_offset_clamping(self):
        self.assertEqual(resolve_timezone("UTC"), timezone.utc)
        self.assertEqual(resolve_timezone(None, None), timezone.utc)

        # Invalid IANA zone falls back to tz_offset
        tz_wib = resolve_timezone("Invalid/Nonexistent", 420)
        self.assertEqual(tz_wib.utcoffset(None), timedelta(minutes=420))

        # Extreme offsets are safely clamped to [-720, 840]
        self.assertEqual(resolve_timezone(None, -9999).utcoffset(None), timedelta(minutes=-720))
        self.assertEqual(resolve_timezone(None, 9999).utcoffset(None), timedelta(minutes=840))

    def test_local_date_and_month_bounds_utc(self):
        tz_wib = timezone(timedelta(hours=7))
        start_utc, end_utc = local_date_bounds_utc("2026-04-10", tz_wib)
        self.assertEqual(start_utc, datetime(2026, 4, 9, 17, 0, 0))
        self.assertEqual(end_utc, datetime(2026, 4, 10, 17, 0, 0))

        m_start, m_end = local_month_bounds_utc(2026, 4, tz_wib)
        self.assertEqual(m_start, datetime(2026, 3, 31, 17, 0, 0))
        self.assertEqual(m_end, datetime(2026, 4, 30, 17, 0, 0))

        with self.assertRaises(ValueError):
            local_date_bounds_utc("20260410", tz_wib)
        with self.assertRaises(ValueError):
            local_date_bounds_utc("2026-02-30", tz_wib)

    def test_normalize_tags_and_title(self):
        self.assertIsNone(normalize_title("   "))
        self.assertEqual(normalize_title("  Morning Notes  "), "Morning Notes")

        raw = [
            "  #Work ",
            "work",
            "##Gratitude",
            "",
            "###",
            "   ",
            "A" * 40,
            "tag3",
            "tag4",
            "tag5",
            "tag6",
            "tag7",
            "tag8",
            "tag9",
            "tag10",
            "tag11_overflow",
        ]
        normalized = normalize_tags(raw)
        self.assertEqual(len(normalized), 10)
        self.assertEqual(normalized[0], "work")
        self.assertEqual(normalized[1], "gratitude")
        self.assertEqual(normalized[2], "a" * 32)
        self.assertNotIn("tag11_overflow", normalized)

    def test_streak_calculator_timezone_boundary_1900_utc_is_next_day_utc_plus_7(self):
        # 2026-04-10 19:00 UTC == 2026-04-11 02:00 UTC+7
        tz_wib = timezone(timedelta(hours=7))
        entry_1 = datetime(2026, 4, 10, 16, 0, 0)  # Apr 10 23:00 UTC+7
        entry_2 = datetime(2026, 4, 10, 19, 0, 0)  # Apr 11 02:00 UTC+7
        ref_now = datetime(2026, 4, 11, 10, 0, 0, tzinfo=timezone.utc)  # Apr 11 17:00 UTC+7

        calc = StreakCalculator([entry_1, entry_2])

        # In UTC: both entries happened on Apr 10, today is Apr 11 -> wrote_today=False, streak=1
        utc_stats = calc.calculate(reference_date=ref_now, tzinfo=timezone.utc)
        self.assertEqual(utc_stats["wrote_today"], False)
        self.assertEqual(utc_stats["current_streak"], 1)
        self.assertEqual(utc_stats["longest_streak"], 1)

        # In UTC+7: Apr 10 and Apr 11 -> wrote_today=True, 2-day streak!
        wib_stats = calc.calculate(reference_date=ref_now, tzinfo=tz_wib)
        self.assertEqual(wib_stats["wrote_today"], True)
        self.assertEqual(wib_stats["current_streak"], 2)
        self.assertEqual(wib_stats["longest_streak"], 2)
        self.assertEqual(wib_stats["total_entries"], 2)


class TestEntriesApiEndToEnd(unittest.TestCase):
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

    def _auth_headers(self, token: str, *, origin: str | None = None) -> dict[str, str]:
        headers = {"Authorization": f"Bearer {token}"}
        if origin:
            headers["Origin"] = origin
        return headers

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

    def _set_entry_timestamps(self, entry_id: str, created_at: datetime, updated_at: datetime | None = None):
        db = self.SessionLocal()
        try:
            entry = db.query(JournalEntryModel).filter(JournalEntryModel.id == UUID(entry_id)).first()
            entry.created_at = created_at
            entry.updated_at = updated_at or created_at
            db.commit()
        finally:
            db.close()

    def test_auth_error_messages_are_english(self):
        code, _, body = run_request(
            main_module.app,
            "POST",
            "/api/auth/register",
            json_body={"username": "alice2", "email": "alice@example.com", "password": "Password123!"},
        )
        self.assertEqual(code, 400)
        self.assertEqual(json.loads(body)["detail"], "Email is already registered.")

        code, _, body = run_request(
            main_module.app,
            "POST",
            "/api/auth/login",
            json_body={"email": "alice@example.com", "password": "WrongPassword!"},
        )
        self.assertEqual(code, 401)
        self.assertEqual(json.loads(body)["detail"], "Invalid email or password.")

    def test_create_validation_and_utc_serialization(self):
        # Blank content rejected (422)
        for bad_payload in (
            {"content": "", "emoji": "happy"},
            {"content": "   \n\t  ", "emoji": "happy"},
            {"content": "Valid", "emoji": "excited"},
            {"title": "a" * 151, "content": "Valid", "emoji": "happy"},
            {"content": "a" * 20001, "emoji": "happy"},
        ):
            code, _, _ = run_request(
                main_module.app,
                "POST",
                "/api/entries",
                headers=self._auth_headers(self.alice_token),
                json_body=bad_payload,
            )
            self.assertEqual(code, 422, f"Expected 422 for payload: {bad_payload}")

        # Valid create normalizes title, tags, word_count, and returns explicit UTC ISO timestamps
        code, _, body = run_request(
            main_module.app,
            "POST",
            "/api/entries",
            headers=self._auth_headers(self.alice_token),
            json_body={
                "title": "  Morning Reflection  ",
                "content": "  Feeling grateful for today's calm start.  ",
                "emoji": "happy",
                "tags": ["#Gratitude", " gratitude ", "#Morning", ""],
            },
        )
        self.assertEqual(code, 201)
        data = json.loads(body)
        self.assertEqual(data["title"], "Morning Reflection")
        self.assertEqual(data["content"], "Feeling grateful for today's calm start.")
        self.assertEqual(data["emoji"], "happy")
        self.assertEqual(data["tags"], ["gratitude", "morning"])
        self.assertEqual(data["word_count"], 6)
        self.assertTrue(
            data["created_at"].endswith("Z") or data["created_at"].endswith("+00:00"),
            f"Expected explicit UTC timezone in created_at: {data['created_at']}",
        )
        self.assertTrue(
            data["updated_at"].endswith("Z") or data["updated_at"].endswith("+00:00"),
            f"Expected explicit UTC timezone in updated_at: {data['updated_at']}",
        )

    def test_list_filters_pagination_headers_and_cors_expose_headers(self):
        entries_spec = [
            ("Morning Coffee", "Enjoyed a quiet espresso", "happy", ["morning", "art"], datetime(2026, 4, 9, 19, 0, 0)),
            ("Deep Work", "Finished refactoring the API", "neutral", ["work", "smart"], datetime(2026, 4, 10, 8, 0, 0)),
            ("Rainy Walk", "A thoughtful walk in the rain", "sad", ["reflection"], datetime(2026, 4, 10, 12, 0, 0)),
            ("Evening Sketch", "Drew clouds at sunset", "happy", ["art", "evening"], datetime(2026, 4, 11, 10, 0, 0)),
            ("Weekend Plan", "Planning a mountain hike", "happy", ["outdoors"], datetime(2026, 4, 12, 9, 0, 0)),
        ]
        for title, content, emoji, tags, ts in entries_spec:
            code, _, body = run_request(
                main_module.app,
                "POST",
                "/api/entries",
                headers=self._auth_headers(self.alice_token),
                json_body={"title": title, "content": content, "emoji": emoji, "tags": tags},
            )
            self.assertEqual(code, 201)
            self._set_entry_timestamps(json.loads(body)["id"], ts)

        # Create one entry for Bob to ensure strict user isolation
        run_request(
            main_module.app,
            "POST",
            "/api/entries",
            headers=self._auth_headers(self.bob_token),
            json_body={"title": "Bob Secret", "content": "espresso art secret", "emoji": "happy", "tags": ["art"]},
        )

        # Pagination + X-Total-Count + CORS expose headers
        code, headers, body = run_request(
            main_module.app,
            "GET",
            "/api/entries",
            params={"page": 1, "limit": 2},
            headers=self._auth_headers(self.alice_token, origin=PROD_ORIGIN),
        )
        self.assertEqual(code, 200)
        self.assertEqual(headers.get("x-total-count"), "5")
        exposed = headers.get("access-control-expose-headers", "")
        self.assertIn("X-Total-Count", exposed)
        self.assertIn("Content-Disposition", exposed)
        page1 = json.loads(body)
        self.assertEqual(len(page1), 2)
        self.assertEqual(page1[0]["title"], "Weekend Plan")
        self.assertEqual(page1[1]["title"], "Evening Sketch")

        # Page 3 returns remaining 1 item
        code, headers, body = run_request(
            main_module.app,
            "GET",
            "/api/entries",
            params={"page": 3, "limit": 2},
            headers=self._auth_headers(self.alice_token),
        )
        self.assertEqual(code, 200)
        self.assertEqual(headers.get("x-total-count"), "5")
        page3 = json.loads(body)
        self.assertEqual(len(page3), 1)
        self.assertEqual(page3[0]["title"], "Morning Coffee")

        # q matches title, content, or tags (case-insensitive)
        for query, expected_title in (
            ("COFFEE", "Morning Coffee"),
            ("refactoring", "Deep Work"),
            ("OUTDOORS", "Weekend Plan"),
        ):
            code, headers, body = run_request(
                main_module.app,
                "GET",
                "/api/entries",
                params={"q": query},
                headers=self._auth_headers(self.alice_token),
            )
            self.assertEqual(code, 200)
            self.assertEqual(headers.get("x-total-count"), "1")
            self.assertEqual(json.loads(body)[0]["title"], expected_title)

        # tag filter is exact (art must NOT match smart!)
        code, headers, body = run_request(
            main_module.app,
            "GET",
            "/api/entries",
            params={"tag": "ART"},
            headers=self._auth_headers(self.alice_token),
        )
        self.assertEqual(code, 200)
        self.assertEqual(headers.get("x-total-count"), "2")
        titles = {e["title"] for e in json.loads(body)}
        self.assertEqual(titles, {"Morning Coffee", "Evening Sketch"})

        # emoji filter
        code, headers, body = run_request(
            main_module.app,
            "GET",
            "/api/entries",
            params={"emoji": "sad"},
            headers=self._auth_headers(self.alice_token),
        )
        self.assertEqual(code, 200)
        self.assertEqual(headers.get("x-total-count"), "1")
        self.assertEqual(json.loads(body)[0]["title"], "Rainy Walk")

        # date filter respects tz_offset: 2026-04-09 19:00 UTC is 2026-04-10 02:00 UTC+7!
        code, headers, body = run_request(
            main_module.app,
            "GET",
            "/api/entries",
            params={"date": "2026-04-10", "tz_offset": 420},
            headers=self._auth_headers(self.alice_token),
        )
        self.assertEqual(code, 200)
        self.assertEqual(headers.get("x-total-count"), "3")
        titles_wib = {e["title"] for e in json.loads(body)}
        self.assertEqual(titles_wib, {"Morning Coffee", "Deep Work", "Rainy Walk"})

        # Invalid date param returns 422
        code, _, _ = run_request(
            main_module.app,
            "GET",
            "/api/entries",
            params={"date": "not-a-date"},
            headers=self._auth_headers(self.alice_token),
        )
        self.assertEqual(code, 422)

    def test_patch_delete_and_ownership_isolation(self):
        code, _, body = run_request(
            main_module.app,
            "POST",
            "/api/entries",
            headers=self._auth_headers(self.alice_token),
            json_body={
                "title": "Initial Title",
                "content": "One two three",
                "emoji": "neutral",
                "tags": ["draft"],
            },
        )
        self.assertEqual(code, 201)
        created = json.loads(body)
        entry_id = created["id"]
        old_ts = datetime(2026, 4, 1, 10, 0, 0)
        self._set_entry_timestamps(entry_id, old_ts, old_ts)

        # Bob cannot PATCH or DELETE Alice's entry (strict 404 isolation)
        code, _, _ = run_request(
            main_module.app,
            "PATCH",
            f"/api/entries/{entry_id}",
            headers=self._auth_headers(self.bob_token),
            json_body={"content": "Hacked!"},
        )
        self.assertEqual(code, 404)

        code, _, _ = run_request(
            main_module.app,
            "DELETE",
            f"/api/entries/{entry_id}",
            headers=self._auth_headers(self.bob_token),
        )
        self.assertEqual(code, 404)

        # Invalid PATCH content returns 422
        code, _, _ = run_request(
            main_module.app,
            "PATCH",
            f"/api/entries/{entry_id}",
            headers=self._auth_headers(self.alice_token),
            json_body={"content": "   "},
        )
        self.assertEqual(code, 422)

        code, _, _ = run_request(
            main_module.app,
            "PATCH",
            f"/api/entries/{entry_id}",
            headers=self._auth_headers(self.alice_token),
            json_body={"content": None},
        )
        self.assertEqual(code, 422)

        # Valid partial PATCH recalculates word_count & bumps updated_at while preserving other fields
        code, _, body = run_request(
            main_module.app,
            "PATCH",
            f"/api/entries/{entry_id}",
            headers=self._auth_headers(self.alice_token),
            json_body={"content": "Updated content with six distinct words", "emoji": "happy"},
        )
        self.assertEqual(code, 200)
        updated = json.loads(body)
        self.assertEqual(updated["title"], "Initial Title")
        self.assertEqual(updated["tags"], ["draft"])
        self.assertEqual(updated["emoji"], "happy")
        self.assertEqual(updated["word_count"], 6)
        self.assertNotEqual(updated["updated_at"], updated["created_at"])

        # Clearing title via explicit null and replacing tags
        code, _, body = run_request(
            main_module.app,
            "PATCH",
            f"/api/entries/{entry_id}",
            headers=self._auth_headers(self.alice_token),
            json_body={"title": None, "tags": ["#Final", "Revised"]},
        )
        self.assertEqual(code, 200)
        cleared = json.loads(body)
        self.assertIsNone(cleared["title"])
        self.assertEqual(cleared["tags"], ["final", "revised"])

        # Delete entry -> 204 empty body
        code, _, body = run_request(
            main_module.app,
            "DELETE",
            f"/api/entries/{entry_id}",
            headers=self._auth_headers(self.alice_token),
        )
        self.assertEqual(code, 204)
        self.assertEqual(body, b"")

        # Deleting again -> 404
        code, _, _ = run_request(
            main_module.app,
            "DELETE",
            f"/api/entries/{entry_id}",
            headers=self._auth_headers(self.alice_token),
        )
        self.assertEqual(code, 404)

    def test_stats_tags_calendar_and_export_endpoints(self):
        # Seed entries spanning timezone boundary
        # 2026-03-31 19:00 UTC -> 2026-04-01 02:00 UTC+7
        # 2026-04-10 08:00 UTC -> 2026-04-10 15:00 UTC+7 (sad)
        # 2026-04-10 12:00 UTC -> 2026-04-10 19:00 UTC+7 (sad)
        # 2026-04-10 14:00 UTC -> 2026-04-10 21:00 UTC+7 (happy) -> Apr 10 dominant = sad (2 vs 1)
        # 2026-04-10 19:00 UTC -> 2026-04-11 02:00 UTC+7 (neutral)
        seeded = [
            ("Early April WIB", "Two words", "happy", ["alpha", "zeta"], datetime(2026, 3, 31, 19, 0, 0)),
            ("Morning Blues", "One two three", "sad", ["beta", "alpha"], datetime(2026, 4, 10, 8, 0, 0)),
            ("Afternoon Dip", "Four words right here", "sad", ["alpha"], datetime(2026, 4, 10, 12, 0, 0)),
            ("Better Evening", "Feeling much better now today", "happy", ["beta"], datetime(2026, 4, 10, 14, 0, 0)),
            ("Late Night Note", "Quiet midnight thoughts", "neutral", ["gamma"], datetime(2026, 4, 10, 19, 0, 0)),
        ]
        for title, content, emoji, tags, ts in seeded:
            code, _, body = run_request(
                main_module.app,
                "POST",
                "/api/entries",
                headers=self._auth_headers(self.alice_token),
                json_body={"title": title, "content": content, "emoji": emoji, "tags": tags},
            )
            self.assertEqual(code, 201)
            self._set_entry_timestamps(json.loads(body)["id"], ts)

        # Bob's entry must not leak into Alice's stats, tags, calendar, or export
        run_request(
            main_module.app,
            "POST",
            "/api/entries",
            headers=self._auth_headers(self.bob_token),
            json_body={"title": "Bob Only", "content": "Private bob text", "emoji": "sad", "tags": ["bobtag"]},
        )

        # 1. /api/entries/stats with frozen "now" = 2026-04-11 10:00 UTC (2026-04-11 17:00 UTC+7)
        fixed_now = datetime(2026, 4, 11, 10, 0, 0, tzinfo=timezone.utc)
        with patch("app.core.entities.datetime") as mock_dt:
            mock_dt.now.return_value = fixed_now

            # UTC: entries on Mar 31 and Apr 10 -> today is Apr 11 -> wrote_today=False, streak=1
            code, _, body = run_request(
                main_module.app,
                "GET",
                "/api/entries/stats",
                params={"tz": "UTC"},
                headers=self._auth_headers(self.alice_token),
            )
            self.assertEqual(code, 200)
            stats_utc = json.loads(body)
            self.assertEqual(stats_utc["total_entries"], 5)
            self.assertEqual(stats_utc["total_words"], 2 + 3 + 4 + 5 + 3)
            self.assertEqual(stats_utc["mood_counts"], {"happy": 2, "neutral": 1, "sad": 2})
            self.assertEqual(stats_utc["wrote_today"], False)
            self.assertEqual(stats_utc["current_streak"], 1)
            self.assertEqual(stats_utc["longest_streak"], 1)

            # UTC+7 (tz_offset=420): Apr 1, Apr 10, Apr 11 -> wrote_today=True, streak=2!
            code, _, body = run_request(
                main_module.app,
                "GET",
                "/api/entries/stats",
                params={"tz_offset": 420},
                headers=self._auth_headers(self.alice_token),
            )
            self.assertEqual(code, 200)
            stats_wib = json.loads(body)
            self.assertEqual(stats_wib["wrote_today"], True)
            self.assertEqual(stats_wib["current_streak"], 2)
            self.assertEqual(stats_wib["longest_streak"], 2)

        # 2. /api/entries/tags sorted by count desc, then name asc
        code, _, body = run_request(
            main_module.app,
            "GET",
            "/api/entries/tags",
            headers=self._auth_headers(self.alice_token),
        )
        self.assertEqual(code, 200)
        self.assertEqual(
            json.loads(body),
            {
                "tags": [
                    {"name": "alpha", "count": 3},
                    {"name": "beta", "count": 2},
                    {"name": "gamma", "count": 1},
                    {"name": "zeta", "count": 1},
                ]
            },
        )

        # 3. /api/entries/calendar for April 2026 in UTC+7
        code, _, body = run_request(
            main_module.app,
            "GET",
            "/api/entries/calendar",
            params={"year": 2026, "month": 4, "tz_offset": 420},
            headers=self._auth_headers(self.alice_token),
        )
        self.assertEqual(code, 200)
        cal = json.loads(body)
        self.assertEqual(cal["year"], 2026)
        self.assertEqual(cal["month"], 4)
        self.assertEqual(set(cal["days"].keys()), {"2026-04-01", "2026-04-10", "2026-04-11"})
        self.assertEqual(
            cal["days"]["2026-04-01"],
            {
                "count": 1,
                "word_count": 2,
                "dominant_emoji": "happy",
                "emojis": {"happy": 1, "neutral": 0, "sad": 0},
            },
        )
        self.assertEqual(
            cal["days"]["2026-04-10"],
            {
                "count": 3,
                "word_count": 12,
                "dominant_emoji": "sad",
                "emojis": {"happy": 1, "neutral": 0, "sad": 2},
            },
        )
        self.assertEqual(
            cal["days"]["2026-04-11"],
            {
                "count": 1,
                "word_count": 3,
                "dominant_emoji": "neutral",
                "emojis": {"happy": 0, "neutral": 1, "sad": 0},
            },
        )

        # 4. /api/entries/export (Markdown)
        code, headers, body = run_request(
            main_module.app,
            "GET",
            "/api/entries/export",
            params={"format": "markdown", "tz_offset": 420},
            headers=self._auth_headers(self.alice_token, origin=PROD_ORIGIN),
        )
        self.assertEqual(code, 200)
        self.assertTrue(headers.get("content-type", "").startswith("text/markdown"))
        self.assertEqual(
            headers.get("content-disposition"),
            'attachment; filename="word-journaling-export.md"',
        )
        md_text = body.decode("utf-8")
        self.assertIn("# Word Journaling Export", md_text)
        self.assertIn("## Late Night Note", md_text)
        self.assertIn("#alpha", md_text)
        self.assertNotIn("Private bob text", md_text)

        # 5. /api/entries/export (JSON)
        code, headers, body = run_request(
            main_module.app,
            "GET",
            "/api/entries/export",
            params={"format": "json"},
            headers=self._auth_headers(self.alice_token),
        )
        self.assertEqual(code, 200)
        self.assertTrue(headers.get("content-type", "").startswith("application/json"))
        self.assertEqual(
            headers.get("content-disposition"),
            'attachment; filename="word-journaling-export.json"',
        )
        exported = json.loads(body)
        self.assertEqual(exported["total_entries"], 5)
        self.assertEqual(len(exported["entries"]), 5)
        self.assertEqual(exported["user"]["username"], "alice")
        self.assertTrue(
            all(e["created_at"].endswith("Z") or e["created_at"].endswith("+00:00") for e in exported["entries"])
        )
        self.assertTrue(all("Private bob text" not in e["content"] for e in exported["entries"]))

        # Invalid export format -> 422
        code, _, _ = run_request(
            main_module.app,
            "GET",
            "/api/entries/export",
            params={"format": "csv"},
            headers=self._auth_headers(self.alice_token),
        )
        self.assertEqual(code, 422)

    def test_empty_user_endpoints_and_unauthenticated_protection(self):
        # Unauthenticated requests must be rejected with 401
        for method, path in (
            ("GET", "/api/entries"),
            ("POST", "/api/entries"),
            ("GET", "/api/entries/stats"),
            ("GET", "/api/entries/tags"),
            ("GET", "/api/entries/calendar"),
            ("GET", "/api/entries/export"),
            ("PATCH", f"/api/entries/{uuid4()}"),
            ("DELETE", f"/api/entries/{uuid4()}"),
        ):
            code, _, _ = run_request(
                main_module.app,
                method,
                path,
                json_body={"content": "hello"} if method in ("POST", "PATCH") else None,
            )
            self.assertEqual(code, 401, f"Expected 401 for {method} {path}")

        # Fresh user with zero entries gets clean empty responses
        charlie_token = self._register_and_login("charlie", "charlie@example.com", "CharliePass123!")

        code, headers, body = run_request(
            main_module.app,
            "GET",
            "/api/entries",
            headers=self._auth_headers(charlie_token),
        )
        self.assertEqual(code, 200)
        self.assertEqual(headers.get("x-total-count"), "0")
        self.assertEqual(json.loads(body), [])

        code, _, body = run_request(
            main_module.app,
            "GET",
            "/api/entries/stats",
            headers=self._auth_headers(charlie_token),
        )
        self.assertEqual(code, 200)
        self.assertEqual(
            json.loads(body),
            {
                "current_streak": 0,
                "longest_streak": 0,
                "total_entries": 0,
                "wrote_today": False,
                "total_words": 0,
                "mood_counts": {"happy": 0, "neutral": 0, "sad": 0},
            },
        )

        code, _, body = run_request(
            main_module.app,
            "GET",
            "/api/entries/tags",
            headers=self._auth_headers(charlie_token),
        )
        self.assertEqual(code, 200)
        self.assertEqual(json.loads(body), {"tags": []})

        code, _, body = run_request(
            main_module.app,
            "GET",
            "/api/entries/calendar",
            params={"year": 2026, "month": 4},
            headers=self._auth_headers(charlie_token),
        )
        self.assertEqual(code, 200)
        self.assertEqual(json.loads(body), {"year": 2026, "month": 4, "days": {}})

        code, _, body = run_request(
            main_module.app,
            "GET",
            "/api/entries/export",
            params={"format": "markdown"},
            headers=self._auth_headers(charlie_token),
        )
        self.assertEqual(code, 200)
        self.assertIn("*No journal entries yet.*", body.decode("utf-8"))


if __name__ == "__main__":
    unittest.main()
