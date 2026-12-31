from __future__ import annotations

from datetime import datetime
from typing import Any, List, Optional, Tuple, Union
from uuid import UUID

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.adapters.database.models import (
    JournalEntryModel,
    PasswordResetTokenModel,
    RefreshTokenModel,
    UserModel,
)
from app.core.timezones import utc_now_naive


def _coerce_uuid(value: Union[UUID, str]) -> UUID:
    return value if isinstance(value, UUID) else UUID(str(value))


class UserRepository:
    """Repository isolating database I/O operations for the 'users' table."""

    def __init__(self, db: Session):
        self.db = db

    def get_by_email(self, email: str) -> Optional[UserModel]:
        return self.db.query(UserModel).filter(UserModel.email == email).first()

    def get_by_username(self, username: str) -> Optional[UserModel]:
        return self.db.query(UserModel).filter(UserModel.username == username).first()

    def get_by_username_ci(self, username: str) -> Optional[UserModel]:
        return (
            self.db.query(UserModel)
            .filter(func.lower(UserModel.username) == username.lower())
            .first()
        )

    def get_by_id(self, user_id: Union[UUID, str]) -> Optional[UserModel]:
        return self.db.query(UserModel).filter(UserModel.id == _coerce_uuid(user_id)).first()

    def create(self, username: str, email: str, password_hash: str) -> UserModel:
        user_db = UserModel(
            username=username,
            email=email,
            password_hash=password_hash,
        )
        self.db.add(user_db)
        self.db.commit()
        self.db.refresh(user_db)
        return user_db

    def update_username(
        self, user_id: Union[UUID, str], username: str
    ) -> Optional[UserModel]:
        user = self.get_by_id(user_id)
        if not user:
            return None
        user.username = username
        self.db.commit()
        self.db.refresh(user)
        return user

    def update_password_hash(self, user_id: Union[UUID, str], password_hash: str) -> None:
        self.db.query(UserModel).filter(UserModel.id == _coerce_uuid(user_id)).update(
            {"password_hash": password_hash}
        )
        self.db.commit()

    def increment_token_version(self, user_id: Union[UUID, str]) -> int:
        uid = _coerce_uuid(user_id)
        user = self.get_by_id(uid)
        if not user:
            return 1
        next_version = int(getattr(user, "token_version", 1) or 1) + 1
        user.token_version = next_version
        self.db.commit()
        return next_version


class RefreshTokenRepository:
    """Repository isolating database I/O operations for 'refresh_tokens'."""

    def __init__(self, db: Session):
        self.db = db

    def create(
        self,
        user_id: Union[UUID, str],
        token_hash: str,
        expires_at: datetime,
    ) -> RefreshTokenModel:
        record = RefreshTokenModel(
            user_id=_coerce_uuid(user_id),
            token_hash=token_hash,
            expires_at=expires_at,
            created_at=utc_now_naive(),
        )
        self.db.add(record)
        self.db.commit()
        self.db.refresh(record)
        return record

    def get_by_token_hash(self, token_hash: str) -> Optional[RefreshTokenModel]:
        return (
            self.db.query(RefreshTokenModel)
            .filter(RefreshTokenModel.token_hash == token_hash)
            .first()
        )

    def revoke_token(self, record: RefreshTokenModel) -> None:
        if record.revoked_at is None:
            record.revoked_at = utc_now_naive()
            self.db.commit()

    def revoke_all_for_user(self, user_id: Union[UUID, str]) -> int:
        now = utc_now_naive()
        count = (
            self.db.query(RefreshTokenModel)
            .filter(
                RefreshTokenModel.user_id == _coerce_uuid(user_id),
                RefreshTokenModel.revoked_at.is_(None),
            )
            .update({"revoked_at": now})
        )
        self.db.commit()
        return count


