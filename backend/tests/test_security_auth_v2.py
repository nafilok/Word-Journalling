import asyncio
import json
import os
import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from urllib.parse import urlencode

from jose import jwt
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.adapters.database.migrations import run_migrations
from app.adapters.database.models import PasswordResetTokenModel, RefreshTokenModel
from app.adapters.database.session import Base, get_db
from app.core import security
from app.core.nlp import build_wellbeing_analytics
from app.core.timezones import utc_now_naive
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
) -> tuple[int, dict[str, str], list[str], bytes]:
    """Minimal stdlib ASGI request helper returning single headers + all Set-Cookie values."""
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
    set_cookies: list[str] = []
    chunks: list[bytes] = []

    async def send(message):
        nonlocal status_code
        if message["type"] == "http.response.start":
            status_code = message["status"]
            for k, v in message["headers"]:
                name = k.decode("latin-1").lower()
                val = v.decode("latin-1")
                if name == "set-cookie":
                    set_cookies.append(val)
                response_headers[name] = val
        elif message["type"] == "http.response.body":
            chunks.append(message.get("body", b""))

    await app(scope, receive, send)
    return status_code, response_headers, set_cookies, b"".join(chunks)


def run_request(*args, **kwargs):
    return asyncio.run(asgi_request(*args, **kwargs))


