import os
from typing import Any, Optional
from sqlalchemy import create_engine
from sqlalchemy.engine import Engine, URL
from sqlalchemy.engine.url import make_url
from sqlalchemy.orm import DeclarativeBase, sessionmaker
from dotenv import load_dotenv

load_dotenv()

DEFAULT_DATABASE_URL = "postgresql://postgres:terserahelu@localhost:5433/journal_db"
DEFAULT_STATEMENT_TIMEOUT_MS = 15000
DEFAULT_PG_CONNECT_ARGS: dict[str, Any] = {
    "connect_timeout": 10,
    "keepalives": 1,
    "keepalives_idle": 30,
    "keepalives_interval": 10,
    "keepalives_count": 5,
}


def normalize_database_url(url: str) -> str:
    """Normalize postgres:// and bare postgresql:// URLs to use psycopg2 explicitly.

    SQLAlchemy 2.1 changed the default driver for bare `postgresql://` URLs from
    `psycopg2` to `psycopg` (v3). Pinning `+psycopg2` keeps deployments using
    `psycopg2-binary` compatible across both SQLAlchemy 2.0 and 2.1+.
    """
    cleaned = url.strip()
    if cleaned.startswith("postgres://"):
        return "postgresql+psycopg2://" + cleaned[len("postgres://"):]
    if cleaned.startswith("postgresql://"):
        return "postgresql+psycopg2://" + cleaned[len("postgresql://"):]
    return cleaned


def _is_pooled_postgres_url(parsed_url: URL) -> bool:
    """Detect managed Postgres poolers (Neon, Supabase, PgBouncer) that may reject startup options."""
    host = (parsed_url.host or "").lower()
    query_keys = {k.lower() for k in parsed_url.query.keys()}
    if parsed_url.port == 6543:
        return True
    if "pooler" in host or "pgbouncer" in host:
        return True
    if "pgbouncer" in query_keys:
        return True
    return False


def _get_statement_timeout_ms() -> Optional[int]:
    """Read optional DB_STATEMENT_TIMEOUT_MS env override (0/false/off disables it)."""
    raw = os.getenv("DB_STATEMENT_TIMEOUT_MS")
    if raw is None:
        return DEFAULT_STATEMENT_TIMEOUT_MS
    cleaned = raw.strip().lower()
    if not cleaned or cleaned in {"0", "false", "off", "none"}:
        return None
    try:
        value = int(cleaned)
        return value if value > 0 else None
    except ValueError:
        return DEFAULT_STATEMENT_TIMEOUT_MS


def build_postgres_connect_args(parsed_url: URL) -> dict[str, Any]:
    """
    Build PostgreSQL connect_args without clobbering query params already present
    in DATABASE_URL and without sending startup `options` to PgBouncer/managed poolers.
    """
    query_keys = {k.lower() for k in parsed_url.query.keys()}
    connect_args: dict[str, Any] = {
        key: value
        for key, value in DEFAULT_PG_CONNECT_ARGS.items()
        if key not in query_keys
    }

    timeout_ms = _get_statement_timeout_ms()
    if (
        timeout_ms is not None
        and "options" not in query_keys
        and not _is_pooled_postgres_url(parsed_url)
    ):
        connect_args["options"] = f"-c statement_timeout={timeout_ms}"

    return connect_args


def build_engine(database_url: str) -> Engine:
    """Create a tuned SQLAlchemy engine with timeouts and keepalives for Postgres."""
    normalized_url = normalize_database_url(database_url)
    parsed_url = make_url(normalized_url)

    if parsed_url.drivername.startswith("sqlite"):
        return create_engine(
            normalized_url,
            connect_args={"check_same_thread": False},
        )

    engine_kwargs: dict[str, Any] = {
        "pool_size": 5,
        "max_overflow": 5,
        "pool_timeout": 15,
        "pool_recycle": 300,
        "pool_pre_ping": True,
    }

    if parsed_url.drivername.startswith("postgresql"):
        connect_args = build_postgres_connect_args(parsed_url)
        if connect_args:
            engine_kwargs["connect_args"] = connect_args

    return create_engine(normalized_url, **engine_kwargs)


# Format: postgresql://username:password@localhost:5432/database_name
DATABASE_URL = normalize_database_url(
    os.getenv("DATABASE_URL") or DEFAULT_DATABASE_URL
)

# Engine setup dengan Connection Pooling & TCP Keepalives
engine = build_engine(DATABASE_URL)

# Session Local factory untuk transaksi database
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

# Declarative Base untuk pemetaan model ORM
class Base(DeclarativeBase):
    """
    Base class eksplisit untuk semua model ORM.
    Dengan sintaks 'class', Pyrefly dapat mengenali Base di AST secara statis.
    """
    pass


def get_db():
    """
    Dependency Injection helper untuk FastAPI.
    Memastikan koneksi database ditutup setelah HTTP request selesai.
    """
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
