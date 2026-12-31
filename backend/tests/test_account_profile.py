import asyncio
import json
import sys
import unittest
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from urllib.parse import urlencode
from uuid import UUID, uuid4

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.adapters.database.models import JournalEntryModel, UserModel
from app.adapters.database.session import Base, get_db
from app.core import security
from app.infrastructure import main as main_module
from app.infrastructure.api import auth as auth_module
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


class TrackingSession:
    """Minimal DB session spy for verifying db.rollback() executes before bcrypt."""

    def __init__(self, user_obj):
        self.user_obj = user_obj
        self.events: list[str] = []
        self.updates: list[dict] = []
        self.added: list = []

    def query(self, *_args, **_kwargs):
        self.events.append("query")
        session = self

        class _Query:
            def filter(self, *_a, **_kw):
                return self

            def first(self):
                return session.user_obj

            def update(self, values: dict):
                session.events.append("update")
                session.updates.append(values)
                if "password_hash" in values:
                    session.user_obj.password_hash = values["password_hash"]
                return 1

        return _Query()

    def add(self, obj):
        self.events.append("add")
        self.added.append(obj)

    def refresh(self, _obj):
        self.events.append("refresh")

    def rollback(self):
        self.events.append("rollback")

    def commit(self):
        self.events.append("commit")

    def close(self):
        self.events.append("close")