class TestSecurityAndAuthV2(unittest.TestCase):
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

    def tearDown(self):
        main_module.app.dependency_overrides.clear()
        reset_rate_limiter()
        Base.metadata.drop_all(bind=self.engine)
        self.engine.dispose()

    def _register_and_login(
        self,
        username: str = "alice",
        email: str = "alice@example.com",
        password: str = "AlicePass123!",
        extra_headers: dict[str, str] | None = None,
    ) -> tuple[dict, list[str]]:
        reg_headers = {"Origin": PROD_ORIGIN, **(extra_headers or {})}
        code, _, _, _ = run_request(
            main_module.app,
            "POST",
            "/api/auth/register",
            headers=reg_headers,
            json_body={"username": username, "email": email, "password": password},
        )
        self.assertEqual(code, 201)

        code, _, cookies, body = run_request(
            main_module.app,
            "POST",
            "/api/auth/login",
            headers=reg_headers,
            json_body={"email": email, "password": password},
        )
        self.assertEqual(code, 200)
        return json.loads(body), cookies

    def test_refresh_rotation_cookie_support_and_replay_detection(self):
        # 1. Login over HTTPS proxy sets Secure + SameSite=none HttpOnly cookie
        tokens_1, cookies_1 = self._register_and_login(
            extra_headers={"X-Forwarded-Proto": "https"}
        )
        self.assertTrue(tokens_1["access_token"])
        self.assertTrue(tokens_1["refresh_token"])
        self.assertEqual(tokens_1["token_type"], "bearer")
        self.assertEqual(tokens_1["expires_in"], security.ACCESS_TOKEN_EXPIRE_MINUTES * 60)

        cookie_header = " ".join(cookies_1).lower()
        self.assertIn("wj_refresh_token=", cookie_header)
        self.assertIn("httponly", cookie_header)
        self.assertIn("path=/api/auth", cookie_header)
        self.assertIn("secure", cookie_header)
        self.assertIn("samesite=none", cookie_header)

        # 2. Refresh via HttpOnly cookie alone (empty body) rotates token cleanly
        code, headers, cookies_2, body = run_request(
            main_module.app,
            "POST",
            "/api/auth/refresh",
            headers={
                "Origin": PROD_ORIGIN,
                "Cookie": f"wj_refresh_token={tokens_1['refresh_token']}",
            },
        )
        self.assertEqual(code, 200)
        self.assertEqual(headers.get("access-control-allow-origin"), PROD_ORIGIN)
        tokens_2 = json.loads(body)
        self.assertNotEqual(tokens_2["refresh_token"], tokens_1["refresh_token"])
        self.assertTrue(any("wj_refresh_token=" in c for c in cookies_2))

        # Verify rotated access token works on /api/auth/me
        code, _, _, body = run_request(
            main_module.app,
            "GET",
            "/api/auth/me",
            headers={"Authorization": f"Bearer {tokens_2['access_token']}"},
        )
        self.assertEqual(code, 200)
        self.assertEqual(json.loads(body)["email"], "alice@example.com")

        # 3. Replay detection: reusing consumed refresh token revokes ALL active user sessions!
        code, _, _, _ = run_request(
            main_module.app,
            "POST",
            "/api/auth/refresh",
            headers={"Origin": PROD_ORIGIN},
            json_body={"refresh_token": tokens_1["refresh_token"]},
        )
        self.assertEqual(code, 401)

        # Even the legitimate rotated token_2 MUST now be revoked!
        code, _, _, _ = run_request(
            main_module.app,
            "POST",
            "/api/auth/refresh",
            headers={"Origin": PROD_ORIGIN},
            json_body={"refresh_token": tokens_2["refresh_token"]},
        )
        self.assertEqual(code, 401)

        # 4. Non-access JWT type claim is rejected by get_current_user
        non_access_jwt = jwt.encode(
            {
                "sub": json.loads(
                    run_request(
                        main_module.app,
                        "GET",
                        "/api/auth/me",
                        headers={"Authorization": f"Bearer {tokens_2['access_token']}"},
                    )[3]
                )["id"],
                "type": "refresh",
                "exp": datetime.now(timezone.utc) + timedelta(minutes=10),
            },
            security.SECRET_KEY,
            algorithm=security.ALGORITHM,
        )
        code, _, _, _ = run_request(
            main_module.app,
            "GET",
            "/api/auth/me",
            headers={"Authorization": f"Bearer {non_access_jwt}"},
        )
        self.assertEqual(code, 401)

    def test_expired_refresh_token_and_idempotent_logout(self):
        tokens, _ = self._register_and_login()

        # Logout revokes refresh token & clears cookie
        code, _, cookies, body = run_request(
            main_module.app,
            "POST",
            "/api/auth/logout",
            headers={"Origin": PROD_ORIGIN},
            json_body={"refresh_token": tokens["refresh_token"]},
        )
        self.assertEqual(code, 200)
        self.assertEqual(json.loads(body), {"message": "Signed out successfully."})
        self.assertTrue(any("wj_refresh_token=" in c and "max-age=0" in c.lower() for c in cookies))

        # Revoked refresh token cannot refresh
        code, _, _, _ = run_request(
            main_module.app,
            "POST",
            "/api/auth/refresh",
            json_body={"refresh_token": tokens["refresh_token"]},
        )
        self.assertEqual(code, 401)

        # Idempotent logout without token still returns 200
        code, _, _, body = run_request(main_module.app, "POST", "/api/auth/logout")
        self.assertEqual(code, 200)
        self.assertEqual(json.loads(body), {"message": "Signed out successfully."})

        # Expired refresh token returns 401
        code, _, _, body = run_request(
            main_module.app,
            "POST",
            "/api/auth/login",
            json_body={"email": "alice@example.com", "password": "AlicePass123!"},
        )
        self.assertEqual(code, 200)
        fresh = json.loads(body)

        db = self.SessionLocal()
        try:
            rec = (
                db.query(RefreshTokenModel)
                .filter(
                    RefreshTokenModel.token_hash
                    == security.hash_opaque_token(fresh["refresh_token"])
                )
                .first()
            )
            rec.expires_at = utc_now_naive() - timedelta(seconds=5)
            db.commit()
        finally:
            db.close()

        code, _, _, _ = run_request(
            main_module.app,
            "POST",
            "/api/auth/refresh",
            json_body={"refresh_token": fresh["refresh_token"]},
        )
        self.assertEqual(code, 401)

    def test_change_password_bumps_token_version_and_invalidates_prior_sessions(self):
        tokens_old, _ = self._register_and_login()

        code, _, cookies, body = run_request(
            main_module.app,
            "POST",
            "/api/auth/change-password",
            headers={
                "Origin": PROD_ORIGIN,
                "Authorization": f"Bearer {tokens_old['access_token']}",
            },
            json_body={
                "current_password": "AlicePass123!",
                "new_password": "SuperNewPass456!",
            },
        )
        self.assertEqual(code, 200)
        payload = json.loads(body)
        self.assertEqual(payload["message"], "Password updated successfully.")
        self.assertTrue(payload["access_token"])
        self.assertTrue(payload["refresh_token"])
        self.assertTrue(any("wj_refresh_token=" in c for c in cookies))

        # Old access token (tv=1) is immediately rejected with 401
        code, _, _, _ = run_request(
            main_module.app,
            "GET",
            "/api/auth/me",
            headers={"Authorization": f"Bearer {tokens_old['access_token']}"},
        )
        self.assertEqual(code, 401)

        # New access token (tv=2) works immediately and new refresh token rotates cleanly
        code, _, _, body = run_request(
            main_module.app,
            "GET",
            "/api/auth/me",
            headers={"Authorization": f"Bearer {payload['access_token']}"},
        )
        self.assertEqual(code, 200)
        self.assertEqual(json.loads(body)["email"], "alice@example.com")

        code, _, _, body_rot = run_request(
            main_module.app,
            "POST",
            "/api/auth/refresh",
            json_body={"refresh_token": payload["refresh_token"]},
        )
        self.assertEqual(code, 200)
        self.assertNotEqual(json.loads(body_rot)["refresh_token"], payload["refresh_token"])

        # Old refresh token (revoked during change-password) is rejected with 401
        code, _, _, _ = run_request(
            main_module.app,
            "POST",
            "/api/auth/refresh",
            json_body={"refresh_token": tokens_old["refresh_token"]},
        )
        self.assertEqual(code, 401)

    def test_forgot_and_reset_password_security_and_single_use(self):
        tokens_before, _ = self._register_and_login()

        # 1. Default (ENABLE_DEV_RESET_TOKEN unset / false): NEVER leak dev_reset_token; non-enumerating
        with patch.dict(os.environ, {"ENABLE_DEV_RESET_TOKEN": "false"}, clear=False):
            code1, _, _, body1 = run_request(
                main_module.app,
                "POST",
                "/api/auth/forgot-password",
                json_body={"email": "alice@example.com"},
            )
            code2, _, _, body2 = run_request(
                main_module.app,
                "POST",
                "/api/auth/forgot-password",
                json_body={"email": "nonexistent@example.com"},
            )
        self.assertEqual(code1, 200)
        self.assertEqual(code2, 200)
        d1 = json.loads(body1)
        d2 = json.loads(body2)
        self.assertEqual(d1, d2)
        self.assertNotIn("dev_reset_token", d1)

        # 2. Dev mode enabled returns dev_reset_token ONLY for existing account
        with patch.dict(os.environ, {"ENABLE_DEV_RESET_TOKEN": "true"}, clear=False):
            code_ok, _, _, body_ok = run_request(
                main_module.app,
                "POST",
                "/api/auth/forgot-password",
                json_body={"email": "alice@example.com"},
            )
            code_missing, _, _, body_missing = run_request(
                main_module.app,
                "POST",
                "/api/auth/forgot-password",
                json_body={"email": "nobody@example.com"},
            )
        self.assertEqual(code_ok, 200)
        self.assertEqual(code_missing, 200)
        dev_token = json.loads(body_ok).get("dev_reset_token")
        self.assertTrue(dev_token)
        self.assertNotIn("dev_reset_token", json.loads(body_missing))

        # 3. Invalid reset token -> 400
        code, _, _, _ = run_request(
            main_module.app,
            "POST",
            "/api/auth/reset-password",
            json_body={"token": "not-a-real-token", "new_password": "ResetPassword789!"},
        )
        self.assertEqual(code, 400)

        # 4. Valid reset token succeeds, invalidates prior sessions, and is single-use
        code, _, _, body = run_request(
            main_module.app,
            "POST",
            "/api/auth/reset-password",
            json_body={"token": dev_token, "new_password": "ResetPassword789!"},
        )
        self.assertEqual(code, 200)
        self.assertEqual(
            json.loads(body)["message"],
            "Password has been reset successfully. You can now sign in.",
        )

        # Reusing same reset token -> 400
        code, _, _, _ = run_request(
            main_module.app,
            "POST",
            "/api/auth/reset-password",
            json_body={"token": dev_token, "new_password": "AnotherPass999!"},
        )
        self.assertEqual(code, 400)

        # Prior access & refresh tokens are now invalid
        code, _, _, _ = run_request(
            main_module.app,
            "GET",
            "/api/auth/me",
            headers={"Authorization": f"Bearer {tokens_before['access_token']}"},
        )
        self.assertEqual(code, 401)
        code, _, _, _ = run_request(
            main_module.app,
            "POST",
            "/api/auth/refresh",
            json_body={"refresh_token": tokens_before["refresh_token"]},
        )
        self.assertEqual(code, 401)

        # New password works for login
        code, _, _, body = run_request(
            main_module.app,
            "POST",
            "/api/auth/login",
            json_body={"email": "alice@example.com", "password": "ResetPassword789!"},
        )
        self.assertEqual(code, 200)
        self.assertTrue(json.loads(body)["access_token"])

        # 5. Expired reset token -> 400
        reset_rate_limiter()
        with patch.dict(os.environ, {"ENABLE_DEV_RESET_TOKEN": "true"}, clear=False):
            _, _, _, exp_body = run_request(
                main_module.app,
                "POST",
                "/api/auth/forgot-password",
                json_body={"email": "alice@example.com"},
            )
        exp_token = json.loads(exp_body)["dev_reset_token"]
        db = self.SessionLocal()
        try:
            rec = (
                db.query(PasswordResetTokenModel)
                .filter(
                    PasswordResetTokenModel.token_hash
                    == security.hash_opaque_token(exp_token)
                )
                .first()
            )
            rec.expires_at = utc_now_naive() - timedelta(minutes=1)
            db.commit()
        finally:
            db.close()

        code, _, _, _ = run_request(
            main_module.app,
            "POST",
            "/api/auth/reset-password",
            json_body={"token": exp_token, "new_password": "ExpiredTry999!"},
        )
        self.assertEqual(code, 400)

    def test_rate_limiting_429_retry_after_cors_and_security_headers(self):
        # First 10 login attempts from IP A allowed (401 invalid credentials)
        for _ in range(10):
            code, headers, _, _ = run_request(
                main_module.app,
                "POST",
                "/api/auth/login",
                headers={"Origin": PROD_ORIGIN, "X-Forwarded-For": "203.0.113.10, 10.0.0.1"},
                json_body={"email": "nobody@example.com", "password": "wrong"},
            )
            self.assertEqual(code, 401)
            # Security headers present on 401
            self.assertEqual(headers.get("x-content-type-options"), "nosniff")
            self.assertEqual(headers.get("x-frame-options"), "DENY")
            self.assertEqual(
                headers.get("referrer-policy"), "strict-origin-when-cross-origin"
            )
            self.assertEqual(
                headers.get("permissions-policy"), "camera=(), microphone=()"
            )

        # 11th login attempt from IP A -> 429 with Retry-After + CORS + security headers
        code, headers, _, body = run_request(
            main_module.app,
            "POST",
            "/api/auth/login",
            headers={"Origin": PROD_ORIGIN, "X-Forwarded-For": "203.0.113.10"},
            json_body={"email": "nobody@example.com", "password": "wrong"},
        )
        self.assertEqual(code, 429)
        self.assertEqual(headers.get("access-control-allow-origin"), PROD_ORIGIN)
        self.assertIn("Retry-After", headers.get("access-control-expose-headers", ""))
        self.assertGreaterEqual(int(headers.get("retry-after", "0")), 1)
        self.assertEqual(headers.get("x-content-type-options"), "nosniff")
        self.assertIn("detail", json.loads(body))

        # Different IP B is NOT blocked
        code, _, _, _ = run_request(
            main_module.app,
            "POST",
            "/api/auth/login",
            headers={"Origin": PROD_ORIGIN, "X-Forwarded-For": "198.51.100.25"},
            json_body={"email": "nobody@example.com", "password": "wrong"},
        )
        self.assertEqual(code, 401)

        # Security headers on 200 /health
        code, headers, _, _ = run_request(
            main_module.app,
            "GET",
            "/health",
            headers={"Origin": PROD_ORIGIN},
        )
        self.assertEqual(code, 200)
        self.assertEqual(headers.get("x-content-type-options"), "nosniff")
        self.assertEqual(headers.get("x-frame-options"), "DENY")

    def test_migrations_add_token_version_to_legacy_users_table_and_new_tables_exist(self):
        legacy_engine = create_engine(
            "sqlite:///:memory:",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        try:
            with legacy_engine.begin() as conn:
                conn.execute(
                    text(
                        """
                        CREATE TABLE users (
                            id VARCHAR(36) PRIMARY KEY,
                            username VARCHAR(50) NOT NULL,
                            email VARCHAR(100) NOT NULL,
                            password_hash VARCHAR(255) NOT NULL,
                            created_at DATETIME NOT NULL
                        )
                        """
                    )
                )
                conn.execute(
                    text(
                        """
                        INSERT INTO users (id, username, email, password_hash, created_at)
                        VALUES ('11111111-1111-1111-1111-111111111111', 'legacy',
                                'legacy@example.com', 'hash', '2026-01-01 00:00:00')
                        """
                    )
                )

            Base.metadata.create_all(bind=legacy_engine)
            self.assertTrue(run_migrations(legacy_engine))

            insp = inspect(legacy_engine)
            user_cols = {c["name"] for c in insp.get_columns("users")}
            self.assertIn("token_version", user_cols)
            self.assertTrue(insp.has_table("refresh_tokens"))
            self.assertTrue(insp.has_table("password_reset_tokens"))

            with legacy_engine.connect() as conn:
                tv = conn.execute(text("SELECT token_version FROM users")).scalar()
            self.assertEqual(tv, 1)

            # Second run is a no-op
            self.assertFalse(run_migrations(legacy_engine))
        finally:
            legacy_engine.dispose()

    def test_declining_insight_uses_positive_magnitude_phrasing(self):
        ref = datetime(2026, 4, 20, 12, 0, 0, tzinfo=timezone.utc)
        entries = [
            SimpleNamespace(
                created_at=datetime(2026, 4, 10, 12, 0, 0),
                title="Great",
                content="Wonderful day",
                emoji="happy",
                tags=[],
                word_count=2,
                sentiment_score=0.70,
                sentiment_label="positive",
                weather_condition=None,
                weather_temp_c=None,
            ),
            SimpleNamespace(
                created_at=datetime(2026, 4, 19, 12, 0, 0),
                title="Tough",
                content="Exhausting day",
                emoji="sad",
                tags=[],
                word_count=2,
                sentiment_score=0.20,
                sentiment_label="positive",
                weather_condition=None,
                weather_temp_c=None,
            ),
        ]
        summary = build_wellbeing_analytics(entries, period="week", tzinfo=timezone.utc, reference_dt=ref)
        self.assertEqual(summary["trend_direction"], "declining")
        combined_insights = " ".join(summary["insights"])
        self.assertIn("dipped by 0.50", combined_insights)
        self.assertNotIn("dipped by -0.50", combined_insights)


if __name__ == "__main__":
    unittest.main()
