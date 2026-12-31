from __future__ import annotations

import re
from datetime import date, datetime, timedelta, timezone, tzinfo
from typing import Optional
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

MIN_TZ_OFFSET_MINUTES = -720  # UTC-12:00
MAX_TZ_OFFSET_MINUTES = 840   # UTC+14:00

_ISO_DATE_PATTERN = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_UTC_ALIASES = {"utc", "etc/utc", "gmt", "etc/gmt", "z"}


def utc_now_naive() -> datetime:
    """Return the current UTC time as a naive datetime (matching DB storage)."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


def ensure_utc(dt: datetime) -> datetime:
    """
    Ensure a datetime is timezone-aware in UTC.
    Naive datetimes (as stored in the database) are treated as UTC;
    aware datetimes are converted to UTC.
    """
    if dt.tzinfo is None or dt.tzinfo.utcoffset(dt) is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def resolve_timezone(
    tz: Optional[str] = None,
    tz_offset: Optional[int] = None,
) -> tzinfo:
    """
    Resolve a client timezone from an optional IANA timezone name (`tz`) and/or
    UTC offset in minutes (`tz_offset`, positive east of UTC, e.g. +420 for UTC+7).
    Falls back cleanly when `tzdata` is unavailable or inputs are invalid.
    """
    if tz:
        cleaned = tz.strip()
        if cleaned:
            if cleaned.lower() in _UTC_ALIASES:
                return timezone.utc
            try:
                return ZoneInfo(cleaned)
            except (ZoneInfoNotFoundError, ValueError, KeyError):
                pass

    if tz_offset is not None:
        try:
            minutes = int(tz_offset)
        except (TypeError, ValueError):
            return timezone.utc
        clamped = max(MIN_TZ_OFFSET_MINUTES, min(MAX_TZ_OFFSET_MINUTES, minutes))
        return timezone(timedelta(minutes=clamped))

    return timezone.utc


def to_local_datetime(dt: datetime, tz: tzinfo = timezone.utc) -> datetime:
    """Convert a UTC (naive or aware) datetime into the given local timezone."""
    return ensure_utc(dt).astimezone(tz)


def to_local_date(dt: datetime, tz: tzinfo = timezone.utc) -> date:
    """Return the calendar date of `dt` in the given local timezone."""
    return to_local_datetime(dt, tz).date()


def local_date_bounds_utc(
    date_str: str,
    tz: tzinfo = timezone.utc,
) -> tuple[datetime, datetime]:
    """
    Convert a local calendar date string (`YYYY-MM-DD`) in `tz` into
    [start_utc, end_utc) naive UTC datetime bounds matching DB storage.
    """
    cleaned = date_str.strip()
    if not _ISO_DATE_PATTERN.match(cleaned):
        raise ValueError("Invalid date format. Expected YYYY-MM-DD.")

    target_date = date.fromisoformat(cleaned)
    next_day = target_date + timedelta(days=1)

    local_start = datetime(
        target_date.year, target_date.month, target_date.day, 0, 0, 0, tzinfo=tz
    )
    local_end = datetime(
        next_day.year, next_day.month, next_day.day, 0, 0, 0, tzinfo=tz
    )

    start_utc = local_start.astimezone(timezone.utc).replace(tzinfo=None)
    end_utc = local_end.astimezone(timezone.utc).replace(tzinfo=None)
    return start_utc, end_utc


def local_month_bounds_utc(
    year: int,
    month: int,
    tz: tzinfo = timezone.utc,
) -> tuple[datetime, datetime]:
    """
    Convert a local (year, month) in `tz` into [start_utc, end_utc)
    naive UTC datetime bounds matching DB storage.
    """
    first_day = date(year, month, 1)
    next_month_first = (
        date(year + 1, 1, 1) if month == 12 else date(year, month + 1, 1)
    )

    local_start = datetime(
        first_day.year, first_day.month, first_day.day, 0, 0, 0, tzinfo=tz
    )
    local_end = datetime(
        next_month_first.year,
        next_month_first.month,
        next_month_first.day,
        0,
        0,
        0,
        tzinfo=tz,
    )

    start_utc = local_start.astimezone(timezone.utc).replace(tzinfo=None)
    end_utc = local_end.astimezone(timezone.utc).replace(tzinfo=None)
    return start_utc, end_utc