class TestAccountProfileAndCalendar(unittest.TestCase):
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

    def _set_entry_created_at(self, entry_id: str, created_at: datetime):
        db = self.SessionLocal()
        try:
            entry = db.query(JournalEntryModel).filter(JournalEntryModel.id == UUID(entry_id)).first()
            entry.created_at = created_at
            entry.updated_at = created_at
            db.commit()
        finally:
            db.close()

    def test_get_me_returns_explicit_utc_created_at(self):
        code, headers, body = run_request(
            main_module.app,
            "GET",
            "/api/auth/me",
            headers=self._auth_headers(self.alice_token),
        )
        self.assertEqual(code, 200)
        self.assertEqual(headers.get("access-control-allow-origin"), PROD_ORIGIN)
        payload = json.loads(body)
        self.assertEqual(payload["username"], "alice")
        self.assertEqual(payload["email"], "alice@example.com")
        self.assertIn("created_at", payload)
        self.assertIsNotNone(payload["created_at"])
        self.assertTrue(
            payload["created_at"].endswith("Z") or payload["created_at"].endswith("+00:00"),
            f"Expected explicit UTC timezone in created_at: {payload['created_at']}",
        )

    def test_patch_me_rename_noop_conflict_and_validation(self):
        # Unauthenticated rejected with 401
        code, _, _ = run_request(
            main_module.app,
            "PATCH",
            "/api/auth/me",
            json_body={"username": "valid_name"},
        )
        self.assertEqual(code, 401)

        # Invalid usernames -> 422
        for bad_username in ("ab", "  ab  ", "a" * 51, "alice smith", "alice@home", "alice!"):
            code, _, _ = run_request(
                main_module.app,
                "PATCH",
                "/api/auth/me",
                headers=self._auth_headers(self.alice_token),
                json_body={"username": bad_username},
            )
            self.assertEqual(code, 422, f"Expected 422 for username: {bad_username!r}")

        # Identical own username -> 200 no-op
        code, _, body = run_request(
            main_module.app,
            "PATCH",
            "/api/auth/me",
            headers=self._auth_headers(self.alice_token),
            json_body={"username": "  alice  "},
        )
        self.assertEqual(code, 200)
        self.assertEqual(json.loads(body)["username"], "alice")

        # Duplicate username belonging to another user (exact and case-insensitive) -> 409
        for taken in ("bob", "BOB", "Bob"):
            code, _, body = run_request(
                main_module.app,
                "PATCH",
                "/api/auth/me",
                headers=self._auth_headers(self.alice_token),
                json_body={"username": taken},
            )
            self.assertEqual(code, 409, f"Expected 409 for taken username: {taken!r}")
            self.assertEqual(json.loads(body)["detail"], "Username is already taken.")

        # Valid rename with allowed symbols [A-Za-z0-9_.-] and whitespace trimming -> 200
        code, _, body = run_request(
            main_module.app,
            "PATCH",
            "/api/auth/me",
            headers=self._auth_headers(self.alice_token),
            json_body={"username": "  alice.writer_01-dev  "},
        )
        self.assertEqual(code, 200)
        updated = json.loads(body)
        self.assertEqual(updated["username"], "alice.writer_01-dev")
        self.assertTrue(
            updated["created_at"].endswith("Z") or updated["created_at"].endswith("+00:00")
        )

        # Own-username case change is allowed (same user)
        code, _, body = run_request(
            main_module.app,
            "PATCH",
            "/api/auth/me",
            headers=self._auth_headers(self.alice_token),
            json_body={"username": "Alice.Writer_01-Dev"},
        )
        self.assertEqual(code, 200)
        self.assertEqual(json.loads(body)["username"], "Alice.Writer_01-Dev")

        # Subsequent GET /api/auth/me reflects updated username
        code, _, body = run_request(
            main_module.app,
            "GET",
            "/api/auth/me",
            headers=self._auth_headers(self.alice_token),
        )
        self.assertEqual(code, 200)
        self.assertEqual(json.loads(body)["username"], "Alice.Writer_01-Dev")

    def test_change_password_validation_errors_and_success_flow(self):
        # Unauthenticated -> 401
        code, _, _ = run_request(
            main_module.app,
            "POST",
            "/api/auth/change-password",
            json_body={"current_password": "AlicePass123!", "new_password": "NewPassword456!"},
        )
        self.assertEqual(code, 401)

        # Short new_password (<6 chars) and over-long (>128 chars) -> 422
        for bad_new in ("12345", "a" * 129):
            code, _, _ = run_request(
                main_module.app,
                "POST",
                "/api/auth/change-password",
                headers=self._auth_headers(self.alice_token),
                json_body={"current_password": "AlicePass123!", "new_password": bad_new},
            )
            self.assertEqual(code, 422)

        # Identical password -> 400 Bad Request
        code, _, body = run_request(
            main_module.app,
            "POST",
            "/api/auth/change-password",
            headers=self._auth_headers(self.alice_token),
            json_body={"current_password": "AlicePass123!", "new_password": "AlicePass123!"},
        )
        self.assertEqual(code, 400)
        self.assertEqual(
            json.loads(body)["detail"],
            "New password must be different from your current password.",
        )

        # Wrong current password -> 400 Bad Request (intentionally NOT 401!)
        code, _, body = run_request(
            main_module.app,
            "POST",
            "/api/auth/change-password",
            headers=self._auth_headers(self.alice_token),
            json_body={"current_password": "WrongPassword!", "new_password": "BrandNewPass99!"},
        )
        self.assertEqual(code, 400)
        self.assertEqual(json.loads(body)["detail"], "Current password is incorrect.")

        # Successful change password -> 200 with fresh tokens
        code, _, body = run_request(
            main_module.app,
            "POST",
            "/api/auth/change-password",
            headers=self._auth_headers(self.alice_token),
            json_body={"current_password": "AlicePass123!", "new_password": "BrandNewPass99!"},
        )
        self.assertEqual(code, 200)
        change_payload = json.loads(body)
        self.assertEqual(change_payload["message"], "Password updated successfully.")
        self.assertTrue(change_payload["access_token"])
        self.assertTrue(change_payload["refresh_token"])
        self.assertEqual(change_payload["token_type"], "bearer")
        self.assertGreater(change_payload["expires_in"], 0)

        # Old password can no longer log in
        code, _, _ = run_request(
            main_module.app,
            "POST",
            "/api/auth/login",
            json_body={"email": "alice@example.com", "password": "AlicePass123!"},
        )
        self.assertEqual(code, 401)

        # New password logs in cleanly
        code, _, body = run_request(
            main_module.app,
            "POST",
            "/api/auth/login",
            json_body={"email": "alice@example.com", "password": "BrandNewPass99!"},
        )
        self.assertEqual(code, 200)
        self.assertTrue(json.loads(body)["access_token"])

        # Stored hash uses 10 rounds
        db = self.SessionLocal()
        try:
            alice = db.query(UserModel).filter(UserModel.email == "alice@example.com").first()
            self.assertTrue(alice.password_hash.startswith("$2b$10$"))
        finally:
            db.close()

    def test_change_password_releases_db_transaction_before_bcrypt(self):
        uid = uuid4()
        user_obj = SimpleNamespace(
            id=uid,
            username="spyuser",
            email="spy@example.com",
            password_hash=security.hash_password("OldSecret123!"),
            token_version=1,
            created_at=datetime(2026, 4, 1, 10, 0, 0),
        )
        spy_db = TrackingSession(user_obj)
        main_module.app.dependency_overrides[get_db] = lambda: spy_db

        token = security.create_access_token(subject=str(uid), token_version=1)
        real_verify = auth_module.verify_password
        real_hash = auth_module.get_password_hash

        def tracked_verify(plain: str, hashed: str) -> bool:
            spy_db.events.append("verify_password")
            return real_verify(plain, hashed)

        def tracked_hash(plain: str) -> str:
            spy_db.events.append("get_password_hash")
            return real_hash(plain)

        with (
            patch.object(auth_module, "verify_password", side_effect=tracked_verify),
            patch.object(auth_module, "get_password_hash", side_effect=tracked_hash),
        ):
            code, _, body = run_request(
                main_module.app,
                "POST",
                "/api/auth/change-password",
                headers=self._auth_headers(token),
                json_body={"current_password": "OldSecret123!", "new_password": "NewSecret456!"},
            )

        self.assertEqual(code, 200)
        payload = json.loads(body)
        self.assertEqual(payload["message"], "Password updated successfully.")
        self.assertTrue(payload["access_token"])
        self.assertTrue(payload["refresh_token"])

        rollback_idx = spy_db.events.index("rollback")
        verify_idx = spy_db.events.index("verify_password")
        hash_idx = spy_db.events.index("get_password_hash")
        update_idx = spy_db.events.index("update")
        self.assertLess(rollback_idx, verify_idx)
        self.assertLess(verify_idx, hash_idx)
        self.assertLess(hash_idx, update_idx)
        password_updates = [u for u in spy_db.updates if "password_hash" in u]
        self.assertEqual(len(password_updates), 1)
        self.assertTrue(password_updates[0]["password_hash"].startswith("$2b$10$"))

    def test_calendar_word_count_and_deterministic_mood_tie_breaking(self):
        # Day 1 (2026-05-03 in UTC+7): single entry -> 7 words, happy
        # Day 2 (2026-05-04 in UTC+7): two entries (happy 5 words at 09:00 local, sad 10 words at 20:00 local)
        #   -> total word_count = 15, tie (1 happy vs 1 sad) deterministically breaks to latest entry ("sad")
        #   -> plus cross-midnight entry at 2026-05-04 19:00 UTC == 2026-05-05 02:00 UTC+7 (4 words, neutral)
        entries_to_create = [
            ("One two three four five six seven", "happy", datetime(2026, 5, 3, 4, 0, 0)),
            ("Alpha beta gamma delta epsilon", "happy", datetime(2026, 5, 4, 2, 0, 0)),
            (
                "One two three four five six seven eight nine ten",
                "sad",
                datetime(2026, 5, 4, 13, 0, 0),
            ),
            ("Late night quiet words", "neutral", datetime(2026, 5, 4, 19, 0, 0)),
        ]
        for content, emoji, ts in entries_to_create:
            code, _, body = run_request(
                main_module.app,
                "POST",
                "/api/entries",
                headers=self._auth_headers(self.alice_token),
                json_body={"content": content, "emoji": emoji},
            )
            self.assertEqual(code, 201)
            self._set_entry_created_at(json.loads(body)["id"], ts)

        code, _, body = run_request(
            main_module.app,
            "GET",
            "/api/entries/calendar",
            params={"year": 2026, "month": 5, "tz_offset": 420},
            headers=self._auth_headers(self.alice_token),
        )
        self.assertEqual(code, 200)
        cal = json.loads(body)
        self.assertEqual(cal["year"], 2026)
        self.assertEqual(cal["month"], 5)
        self.assertEqual(
            cal["days"],
            {
                "2026-05-03": {
                    "count": 1,
                    "word_count": 7,
                    "dominant_emoji": "happy",
                    "emojis": {"happy": 1, "neutral": 0, "sad": 0},
                },
                "2026-05-04": {
                    "count": 2,
                    "word_count": 15,
                    "dominant_emoji": "sad",
                    "emojis": {"happy": 1, "neutral": 0, "sad": 1},
                },
                "2026-05-05": {
                    "count": 1,
                    "word_count": 4,
                    "dominant_emoji": "neutral",
                    "emojis": {"happy": 0, "neutral": 1, "sad": 0},
                },
            },
        )


if __name__ == "__main__":
    unittest.main()
