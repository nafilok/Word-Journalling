from __future__ import annotations

import logging
from typing import Optional

from sqlalchemy import inspect, text
from sqlalchemy.engine import Engine, Inspector

logger = logging.getLogger(__name__)

ENTRIES_USER_CREATED_AT_INDEX = "ix_entries_user_id_created_at"


def run_migrations(
    target_engine: Engine,
    inspector: Optional[Inspector] = None,
) -> bool:
    """
    Idempotently apply additive schema migrations on both PostgreSQL and SQLite.

    Inspects existing columns and indexes before opening a DDL transaction so
    PostgreSQL does not take unnecessary ACCESS EXCLUSIVE locks when the schema
    is already up to date.

    Returns True if one or more migration statements were executed, False otherwise.
    """
    active_inspector = inspector if inspector is not None else inspect(target_engine)
    dialect_name = getattr(getattr(target_engine, "dialect", None), "name", "")
    is_postgres = dialect_name == "postgresql"

    statements: list[str] = []

    if active_inspector.has_table("users"):
        existing_user_columns = {
            col["name"] for col in active_inspector.get_columns("users")
        }
        if "token_version" not in existing_user_columns:
            if is_postgres:
                statements.append(
                    "ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1"
                )
            else:
                statements.append(
                    "ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 1"
                )

    if active_inspector.has_table("entries"):
        existing_columns = {
            col["name"] for col in active_inspector.get_columns("entries")
        }
        existing_indexes = {
            idx["name"]
            for idx in active_inspector.get_indexes("entries")
            if idx.get("name")
        }

        if "emoji" not in existing_columns:
            if is_postgres:
                statements.append(
                    "ALTER TABLE entries ADD COLUMN IF NOT EXISTS emoji VARCHAR(20) DEFAULT 'happy'"
                )
            else:
                statements.append(
                    "ALTER TABLE entries ADD COLUMN emoji VARCHAR(20) DEFAULT 'happy'"
                )

        if "title" not in existing_columns:
            if is_postgres:
                statements.append(
                    "ALTER TABLE entries ADD COLUMN IF NOT EXISTS title VARCHAR(150)"
                )
            else:
                statements.append(
                    "ALTER TABLE entries ADD COLUMN title VARCHAR(150)"
                )

        if "tags" not in existing_columns:
            if is_postgres:
                statements.append(
                    "ALTER TABLE entries ADD COLUMN IF NOT EXISTS tags JSON NOT NULL DEFAULT '[]'::json"
                )
            else:
                statements.append(
                    "ALTER TABLE entries ADD COLUMN tags JSON NOT NULL DEFAULT '[]'"
                )

        if "sentiment_score" not in existing_columns:
            if is_postgres:
                statements.append(
                    "ALTER TABLE entries ADD COLUMN IF NOT EXISTS sentiment_score DOUBLE PRECISION"
                )
            else:
                statements.append(
                    "ALTER TABLE entries ADD COLUMN sentiment_score REAL"
                )

        if "sentiment_label" not in existing_columns:
            if is_postgres:
                statements.append(
                    "ALTER TABLE entries ADD COLUMN IF NOT EXISTS sentiment_label VARCHAR(20)"
                )
            else:
                statements.append(
                    "ALTER TABLE entries ADD COLUMN sentiment_label VARCHAR(20)"
                )

        if "weather_condition" not in existing_columns:
            if is_postgres:
                statements.append(
                    "ALTER TABLE entries ADD COLUMN IF NOT EXISTS weather_condition VARCHAR(50)"
                )
            else:
                statements.append(
                    "ALTER TABLE entries ADD COLUMN weather_condition VARCHAR(50)"
                )

        if "weather_temp_c" not in existing_columns:
            if is_postgres:
                statements.append(
                    "ALTER TABLE entries ADD COLUMN IF NOT EXISTS weather_temp_c DOUBLE PRECISION"
                )
            else:
                statements.append(
                    "ALTER TABLE entries ADD COLUMN weather_temp_c REAL"
                )

        if ENTRIES_USER_CREATED_AT_INDEX not in existing_indexes:
            statements.append(
                f"CREATE INDEX IF NOT EXISTS {ENTRIES_USER_CREATED_AT_INDEX} ON entries (user_id, created_at)"
            )

    if not statements:
        return False

    with target_engine.begin() as conn:
        for stmt in statements:
            conn.execute(text(stmt))

    logger.info("Applied %d additive database migration(s).", len(statements))
    return True
