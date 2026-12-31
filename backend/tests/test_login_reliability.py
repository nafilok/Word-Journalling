import asyncio
import json
import os
import subprocess
import sys
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
from uuid import uuid4

from passlib.context import CryptContext
from sqlalchemy.exc import OperationalError

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.adapters.database import session as db_session
from app.core import security
from app.infrastructure import main as main_module
from app.infrastructure.api import auth as auth_module
from app.infrastructure.rate_limit import reset_rate_limiter

PROD_ORIGIN = "https://word-journalling.vercel.app"
PREVIEW_ORIGIN = "https://word-journalling-git-fix-login-123abc.vercel.app"
LOCALHOST_ORIGIN = "http://localhost:3000"
LOCAL_IP_ORIGIN = "http://127.0.0.1:3000"
DISALLOWED_ORIGIN = "https://evil-word-journalling.vercel.app"


async def asgi_request(
    app,
    method: str,
    path: str,
    *,
    query_string: str = "",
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


class FakeUserQuery:
    def __init__(self, user_obj, update_sink: list, raise_on_update: Exception | None = None):
        self._user_obj = user_obj
        self._update_sink = update_sink
        self._raise_on_update = raise_on_update

    def filter(self, *_args, **_kwargs):
        return self

    def first(self):
        return self._user_obj

    def update(self, values: dict):
        if self._raise_on_update is not None:
            raise self._raise_on_update
        self._update_sink.append(values)
        if self._user_obj is not None and "password_hash" in values:
            self._user_obj.password_hash = values["password_hash"]
        return 1


class FakeSession:
    def __init__(
        self,
        *,
        user_obj=None,
        raise_on_query: Exception | None = None,
        raise_on_update: Exception | None = None,
    ):
        self.user_obj = user_obj
        self.raise_on_query = raise_on_query
        self.raise_on_update = raise_on_update
        self.events: list[str] = []
        self.updates: list[dict] = []
        self.added: list = []

    def query(self, *_args, **_kwargs):
        self.events.append("query")
        if self.raise_on_query is not None:
            raise self.raise_on_query
        return FakeUserQuery(self.user_obj, self.updates, self.raise_on_update)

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


class TestDatabaseSessionConfig(unittest.TestCase):
    def test_normalize_database_url_converts_postgres_scheme(self):
        self.assertEqual(
            db_session.normalize_database_url("postgres://u:p@host:5432/db"),
            "postgresql+psycopg2://u:p@host:5432/db",
        )
        self.assertEqual(
            db_session.normalize_database_url("  postgresql://u:p@host:5432/db  "),
            "postgresql+psycopg2://u:p@host:5432/db",
        )
        self.assertEqual(
            db_session.normalize_database_url("postgresql+psycopg2://u:p@host:5432/db"),
            "postgresql+psycopg2://u:p@host:5432/db",
        )
        self.assertEqual(
            db_session.normalize_database_url("postgresql+psycopg://u:p@host:5432/db"),
            "postgresql+psycopg://u:p@host:5432/db",
        )
        self.assertEqual(
            db_session.normalize_database_url("sqlite:///./test.db"),
            "sqlite:///./test.db",
        )

    def test_default_database_url_fixes_typo(self):
        self.assertTrue(db_session.DEFAULT_DATABASE_URL.endswith("/journal_db"))

    def test_build_engine_postgres_pool_and_connect_args(self):
        captured: dict = {}

        def fake_create_engine(url, **kwargs):
            captured["url"] = url
            captured["kwargs"] = kwargs
            return MagicMock()

        with (
            patch.dict(os.environ, {}, clear=False),
            patch.object(db_session, "create_engine", side_effect=fake_create_engine),
        ):
            os.environ.pop("DB_STATEMENT_TIMEOUT_MS", None)
            db_session.build_engine("postgres://user:pass@localhost:5432/journal_db")

        self.assertEqual(captured["url"], "postgresql+psycopg2://user:pass@localhost:5432/journal_db")
        kwargs = captured["kwargs"]
        self.assertEqual(kwargs["pool_size"], 5)
        self.assertEqual(kwargs["max_overflow"], 5)
        self.assertEqual(kwargs["pool_timeout"], 15)
        self.assertEqual(kwargs["pool_recycle"], 300)
        self.assertTrue(kwargs["pool_pre_ping"])
        self.assertEqual(
            kwargs["connect_args"],
            {
                "connect_timeout": 10,
                "keepalives": 1,
                "keepalives_idle": 30,
                "keepalives_interval": 10,
                "keepalives_count": 5,
                "options": "-c statement_timeout=15000",
            },
        )

    def test_build_engine_pooler_urls_omit_startup_options(self):
        pooler_urls = [
            "postgresql://u:p@ep-cool-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require",
            "postgresql://u:p@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres",
            "postgresql://u:p@db.example.com:6543/postgres",
            "postgresql://u:p@pgbouncer.internal:6432/journal_db",
            "postgresql://u:p@db.example.com:5432/journal_db?pgbouncer=true",
        ]
        for url in pooler_urls:
            captured: dict = {}

            def fake_create_engine(u, **kwargs):
                captured["kwargs"] = kwargs
                return MagicMock()

            with patch.object(db_session, "create_engine", side_effect=fake_create_engine):
                db_session.build_engine(url)

            self.assertNotIn(
                "options",
                captured["kwargs"].get("connect_args", {}),
                f"Pooler URL must not set startup options: {url}",
            )
            self.assertEqual(captured["kwargs"]["connect_args"]["connect_timeout"], 10)

    def test_build_engine_preserves_existing_url_query_params_without_clobbering(self):
        neon_url = (
            "postgresql://u:p@ep-cool-pooler.us-east-2.aws.neon.tech/neondb"
            "?sslmode=require&options=endpoint%3Dep-cool&connect_timeout=4&keepalives=0"
        )
        direct_url = (
            "postgresql://u:p@direct.db.internal:5432/journal_db"
            "?options=-c%20search_path%3Dpublic&connect_timeout=3"
        )

        # Verify connect_args excludes keys already specified in URL query
        for url in (neon_url, direct_url):
            captured: dict = {}

            def fake_create_engine(u, **kwargs):
                captured["kwargs"] = kwargs
                return MagicMock()

            with patch.object(db_session, "create_engine", side_effect=fake_create_engine):
                db_session.build_engine(url)

            cargs = captured["kwargs"]["connect_args"]
            self.assertNotIn("options", cargs)
            self.assertNotIn("connect_timeout", cargs)
            self.assertEqual(cargs["keepalives_idle"], 30)

        # Verify end-to-end with real SQLAlchemy engine -> psycopg2.connect merge (no network)
        import psycopg2

        received_psycopg2_kwargs: dict = {}

        def fake_psycopg2_connect(*_args, **kwargs):
            received_psycopg2_kwargs.update(kwargs)
            raise RuntimeError("stop before network")

        real_engine = db_session.build_engine(neon_url)
        try:
            with patch.object(psycopg2, "connect", side_effect=fake_psycopg2_connect):
                with self.assertRaises(RuntimeError):
                    real_engine.connect()

            self.assertEqual(received_psycopg2_kwargs.get("options"), "endpoint=ep-cool")
            self.assertEqual(received_psycopg2_kwargs.get("connect_timeout"), "4")
            self.assertEqual(received_psycopg2_kwargs.get("keepalives"), "0")
            self.assertEqual(received_psycopg2_kwargs.get("keepalives_idle"), 30)
            self.assertEqual(received_psycopg2_kwargs.get("keepalives_interval"), 10)
            self.assertEqual(received_psycopg2_kwargs.get("keepalives_count"), 5)
            self.assertEqual(received_psycopg2_kwargs.get("sslmode"), "require")
        finally:
            real_engine.dispose()

    def test_build_engine_respects_statement_timeout_env_override(self):
        captured: dict = {}

        def fake_create_engine(u, **kwargs):
            captured["kwargs"] = kwargs
            return MagicMock()

        with (
            patch.dict(os.environ, {"DB_STATEMENT_TIMEOUT_MS": "0"}),
            patch.object(db_session, "create_engine", side_effect=fake_create_engine),
        ):
            db_session.build_engine("postgresql://u:p@localhost:5432/journal_db")
        self.assertNotIn("options", captured["kwargs"]["connect_args"])

        with (
            patch.dict(os.environ, {"DB_STATEMENT_TIMEOUT_MS": "8000"}),
            patch.object(db_session, "create_engine", side_effect=fake_create_engine),
        ):
            db_session.build_engine("postgresql://u:p@localhost:5432/journal_db")
        self.assertEqual(
            captured["kwargs"]["connect_args"]["options"],
            "-c statement_timeout=8000",
        )

    def test_build_engine_sqlite_works_without_postgres_args(self):
        sqlite_engine = db_session.build_engine("sqlite:///:memory:")
        try:
            with sqlite_engine.connect() as conn:
                result = conn.execute(main_module.text("SELECT 1")).scalar()
            self.assertEqual(result, 1)
        finally:
            sqlite_engine.dispose()


class TestSecurityHashing(unittest.TestCase):
    def test_default_hash_uses_10_rounds_and_verifies_legacy_12_rounds(self):
        legacy_ctx = CryptContext(schemes=["bcrypt"], bcrypt__rounds=12, deprecated="auto")
        legacy_hash = legacy_ctx.hash("CorrectHorseBatteryStaple!")
        new_hash = security.hash_password("CorrectHorseBatteryStaple!")

        self.assertTrue(legacy_hash.startswith("$2b$12$"))
        self.assertTrue(new_hash.startswith("$2b$10$"))

        self.assertTrue(security.verify_password("CorrectHorseBatteryStaple!", legacy_hash))
        self.assertTrue(security.verify_password("CorrectHorseBatteryStaple!", new_hash))
        self.assertFalse(security.verify_password("wrong-password", legacy_hash))

        self.assertTrue(security.needs_password_rehash(legacy_hash))
        self.assertFalse(security.needs_password_rehash(new_hash))

    def test_malformed_or_empty_hashes_return_false_without_raising(self):
        self.assertFalse(security.verify_password("password123", "not-a-valid-bcrypt-hash"))
        self.assertFalse(security.verify_password("password123", ""))
        self.assertFalse(security.verify_password("", security.hash_password("password123")))
        self.assertFalse(security.needs_password_rehash("not-a-valid-bcrypt-hash"))
        self.assertFalse(security.needs_password_rehash(""))


class TestHealthAndCors(unittest.TestCase):
    def setUp(self):
        reset_rate_limiter()

    def tearDown(self):
        main_module.app.dependency_overrides.clear()

    def test_health_liveness_is_fast_cors_simple_and_does_not_touch_db(self):
        with patch.object(main_module, "_check_db_ready") as mock_probe:
            status_code, headers, body = run_request(
                main_module.app,
                "GET",
                "/health",
                headers={"Origin": PROD_ORIGIN},
            )

        mock_probe.assert_not_called()
        self.assertEqual(status_code, 200)
        self.assertEqual(json.loads(body), {"status": "ok"})
        self.assertEqual(headers.get("access-control-allow-origin"), PROD_ORIGIN)
        self.assertEqual(headers.get("access-control-allow-credentials"), "true")

    def test_health_warmup_ready_and_db_down_and_timeout(self):
        with patch.object(main_module, "_check_db_ready", return_value=True):
            code, headers, body = run_request(
                main_module.app,
                "GET",
                "/health",
                query_string="warmup=1",
                headers={"Origin": PREVIEW_ORIGIN},
            )
        self.assertEqual(code, 200)
        self.assertEqual(json.loads(body), {"status": "ok", "db": "ready"})
        self.assertEqual(headers.get("access-control-allow-origin"), PREVIEW_ORIGIN)

        with (
            patch.object(
                main_module.engine,
                "connect",
                side_effect=OperationalError("SELECT 1", {}, Exception("connection refused")),
            ),
            self.assertLogs("app.infrastructure.main", level="WARNING"),
        ):
            code, headers, body = run_request(
                main_module.app,
                "GET",
                "/health",
                query_string="warmup=1",
                headers={"Origin": PROD_ORIGIN},
            )
        self.assertEqual(code, 200)
        self.assertEqual(json.loads(body), {"status": "ok", "db": "warming"})
        self.assertEqual(headers.get("access-control-allow-origin"), PROD_ORIGIN)

        def slow_probe():
            time.sleep(0.25)
            return True

        with (
            patch.object(main_module, "_check_db_ready", side_effect=slow_probe),
            patch.object(main_module, "HEALTH_WARMUP_TIMEOUT_SECONDS", 0.05),
            self.assertLogs("app.infrastructure.main", level="WARNING"),
        ):
            code, headers, body = run_request(
                main_module.app,
                "GET",
                "/health",
                query_string="warmup=1",
                headers={"Origin": PROD_ORIGIN},
            )
        self.assertEqual(code, 200)
        self.assertEqual(json.loads(body), {"status": "ok", "db": "warming"})
        self.assertEqual(headers.get("access-control-allow-origin"), PROD_ORIGIN)

    def test_root_endpoint_returns_ok_with_cors_headers(self):
        code, headers, body = run_request(
            main_module.app,
            "GET",
            "/",
            headers={"Origin": PROD_ORIGIN},
        )
        self.assertEqual(code, 200)
        self.assertEqual(json.loads(body)["status"], "ok")
        self.assertEqual(headers.get("access-control-allow-origin"), PROD_ORIGIN)

    def test_cors_allows_expected_origins_preview_regex_and_blocks_unknown(self):
        for origin in (PROD_ORIGIN, PREVIEW_ORIGIN, LOCALHOST_ORIGIN, LOCAL_IP_ORIGIN):
            code, headers, _ = run_request(
                main_module.app,
                "OPTIONS",
                "/api/auth/login",
                headers={
                    "Origin": origin,
                    "Access-Control-Request-Method": "POST",
                    "Access-Control-Request-Headers": "content-type",
                },
            )
            self.assertEqual(code, 200, f"Origin should be allowed: {origin}")
            self.assertEqual(headers.get("access-control-allow-origin"), origin)
            self.assertEqual(headers.get("access-control-max-age"), "3600")

        code, headers, _ = run_request(
            main_module.app,
            "OPTIONS",
            "/api/auth/login",
            headers={
                "Origin": DISALLOWED_ORIGIN,
                "Access-Control-Request-Method": "POST",
            },
        )
        self.assertEqual(code, 400)
        self.assertNotIn("access-control-allow-origin", headers)

    def test_cors_headers_present_on_401_503_and_500_responses(self):
        # 401: invalid credentials
        fake_db_401 = FakeSession(user_obj=None)
        main_module.app.dependency_overrides[auth_module.get_db] = lambda: fake_db_401
        code, headers, body = run_request(
            main_module.app,
            "POST",
            "/api/auth/login",
            headers={"Origin": PROD_ORIGIN},
            json_body={"email": "nobody@example.com", "password": "wrong"},
        )
        self.assertEqual(code, 401)
        self.assertEqual(headers.get("access-control-allow-origin"), PROD_ORIGIN)
        self.assertIn("detail", json.loads(body))

        # 503: transient SQLAlchemy OperationalError (with logged traceback)
        fake_db_503 = FakeSession(
            raise_on_query=OperationalError("SELECT", {}, Exception("db sleeping"))
        )
        main_module.app.dependency_overrides[auth_module.get_db] = lambda: fake_db_503
        with self.assertLogs("app.infrastructure.main", level="ERROR") as logs_503:
            code, headers, body = run_request(
                main_module.app,
                "POST",
                "/api/auth/login",
                headers={"Origin": PREVIEW_ORIGIN},
                json_body={"email": "user@example.com", "password": "password123"},
            )
        self.assertEqual(code, 503)
        self.assertEqual(headers.get("access-control-allow-origin"), PREVIEW_ORIGIN)
        self.assertIn("detail", json.loads(body))
        self.assertTrue(any("db sleeping" in msg for msg in logs_503.output))

        # 500: unexpected non-SQLAlchemy RuntimeError (must still have CORS headers + logged traceback!)
        fake_db_500 = FakeSession(raise_on_query=RuntimeError("unexpected crash"))
        main_module.app.dependency_overrides[auth_module.get_db] = lambda: fake_db_500
        with self.assertLogs("app.infrastructure.main", level="ERROR") as logs_500:
            code, headers, body = run_request(
                main_module.app,
                "POST",
                "/api/auth/login",
                headers={"Origin": PROD_ORIGIN},
                json_body={"email": "user@example.com", "password": "password123"},
            )
        self.assertEqual(code, 500)
        self.assertEqual(headers.get("access-control-allow-origin"), PROD_ORIGIN)
        self.assertIn("detail", json.loads(body))
        self.assertTrue(any("unexpected crash" in msg for msg in logs_500.output))


class TestLoginAndAuthFlows(unittest.TestCase):
    def setUp(self):
        reset_rate_limiter()

    def tearDown(self):
        main_module.app.dependency_overrides.clear()

    def test_login_releases_db_before_bcrypt_and_rehashes_legacy_12_round_hash(self):
        legacy_ctx = CryptContext(schemes=["bcrypt"], bcrypt__rounds=12, deprecated="auto")
        legacy_hash = legacy_ctx.hash("MySecretPass123!")
        user_obj = SimpleNamespace(
            id=uuid4(),
            username="tester",
            email="tester@example.com",
            password_hash=legacy_hash,
        )
        fake_db = FakeSession(user_obj=user_obj)
        main_module.app.dependency_overrides[auth_module.get_db] = lambda: fake_db

        real_verify = auth_module.verify_password

        def tracked_verify(plain: str, hashed: str) -> bool:
            fake_db.events.append("verify_password")
            return real_verify(plain, hashed)

        with patch.object(auth_module, "verify_password", side_effect=tracked_verify):
            code, headers, body = run_request(
                main_module.app,
                "POST",
                "/api/auth/login",
                headers={"Origin": PROD_ORIGIN},
                json_body={"email": "TESTER@example.com", "password": "MySecretPass123!"},
            )

        self.assertEqual(code, 200)
        self.assertEqual(headers.get("access-control-allow-origin"), PROD_ORIGIN)
        payload = json.loads(body)
        self.assertEqual(payload["token_type"], "bearer")
        self.assertTrue(payload["access_token"])

        # Ensure DB transaction was rolled back BEFORE bcrypt ran
        rollback_idx = fake_db.events.index("rollback")
        verify_idx = fake_db.events.index("verify_password")
        self.assertLess(rollback_idx, verify_idx)

        # Ensure progressive rehash upgraded the stored hash to 10 rounds
        self.assertEqual(len(fake_db.updates), 1)
        new_hash = fake_db.updates[0]["password_hash"]
        self.assertTrue(new_hash.startswith("$2b$10$"))
        self.assertTrue(security.verify_password("MySecretPass123!", new_hash))

    def test_login_succeeds_even_if_progressive_rehash_db_update_fails(self):
        legacy_ctx = CryptContext(schemes=["bcrypt"], bcrypt__rounds=12, deprecated="auto")
        user_obj = SimpleNamespace(
            id=uuid4(),
            username="tester",
            email="tester@example.com",
            password_hash=legacy_ctx.hash("MySecretPass123!"),
        )
        fake_db = FakeSession(
            user_obj=user_obj,
            raise_on_update=OperationalError("UPDATE", {}, Exception("read-only replica")),
        )
        main_module.app.dependency_overrides[auth_module.get_db] = lambda: fake_db

        with self.assertLogs("app.infrastructure.api.auth", level="WARNING"):
            code, headers, body = run_request(
                main_module.app,
                "POST",
                "/api/auth/login",
                headers={"Origin": PROD_ORIGIN},
                json_body={"email": "tester@example.com", "password": "MySecretPass123!"},
            )
        self.assertEqual(code, 200)
        self.assertEqual(headers.get("access-control-allow-origin"), PROD_ORIGIN)
        self.assertIn("access_token", json.loads(body))

    def test_login_with_malformed_stored_hash_returns_401_not_500(self):
        user_obj = SimpleNamespace(
            id=uuid4(),
            username="corrupt",
            email="corrupt@example.com",
            password_hash="corrupted-non-bcrypt-hash",
        )
        fake_db = FakeSession(user_obj=user_obj)
        main_module.app.dependency_overrides[auth_module.get_db] = lambda: fake_db

        code, headers, _ = run_request(
            main_module.app,
            "POST",
            "/api/auth/login",
            headers={"Origin": PROD_ORIGIN},
            json_body={"email": "corrupt@example.com", "password": "any-password"},
        )
        self.assertEqual(code, 401)
        self.assertEqual(headers.get("access-control-allow-origin"), PROD_ORIGIN)

    def test_protected_endpoint_returns_401_for_invalid_uuid_and_missing_user(self):
        # 1. Invalid UUID in JWT sub -> 401 without querying DB
        bad_uuid_token = security.create_access_token(subject="not-a-valid-uuid")
        fake_db_unused = FakeSession(user_obj=None)
        main_module.app.dependency_overrides[auth_module.get_db] = lambda: fake_db_unused

        code, headers, _ = run_request(
            main_module.app,
            "GET",
            "/api/auth/me",
            headers={"Origin": PROD_ORIGIN, "Authorization": f"Bearer {bad_uuid_token}"},
        )
        self.assertEqual(code, 401)
        self.assertEqual(headers.get("www-authenticate"), "Bearer")
        self.assertEqual(headers.get("access-control-allow-origin"), PROD_ORIGIN)
        self.assertEqual(fake_db_unused.events, [])

        # 2. Valid UUID in JWT sub, but user no longer exists -> 401 (not 404)
        missing_user_token = security.create_access_token(subject=str(uuid4()))
        fake_db_missing = FakeSession(user_obj=None)
        main_module.app.dependency_overrides[auth_module.get_db] = lambda: fake_db_missing

        code, headers, _ = run_request(
            main_module.app,
            "GET",
            "/api/auth/me",
            headers={"Origin": PROD_ORIGIN, "Authorization": f"Bearer {missing_user_token}"},
        )
        self.assertEqual(code, 401)
        self.assertEqual(headers.get("www-authenticate"), "Bearer")
        self.assertEqual(headers.get("access-control-allow-origin"), PROD_ORIGIN)

        # 3. Valid JWT + existing user -> 200
        uid = uuid4()
        existing_user = SimpleNamespace(id=uid, username="alice", email="alice@example.com")
        valid_token = security.create_access_token(subject=str(uid))
        fake_db_ok = FakeSession(user_obj=existing_user)
        main_module.app.dependency_overrides[auth_module.get_db] = lambda: fake_db_ok

        code, headers, body = run_request(
            main_module.app,
            "GET",
            "/api/auth/me",
            headers={"Origin": PROD_ORIGIN, "Authorization": f"Bearer {valid_token}"},
        )
        self.assertEqual(code, 200)
        self.assertEqual(headers.get("access-control-allow-origin"), PROD_ORIGIN)
        self.assertEqual(json.loads(body)["email"], "alice@example.com")


class TestImportAndStartupResilience(unittest.TestCase):
    def test_import_main_succeeds_when_database_is_unreachable(self):
        env = os.environ.copy()
        env["DATABASE_URL"] = "postgresql://invalid:invalid@127.0.0.1:1/unreachable_db"
        env["PYTHONPATH"] = str(BACKEND_DIR)

        t0 = time.perf_counter()
        result = subprocess.run(
            [sys.executable, "-c", "import app.infrastructure.main as m; print(m.app.title)"],
            cwd=str(BACKEND_DIR),
            env=env,
            capture_output=True,
            text=True,
            timeout=15,
        )
        elapsed = time.perf_counter() - t0

        self.assertEqual(result.returncode, 0, f"stderr: {result.stderr}")
        self.assertIn("AI Journaling API", result.stdout)
        self.assertLess(elapsed, 10.0)

    def test_initialize_database_handles_unreachable_db_gracefully(self):
        with (
            patch.object(
                main_module.Base.metadata,
                "create_all",
                side_effect=OperationalError("DDL", {}, Exception("db unreachable")),
            ),
            self.assertLogs("app.infrastructure.main", level="ERROR"),
        ):
            ok = main_module.initialize_database(max_attempts=2, retry_delay_seconds=0.01)
        self.assertFalse(ok)

    def test_lifespan_starts_cleanly_when_database_is_unreachable(self):
        async def run_lifespan():
            async with main_module.lifespan(main_module.app):
                return True

        with (
            patch.object(
                main_module.Base.metadata,
                "create_all",
                side_effect=OperationalError("DDL", {}, Exception("db sleeping")),
            ),
            patch.object(main_module, "DB_INIT_MAX_ATTEMPTS", 2),
            patch.object(main_module, "DB_INIT_RETRY_DELAY_SECONDS", 0.01),
            patch.object(main_module.engine, "dispose") as mock_dispose,
            self.assertLogs("app.infrastructure.main", level="ERROR"),
        ):
            started = asyncio.run(run_lifespan())

        self.assertTrue(started)
        mock_dispose.assert_called_once()

    def test_initialize_database_skips_alter_table_when_emoji_column_exists(self):
        fake_inspector = MagicMock()
        fake_inspector.has_table.return_value = True
        fake_inspector.get_columns.return_value = [
            {"name": "id"},
            {"name": "token_version"},
            {"name": "emoji"},
            {"name": "title"},
            {"name": "tags"},
            {"name": "sentiment_score"},
            {"name": "sentiment_label"},
            {"name": "weather_condition"},
            {"name": "weather_temp_c"},
        ]
        fake_inspector.get_indexes.return_value = [
            {"name": "ix_entries_user_id_created_at"}
        ]

        with (
            patch.object(main_module.Base.metadata, "create_all") as mock_create_all,
            patch.object(main_module, "inspect", return_value=fake_inspector),
            patch.object(main_module.engine, "begin") as mock_begin,
        ):
            ok = main_module.initialize_database(max_attempts=1, retry_delay_seconds=0.01)

        self.assertTrue(ok)
        mock_create_all.assert_called_once()
        mock_begin.assert_not_called()


if __name__ == "__main__":
    unittest.main()
