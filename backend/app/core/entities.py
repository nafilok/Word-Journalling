from __future__ import annotations

from datetime import date, datetime, timedelta, timezone, tzinfo as TzInfo
from typing import Iterable, Optional, Union
from uuid import UUID

from app.core.timezones import to_local_date, utc_now_naive

VALID_EMOJIS = ("happy", "neutral", "sad")
MAX_TAGS = 10
MAX_TAG_LENGTH = 32
MAX_TITLE_LENGTH = 150


def normalize_title(title: Optional[str]) -> Optional[str]:
    """Trim surrounding whitespace from an entry title; return None if blank."""
    if title is None:
        return None
    cleaned = title.strip()
    return cleaned if cleaned else None


def normalize_tags(tags: Optional[Iterable[str]]) -> list[str]:
    """
    Normalize journal entry tags:
    - lowercase
    - strip surrounding whitespace and leading `#` characters
    - drop empty values
    - truncate each tag to MAX_TAG_LENGTH (32) chars
    - deduplicate preserving insertion order
    - cap at MAX_TAGS (10) items
    """
    if not tags:
        return []

    seen: set[str] = set()
    normalized: list[str] = []

    for raw_tag in tags:
        if raw_tag is None:
            continue
        cleaned = str(raw_tag).strip().lstrip("#").strip().lower()
        if len(cleaned) > MAX_TAG_LENGTH:
            cleaned = cleaned[:MAX_TAG_LENGTH].rstrip()
        if not cleaned or cleaned in seen:
            continue
        seen.add(cleaned)
        normalized.append(cleaned)
        if len(normalized) >= MAX_TAGS:
            break

    return normalized


class JournalEntryEntity:
    """
    Pure Domain Entity for a journal entry.
    Free from web framework or database dependencies.
    """

    def __init__(
        self,
        user_id: UUID,
        content: str,
        emoji: Optional[str] = "happy",
        title: Optional[str] = None,
        tags: Optional[Iterable[str]] = None,
        id: Optional[UUID] = None,
        created_at: Optional[datetime] = None,
        updated_at: Optional[datetime] = None,
    ):
        self.id = id
        self.user_id = user_id
        self.title = normalize_title(title)
        self.content = content
        self.emoji = emoji or "happy"
        self.tags = normalize_tags(tags)
        self.created_at = created_at or utc_now_naive()
        self.updated_at = updated_at or utc_now_naive()

    @property
    def calculate_word_count(self) -> int:
        """Count whitespace-separated words in the journal content."""
        if not self.content:
            return 0
        return len(self.content.split())


class StreakCalculator:
    """
    Pure Domain Entity for calculating daily journaling streaks in a given timezone.
    """

    def __init__(self, timestamps: list[datetime]):
        self.timestamps = timestamps

    def calculate(
        self,
        reference_date: Optional[Union[datetime, date]] = None,
        tzinfo: TzInfo = timezone.utc,
    ) -> dict:
        """
        Compute current_streak, longest_streak, total_entries, and wrote_today
        relative to the user's local timezone.
        """
        effective_tz = tzinfo if tzinfo is not None else timezone.utc

        if not self.timestamps:
            return {
                "current_streak": 0,
                "longest_streak": 0,
                "total_entries": 0,
                "wrote_today": False,
            }

        if reference_date is None:
            today = to_local_date(datetime.now(timezone.utc), effective_tz)
        elif isinstance(reference_date, datetime):
            today = to_local_date(reference_date, effective_tz)
        else:
            today = reference_date

        yesterday = today - timedelta(days=1)

        unique_dates = {
            to_local_date(dt, effective_tz)
            for dt in self.timestamps
            if dt is not None
        }

        wrote_today = today in unique_dates
        wrote_yesterday = yesterday in unique_dates

        current_streak = 0
        if wrote_today or wrote_yesterday:
            check_date = today if wrote_today else yesterday
            while check_date in unique_dates:
                current_streak += 1
                check_date -= timedelta(days=1)

        sorted_dates = sorted(unique_dates)
        longest_streak = 0
        temp_streak = 0
        prev_date = None

        for d in sorted_dates:
            if prev_date is None or d == prev_date + timedelta(days=1):
                temp_streak += 1
            else:
                temp_streak = 1
            if temp_streak > longest_streak:
                longest_streak = temp_streak
            prev_date = d

        return {
            "current_streak": current_streak,
            "longest_streak": longest_streak,
            "total_entries": len(self.timestamps),
            "wrote_today": wrote_today,
        }