class PasswordResetTokenRepository:
    """Repository isolating database I/O operations for 'password_reset_tokens'."""

    def __init__(self, db: Session):
        self.db = db

    def create(
        self,
        user_id: Union[UUID, str],
        token_hash: str,
        expires_at: datetime,
    ) -> PasswordResetTokenModel:
        record = PasswordResetTokenModel(
            user_id=_coerce_uuid(user_id),
            token_hash=token_hash,
            expires_at=expires_at,
            created_at=utc_now_naive(),
        )
        self.db.add(record)
        self.db.commit()
        self.db.refresh(record)
        return record

    def get_by_token_hash(self, token_hash: str) -> Optional[PasswordResetTokenModel]:
        return (
            self.db.query(PasswordResetTokenModel)
            .filter(PasswordResetTokenModel.token_hash == token_hash)
            .first()
        )

    def mark_used(self, record: PasswordResetTokenModel) -> None:
        record.used_at = utc_now_naive()
        self.db.commit()

    def invalidate_unused_for_user(self, user_id: Union[UUID, str]) -> int:
        now = utc_now_naive()
        count = (
            self.db.query(PasswordResetTokenModel)
            .filter(
                PasswordResetTokenModel.user_id == _coerce_uuid(user_id),
                PasswordResetTokenModel.used_at.is_(None),
            )
            .update({"used_at": now})
        )
        self.db.commit()
        return count


