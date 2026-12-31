import asyncio
import logging
import os
import time
from contextlib import asynccontextmanager
from typing import Optional

from fastapi import FastAPI, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import inspect, text
from sqlalchemy.exc import SQLAlchemyError
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.adapters.database.migrations import run_migrations
from app.adapters.database.session import Base, engine
from app.infrastructure.api.analytics import router as analytics_router
from app.infrastructure.api.auth import router as auth_router
from app.infrastructure.api.entries import router as entries_router

# IMPORTANT: Import models module so SQLAlchemy registers UserModel and
# JournalEntryModel on Base.metadata before create_all().
import app.adapters.database.models  # noqa: F401

logger = logging.getLogger(__name__)

DEFAULT_CORS_ORIGIN_REGEX = r"^https://word-journalling(?:-[a-z0-9-]+)?\.vercel\.app$"
HEALTH_WARMUP_TIMEOUT_SECONDS = 5.0
DB_INIT_MAX_ATTEMPTS = 3
DB_INIT_RETRY_DELAY_SECONDS = 1.0


def initialize_database(
    max_attempts: int = DB_INIT_MAX_ATTEMPTS,
    retry_delay_seconds: float = DB_INIT_RETRY_DELAY_SECONDS,
) -> bool:
    """
    Best-effort schema initialization run during FastAPI lifespan (never at import time).
    Retries briefly if PostgreSQL is waking up and delegates idempotent additive
    migrations to `run_migrations()` without taking unnecessary table locks.
    """
    for attempt in range(1, max_attempts + 1):
        try:
            Base.metadata.create_all(bind=engine)
            inspector = inspect(engine)
            run_migrations(engine, inspector=inspector)
            logger.info("Database schema initialization succeeded on attempt %d", attempt)
            return True
        except Exception:
            logger.warning(
                "Database initialization attempt %d/%d failed",
                attempt,
                max_attempts,
                exc_info=True,
            )
            if attempt < max_attempts:
                time.sleep(retry_delay_seconds * attempt)

    logger.error(
        "Database initialization failed after %d attempts; continuing startup so "
        "health checks and CORS-enabled error responses remain available.",
        max_attempts,
    )
    return False


def _check_db_ready() -> bool:
    """Run a lightweight SELECT 1 probe to wake PostgreSQL and prime the pool."""
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
        return True
    except Exception:
        logger.warning("Database warmup probe failed", exc_info=True)
        return False


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await asyncio.to_thread(initialize_database)
    yield
    engine.dispose()


class ErrorHandlingMiddleware:
    """
    Inner ASGI catch-all error middleware registered BEFORE CORSMiddleware
    (so CORSMiddleware wraps it outermost). Guarantees JSON error responses
    with CORS headers on both transient DB errors (503) and unexpected errors (500).
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        response_started = False

        async def tracked_send(message: Message) -> None:
            nonlocal response_started
            if message["type"] == "http.response.start":
                response_started = True
            await send(message)

        try:
            await self.app(scope, receive, tracked_send)
        except SQLAlchemyError:
            logger.exception("Unhandled database error during HTTP request")
            if response_started:
                raise
            response = JSONResponse(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                content={
                    "detail": "Database service is temporarily unavailable. Please try again shortly."
                },
            )
            await response(scope, receive, send)
        except Exception:
            logger.exception("Unhandled internal server error during HTTP request")
            if response_started:
                raise
            response = JSONResponse(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                content={"detail": "An internal server error occurred."},
            )
            await response(scope, receive, send)


class SecurityHeadersMiddleware:
    """ASGI middleware attaching standard security headers to every HTTP response."""

    SECURITY_HEADERS: tuple[tuple[bytes, bytes], ...] = (
        (b"x-content-type-options", b"nosniff"),
        (b"x-frame-options", b"DENY"),
        (b"referrer-policy", b"strict-origin-when-cross-origin"),
        (b"permissions-policy", b"camera=(), microphone=()"),
    )

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        async def send_with_security_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = list(message.get("headers", []))
                existing = {name.lower() for name, _ in headers}
                for key, value in self.SECURITY_HEADERS:
                    if key not in existing:
                        headers.append((key, value))
                message = {**message, "headers": headers}
            await send(message)

        await self.app(scope, receive, send_with_security_headers)


app = FastAPI(
    title="AI Journaling API",
    description="Clean Architecture backend engine for Word Journaling.",
    version="2.0.0",
    lifespan=lifespan,
)


@app.exception_handler(SQLAlchemyError)
async def sqlalchemy_exception_handler(_request: Request, exc: SQLAlchemyError):
    logger.exception("Database error handled by FastAPI exception handler: %s", exc)
    return JSONResponse(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        content={
            "detail": "Database service is temporarily unavailable. Please try again shortly."
        },
    )


# -------------------------------------------------------------------------
# CORS CONFIGURATION (PRODUCTION-READY)
# -------------------------------------------------------------------------
raw_origins = os.getenv("CORS_ORIGINS", "") or os.getenv("ALLOWED_ORIGINS", "")

# Base allowed origins (local development & Vercel production)
allowed_origins = [
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "https://word-journalling.vercel.app",
]

# Merge any additional origins configured via environment variables
if raw_origins:
    for item in raw_origins.split(","):
        cleaned = item.strip().rstrip("/")
        if cleaned and cleaned not in allowed_origins:
            allowed_origins.append(cleaned)

env_origin_regex = os.getenv("CORS_ORIGIN_REGEX")
cors_origin_regex: Optional[str] = (
    DEFAULT_CORS_ORIGIN_REGEX
    if env_origin_regex is None
    else (env_origin_regex.strip() or None)
)

# Register inner middlewares FIRST so CORSMiddleware (added LAST) wraps everything outermost.
app.add_middleware(ErrorHandlingMiddleware)
app.add_middleware(SecurityHeadersMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_origin_regex=cors_origin_regex,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Total-Count", "Content-Disposition", "Retry-After"],
    max_age=3600,
)

# Include Routers
app.include_router(auth_router)
app.include_router(entries_router)
app.include_router(analytics_router)


@app.get("/", tags=["System Health"])
async def root():
    return {
        "status": "ok",
        "message": "Word Journaling API is ready.",
        "docs": "/docs",
    }


@app.get("/health", tags=["System Health"])
async def health_check(warmup: bool = False):
    if not warmup:
        return {"status": "ok"}

    try:
        db_ready = await asyncio.wait_for(
            asyncio.to_thread(_check_db_ready),
            timeout=HEALTH_WARMUP_TIMEOUT_SECONDS,
        )
    except asyncio.TimeoutError:
        logger.warning(
            "Database warmup probe timed out after %.1fs",
            HEALTH_WARMUP_TIMEOUT_SECONDS,
        )
        db_ready = False

    return {
        "status": "ok",
        "db": "ready" if db_ready else "warming",
    }