class JournalRepository:
    """Repository isolating database queries for the 'entries' table."""

    def __init__(self, db: Session):
        self.db = db

    def create(
        self,
        user_id: Union[UUID, str],
        content: str,
        word_count: int,
        emoji: str = "happy",
        title: Optional[str] = None,
        tags: Optional[list[str]] = None,
        sentiment_score: Optional[float] = None,
        sentiment_label: Optional[str] = None,
        weather_condition: Optional[str] = None,
        weather_temp_c: Optional[float] = None,
    ) -> JournalEntryModel:
        now = utc_now_naive()
        entry_db = JournalEntryModel(
            user_id=_coerce_uuid(user_id),
            title=title,
            content=content,
            emoji=emoji,
            tags=list(tags or []),
            word_count=word_count,
            sentiment_score=sentiment_score,
            sentiment_label=sentiment_label,
            weather_condition=weather_condition,
            weather_temp_c=weather_temp_c,
            created_at=now,
            updated_at=now,
        )
        self.db.add(entry_db)
        self.db.commit()
        self.db.refresh(entry_db)
        return entry_db

    def get_by_id_for_user(
        self,
        entry_id: Union[UUID, str],
        user_id: Union[UUID, str],
    ) -> Optional[JournalEntryModel]:
        return (
            self.db.query(JournalEntryModel)
            .filter(
                JournalEntryModel.id == _coerce_uuid(entry_id),
                JournalEntryModel.user_id == _coerce_uuid(user_id),
            )
            .first()
        )

    def update(
        self,
        entry: JournalEntryModel,
        updates: dict[str, Any],
    ) -> JournalEntryModel:
        if not updates:
            return entry

        for field, value in updates.items():
            if field == "tags" and value is not None:
                setattr(entry, field, list(value))
            else:
                setattr(entry, field, value)

        entry.updated_at = utc_now_naive()
        self.db.commit()
        self.db.refresh(entry)
        return entry

    def delete(self, entry: JournalEntryModel) -> None:
        self.db.delete(entry)
        self.db.commit()

    def list_user_entries(
        self,
        user_id: Union[UUID, str],
        *,
        q: Optional[str] = None,
        emoji: Optional[str] = None,
        tag: Optional[str] = None,
        start_utc: Optional[datetime] = None,
        end_utc: Optional[datetime] = None,
        limit: Optional[int] = None,
        offset: int = 0,
    ) -> Tuple[List[JournalEntryModel], int]:
        """
        Fetch journal entries for a user with optional search, mood, tag, date-range,
        and pagination filters. Returns (entries, total_matching_count).
        """
        uid = _coerce_uuid(user_id)
        query = self.db.query(JournalEntryModel).filter(JournalEntryModel.user_id == uid)

        if emoji is not None:
            query = query.filter(JournalEntryModel.emoji == emoji)
        if start_utc is not None:
            query = query.filter(JournalEntryModel.created_at >= start_utc)
        if end_utc is not None:
            query = query.filter(JournalEntryModel.created_at < end_utc)

        query = query.order_by(
            JournalEntryModel.created_at.desc(),
            JournalEntryModel.id.desc(),
        )

        cleaned_q = q.strip().lower() if q and q.strip() else None
        cleaned_tag = (
            tag.strip().lstrip("#").strip().lower()
            if tag and tag.strip().lstrip("#").strip()
            else None
        )

        if cleaned_q is None and cleaned_tag is None:
            total = query.count()
            if offset > 0:
                query = query.offset(offset)
            if limit is not None:
                query = query.limit(limit)
            return query.all(), total

        candidates = query.all()
        filtered: list[JournalEntryModel] = []

        for entry in candidates:
            entry_tags = [str(t).lower() for t in (entry.tags or [])]

            if cleaned_tag is not None and cleaned_tag not in entry_tags:
                continue

            if cleaned_q is not None:
                in_title = bool(entry.title and cleaned_q in entry.title.lower())
                in_content = cleaned_q in (entry.content or "").lower()
                in_tags = any(cleaned_q in t for t in entry_tags)
                if not (in_title or in_content or in_tags):
                    continue

            filtered.append(entry)

        total = len(filtered)
        if limit is not None:
            return filtered[offset : offset + limit], total
        return filtered[offset:], total

    def get_user_entries(
        self,
        user_id: Union[UUID, str],
        limit: Optional[int] = None,
        offset: Optional[int] = None,
    ) -> List[JournalEntryModel]:
        """Fetch user journal entries ordered newest-first."""
        entries, _ = self.list_user_entries(
            user_id=user_id,
            limit=limit,
            offset=offset or 0,
        )
        return entries

    def get_user_entry_dates(self, user_id: Union[UUID, str]) -> List[datetime]:
        """Fetch all created_at timestamps for a user's entries."""
        results = (
            self.db.query(JournalEntryModel.created_at)
            .filter(JournalEntryModel.user_id == _coerce_uuid(user_id))
            .all()
        )
        return [row[0] for row in results if row[0]]

    def get_user_stats_rows(
        self, user_id: Union[UUID, str]
    ) -> List[Tuple[datetime, int, Optional[str]]]:
        """Fetch lightweight (created_at, word_count, emoji) tuples for stats."""
        rows = (
            self.db.query(
                JournalEntryModel.created_at,
                JournalEntryModel.word_count,
                JournalEntryModel.emoji,
            )
            .filter(JournalEntryModel.user_id == _coerce_uuid(user_id))
            .all()
        )
        return [(row[0], row[1] or 0, row[2]) for row in rows if row[0] is not None]

    def get_user_tag_counts(self, user_id: Union[UUID, str]) -> List[dict[str, Any]]:
        """Aggregate tag counts for a user sorted by count desc then name asc."""
        rows = (
            self.db.query(JournalEntryModel.tags)
            .filter(JournalEntryModel.user_id == _coerce_uuid(user_id))
            .all()
        )
        counts: dict[str, int] = {}
        for (raw_tags,) in rows:
            if not raw_tags:
                continue
            seen_in_entry: set[str] = set()
            for raw_tag in raw_tags:
                cleaned = str(raw_tag).strip().lstrip("#").strip().lower()
                if not cleaned or cleaned in seen_in_entry:
                    continue
                seen_in_entry.add(cleaned)
                counts[cleaned] = counts.get(cleaned, 0) + 1

        sorted_items = sorted(counts.items(), key=lambda item: (-item[1], item[0]))
        return [{"name": name, "count": count} for name, count in sorted_items]

    def get_user_entries_in_range(
        self,
        user_id: Union[UUID, str],
        start_utc: datetime,
        end_utc: datetime,
    ) -> List[Tuple[datetime, Optional[str], int]]:
        """Fetch (created_at, emoji, word_count) tuples within [start_utc, end_utc) ordered oldest-first."""
        rows = (
            self.db.query(
                JournalEntryModel.created_at,
                JournalEntryModel.emoji,
                JournalEntryModel.word_count,
            )
            .filter(
                JournalEntryModel.user_id == _coerce_uuid(user_id),
                JournalEntryModel.created_at >= start_utc,
                JournalEntryModel.created_at < end_utc,
            )
            .order_by(JournalEntryModel.created_at.asc(), JournalEntryModel.id.asc())
            .all()
        )
        return [(row[0], row[1], row[2] or 0) for row in rows if row[0] is not None]

    def get_user_entries_full_in_range(
        self,
        user_id: Union[UUID, str],
        start_utc: datetime,
        end_utc: datetime,
    ) -> List[JournalEntryModel]:
        """Fetch full JournalEntryModel rows within [start_utc, end_utc) ordered oldest-first."""
        return (
            self.db.query(JournalEntryModel)
            .filter(
                JournalEntryModel.user_id == _coerce_uuid(user_id),
                JournalEntryModel.created_at >= start_utc,
                JournalEntryModel.created_at < end_utc,
            )
            .order_by(JournalEntryModel.created_at.asc(), JournalEntryModel.id.asc())
            .all()
        )
