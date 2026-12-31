from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any, Dict, List, Literal, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy.orm import Session

from app.adapters.database.repository import JournalRepository
from app.adapters.database.session import get_db
from app.core.entities import (
    JournalEntryEntity,
    StreakCalculator,
    VALID_EMOJIS,
    normalize_tags,
    normalize_title,
)
from app.core.nlp import analyze_entry_sentiment
from app.core.timezones import (
    ensure_utc,
    local_date_bounds_utc,
    local_month_bounds_utc,
    resolve_timezone,
    to_local_date,
    to_local_datetime,
)
from app.infrastructure.api.auth import UserResponse, get_current_user

router = APIRouter(prefix="/api/entries", tags=["Journal Entries"])

EmojiLiteral = Literal["happy", "neutral", "sad"]
SentimentLabelLiteral = Literal["positive", "neutral", "negative"]
ExportFormatLiteral = Literal["markdown", "json"]
HTTP_422_STATUS = getattr(status, "HTTP_422_UNPROCESSABLE_CONTENT", 422)


def _normalize_weather_condition(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    cleaned = value.strip()
    return cleaned if cleaned else None

_MOOD_LABELS = {
    "happy": "Happy",
    "neutral": "Neutral",
    "sad": "Sad",
}


# --- PYDANTIC SCHEMAS (DTOs) ---
class JournalEntryCreateRequest(BaseModel):
    title: Optional[str] = Field(default=None, max_length=150)
    content: str = Field(..., min_length=1, max_length=20000)
    emoji: EmojiLiteral = "happy"
    tags: list[str] = Field(default_factory=list)
    weather_condition: Optional[str] = Field(default=None, max_length=50)
    weather_temp_c: Optional[float] = Field(default=None, ge=-90.0, le=70.0)

    @field_validator("title", mode="before")
    @classmethod
    def _clean_title(cls, value: Any) -> Any:
        if isinstance(value, str):
            return normalize_title(value)
        return value

    @field_validator("weather_condition", mode="before")
    @classmethod
    def _clean_weather_condition(cls, value: Any) -> Any:
        if isinstance(value, str):
            return _normalize_weather_condition(value)
        return value

    @field_validator("content", mode="before")
    @classmethod
    def _strip_content(cls, value: Any) -> Any:
        if isinstance(value, str):
            return value.strip()
        return value

    @field_validator("tags", mode="before")
    @classmethod
    def _coerce_tags(cls, value: Any) -> Any:
        if value is None:
            return []
        return value

    @field_validator("tags", mode="after")
    @classmethod
    def _normalize_tags(cls, value: list[str]) -> list[str]:
        return normalize_tags(value)


class JournalEntryUpdateRequest(BaseModel):
    title: Optional[str] = Field(default=None, max_length=150)
    content: Optional[str] = Field(default=None, min_length=1, max_length=20000)
    emoji: Optional[EmojiLiteral] = None
    tags: Optional[list[str]] = None
    weather_condition: Optional[str] = Field(default=None, max_length=50)
    weather_temp_c: Optional[float] = Field(default=None, ge=-90.0, le=70.0)

    @field_validator("title", mode="before")
    @classmethod
    def _clean_title(cls, value: Any) -> Any:
        if isinstance(value, str):
            return normalize_title(value)
        return value

    @field_validator("weather_condition", mode="before")
    @classmethod
    def _clean_weather_condition(cls, value: Any) -> Any:
        if isinstance(value, str):
            return _normalize_weather_condition(value)
        return value

    @field_validator("content", mode="before")
    @classmethod
    def _strip_content(cls, value: Any) -> Any:
        if isinstance(value, str):
            return value.strip()
        return value

    @field_validator("tags", mode="after")
    @classmethod
    def _normalize_tags(cls, value: Optional[list[str]]) -> Optional[list[str]]:
        if value is None:
            return None
        return normalize_tags(value)


class JournalEntryResponse(BaseModel):
    id: UUID
    user_id: UUID
    title: Optional[str] = None
    content: str
    emoji: str = "happy"
    tags: list[str] = Field(default_factory=list)
    word_count: int
    sentiment_score: Optional[float] = None
    sentiment_label: Optional[SentimentLabelLiteral] = None
    weather_condition: Optional[str] = None
    weather_temp_c: Optional[float] = None
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)

    @field_validator("emoji", mode="before")
    @classmethod
    def _default_emoji(cls, value: Any) -> str:
        return value or "happy"

    @field_validator("tags", mode="before")
    @classmethod
    def _default_tags(cls, value: Any) -> list[str]:
        if value is None:
            return []
        return list(value)

    @field_validator("created_at", "updated_at", mode="after")
    @classmethod
    def _ensure_utc_timestamps(cls, value: datetime) -> datetime:
        return ensure_utc(value)


class MoodCountsResponse(BaseModel):
    happy: int = 0
    neutral: int = 0
    sad: int = 0


class JournalStatsResponse(BaseModel):
    current_streak: int
    longest_streak: int
    total_entries: int
    wrote_today: bool
    total_words: int
    mood_counts: MoodCountsResponse


class TagSummaryResponse(BaseModel):
    name: str
    count: int


class TagsListResponse(BaseModel):
    tags: List[TagSummaryResponse]


class CalendarDaySummaryResponse(BaseModel):
    count: int
    word_count: int = 0
    dominant_emoji: EmojiLiteral
    emojis: MoodCountsResponse


class JournalCalendarResponse(BaseModel):
    year: int
    month: int
    days: Dict[str, CalendarDaySummaryResponse]


def _format_markdown_export(
    user: UserResponse,
    entries: list[JournalEntryResponse],
    tzinfo_obj,
) -> str:
    exported_local = datetime.now(timezone.utc).astimezone(tzinfo_obj)
    exported_str = exported_local.strftime("%Y-%m-%d %H:%M %Z").strip()

    lines: list[str] = [
        "# Word Journaling Export",
        "",
        f"- **Author:** {user.username} ({user.email})",
        f"- **Exported:** {exported_str}",
        f"- **Total Entries:** {len(entries)}",
        "",
        "---",
        "",
    ]

    if not entries:
        lines.append("*No journal entries yet.*")
        lines.append("")
        return "\n".join(lines)

    for entry in entries:
        local_dt = to_local_datetime(entry.created_at, tzinfo_obj)
        date_str = local_dt.strftime("%Y-%m-%d %H:%M %Z").strip()
        heading = entry.title if entry.title else "Untitled Entry"
        mood_label = _MOOD_LABELS.get(entry.emoji, entry.emoji.capitalize())

        lines.append(f"## {heading}")
        lines.append("")
        lines.append(f"- **Date:** {date_str}")
        lines.append(f"- **Mood:** {mood_label}")
        lines.append(f"- **Words:** {entry.word_count}")
        if entry.tags:
            formatted_tags = ", ".join(f"#{tag}" for tag in entry.tags)
            lines.append(f"- **Tags:** {formatted_tags}")
        lines.append("")
        lines.append(entry.content)
        lines.append("")
        lines.append("---")
        lines.append("")

    return "\n".join(lines)


# --- PROTECTED ENDPOINTS ---
@router.post("", response_model=JournalEntryResponse, status_code=status.HTTP_201_CREATED)
def create_entry(
    request: JournalEntryCreateRequest,
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Create a new journal entry for the authenticated user."""
    domain_entity = JournalEntryEntity(
        user_id=current_user.id,
        title=request.title,
        content=request.content,
        emoji=request.emoji,
        tags=request.tags,
    )

    sentiment_score, sentiment_label = analyze_entry_sentiment(
        title=domain_entity.title,
        content=domain_entity.content,
        emoji=domain_entity.emoji,
    )

    journal_repo = JournalRepository(db)
    new_entry = journal_repo.create(
        user_id=current_user.id,
        title=domain_entity.title,
        content=domain_entity.content,
        word_count=domain_entity.calculate_word_count,
        emoji=domain_entity.emoji,
        tags=domain_entity.tags,
        sentiment_score=sentiment_score,
        sentiment_label=sentiment_label,
        weather_condition=_normalize_weather_condition(request.weather_condition),
        weather_temp_c=request.weather_temp_c,
    )
    return new_entry


@router.get("", response_model=List[JournalEntryResponse])
def get_my_entries(
    response: Response,
    q: Optional[str] = Query(default=None, max_length=200, description="Search query"),
    emoji: Optional[EmojiLiteral] = Query(default=None, description="Mood filter"),
    tag: Optional[str] = Query(default=None, max_length=50, description="Exact tag filter"),
    date: Optional[str] = Query(
        default=None, description="Local date filter in YYYY-MM-DD format"
    ),
    tz: Optional[str] = Query(default=None, description="IANA timezone name"),
    tz_offset: Optional[int] = Query(
        default=None, description="Timezone offset in minutes east of UTC"
    ),
    page: int = Query(default=1, ge=1, description="Page number (1-indexed)"),
    limit: Optional[int] = Query(
        default=None, ge=1, le=100, description="Maximum entries per page"
    ),
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """List the authenticated user's journal entries with filtering and pagination."""
    start_utc: Optional[datetime] = None
    end_utc: Optional[datetime] = None

    if date is not None and date.strip():
        user_tz = resolve_timezone(tz, tz_offset)
        try:
            start_utc, end_utc = local_date_bounds_utc(date, user_tz)
        except ValueError as exc:
            raise HTTPException(
                status_code=HTTP_422_STATUS,
                detail=str(exc),
            ) from exc

    offset = (page - 1) * limit if limit is not None else 0
    journal_repo = JournalRepository(db)
    entries, total_count = journal_repo.list_user_entries(
        user_id=current_user.id,
        q=q,
        emoji=emoji,
        tag=tag,
        start_utc=start_utc,
        end_utc=end_utc,
        limit=limit,
        offset=offset,
    )
    response.headers["X-Total-Count"] = str(total_count)
    return entries


# Static subpaths MUST be registered before `/{entry_id}`.
@router.get("/stats", response_model=JournalStatsResponse)
def get_my_stats(
    tz: Optional[str] = Query(default=None, description="IANA timezone name"),
    tz_offset: Optional[int] = Query(
        default=None, description="Timezone offset in minutes east of UTC"
    ),
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Compute streak, total words, and mood breakdown in the user's local timezone."""
    user_tz = resolve_timezone(tz, tz_offset)
    journal_repo = JournalRepository(db)
    rows = journal_repo.get_user_stats_rows(current_user.id)

    timestamps = [created_at for created_at, _, _ in rows]
    total_words = sum(word_count for _, word_count, _ in rows)
    mood_counts = {"happy": 0, "neutral": 0, "sad": 0}
    for _, _, emoji_value in rows:
        mood_key = emoji_value if emoji_value in mood_counts else "happy"
        mood_counts[mood_key] += 1

    streak_metrics = StreakCalculator(timestamps).calculate(tzinfo=user_tz)
    return JournalStatsResponse(
        current_streak=streak_metrics["current_streak"],
        longest_streak=streak_metrics["longest_streak"],
        total_entries=streak_metrics["total_entries"],
        wrote_today=streak_metrics["wrote_today"],
        total_words=total_words,
        mood_counts=MoodCountsResponse(**mood_counts),
    )


@router.get("/tags", response_model=TagsListResponse)
def get_my_tags(
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Return the user's tags sorted by usage count descending, then name ascending."""
    journal_repo = JournalRepository(db)
    tag_counts = journal_repo.get_user_tag_counts(current_user.id)
    return TagsListResponse(
        tags=[TagSummaryResponse(**item) for item in tag_counts]
    )


@router.get("/calendar", response_model=JournalCalendarResponse)
def get_my_calendar(
    year: int = Query(..., ge=1970, le=2100, description="Calendar year"),
    month: int = Query(..., ge=1, le=12, description="Calendar month (1-12)"),
    tz: Optional[str] = Query(default=None, description="IANA timezone name"),
    tz_offset: Optional[int] = Query(
        default=None, description="Timezone offset in minutes east of UTC"
    ),
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Return daily entry counts and dominant mood for a given local year and month."""
    user_tz = resolve_timezone(tz, tz_offset)
    start_utc, end_utc = local_month_bounds_utc(year, month, user_tz)

    journal_repo = JournalRepository(db)
    rows = journal_repo.get_user_entries_in_range(current_user.id, start_utc, end_utc)

    day_buckets: dict[str, dict[str, Any]] = {}
    for order_idx, (created_at, raw_emoji, word_count) in enumerate(rows):
        local_day = to_local_date(created_at, user_tz)
        if local_day.year != year or local_day.month != month:
            continue

        day_key = local_day.isoformat()
        bucket = day_buckets.get(day_key)
        if bucket is None:
            bucket = {
                "count": 0,
                "word_count": 0,
                "emojis": {"happy": 0, "neutral": 0, "sad": 0},
                "last_seen": {"happy": -1, "neutral": -1, "sad": -1},
            }
            day_buckets[day_key] = bucket

        mood_key = raw_emoji if raw_emoji in VALID_EMOJIS else "happy"
        bucket["count"] += 1
        bucket["word_count"] += word_count
        bucket["emojis"][mood_key] += 1
        bucket["last_seen"][mood_key] = order_idx

    days_response: Dict[str, CalendarDaySummaryResponse] = {}
    for day_key in sorted(day_buckets.keys()):
        bucket = day_buckets[day_key]
        dominant: EmojiLiteral = max(
            VALID_EMOJIS,
            key=lambda mood: (bucket["emojis"][mood], bucket["last_seen"][mood]),
        )
        days_response[day_key] = CalendarDaySummaryResponse(
            count=bucket["count"],
            word_count=bucket["word_count"],
            dominant_emoji=dominant,
            emojis=MoodCountsResponse(**bucket["emojis"]),
        )

    return JournalCalendarResponse(year=year, month=month, days=days_response)


@router.get("/export")
def export_my_entries(
    format: ExportFormatLiteral = Query(
        default="markdown", description="Export format: markdown or json"
    ),
    tz: Optional[str] = Query(default=None, description="IANA timezone name"),
    tz_offset: Optional[int] = Query(
        default=None, description="Timezone offset in minutes east of UTC"
    ),
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Export all journal entries owned by the current user as Markdown or JSON."""
    user_tz = resolve_timezone(tz, tz_offset)
    journal_repo = JournalRepository(db)
    raw_entries = journal_repo.get_user_entries(current_user.id)
    serialized_entries = [
        JournalEntryResponse.model_validate(entry) for entry in raw_entries
    ]

    if format == "json":
        payload = {
            "exported_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "user": {
                "username": current_user.username,
                "email": str(current_user.email),
            },
            "total_entries": len(serialized_entries),
            "entries": [entry.model_dump(mode="json") for entry in serialized_entries],
        }
        return Response(
            content=json.dumps(payload, indent=2, ensure_ascii=False),
            media_type="application/json; charset=utf-8",
            headers={
                "Content-Disposition": 'attachment; filename="word-journaling-export.json"'
            },
        )

    markdown_content = _format_markdown_export(
        user=current_user,
        entries=serialized_entries,
        tzinfo_obj=user_tz,
    )
    return Response(
        content=markdown_content,
        media_type="text/markdown; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="word-journaling-export.md"'
        },
    )


@router.patch("/{entry_id}", response_model=JournalEntryResponse)
def update_entry(
    entry_id: UUID,
    request: JournalEntryUpdateRequest,
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Partially update an existing journal entry owned by the authenticated user."""
    journal_repo = JournalRepository(db)
    entry = journal_repo.get_by_id_for_user(entry_id, current_user.id)
    if not entry:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Journal entry not found.",
        )

    updates: dict[str, Any] = {}
    fields_set = request.model_fields_set

    if "title" in fields_set:
        updates["title"] = normalize_title(request.title)

    if "content" in fields_set:
        if request.content is None:
            raise HTTPException(
                status_code=HTTP_422_STATUS,
                detail="Content cannot be null or empty.",
            )
        entity = JournalEntryEntity(
            user_id=current_user.id,
            content=request.content,
        )
        updates["content"] = request.content
        updates["word_count"] = entity.calculate_word_count

    if "emoji" in fields_set:
        if request.emoji is None:
            raise HTTPException(
                status_code=HTTP_422_STATUS,
                detail="Emoji cannot be null.",
            )
        updates["emoji"] = request.emoji

    if "tags" in fields_set:
        updates["tags"] = normalize_tags(request.tags or [])

    if "weather_condition" in fields_set:
        updates["weather_condition"] = _normalize_weather_condition(
            request.weather_condition
        )

    if "weather_temp_c" in fields_set:
        updates["weather_temp_c"] = request.weather_temp_c

    if any(field in fields_set for field in ("title", "content", "emoji")) or (
        updates and entry.sentiment_score is None
    ):
        next_title = updates["title"] if "title" in updates else entry.title
        next_content = updates["content"] if "content" in updates else entry.content
        next_emoji = updates["emoji"] if "emoji" in updates else entry.emoji
        sentiment_score, sentiment_label = analyze_entry_sentiment(
            title=next_title,
            content=next_content,
            emoji=next_emoji,
        )
        updates["sentiment_score"] = sentiment_score
        updates["sentiment_label"] = sentiment_label

    return journal_repo.update(entry, updates)


@router.delete("/{entry_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_entry(
    entry_id: UUID,
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Delete a journal entry owned by the authenticated user."""
    journal_repo = JournalRepository(db)
    entry = journal_repo.get_by_id_for_user(entry_id, current_user.id)
    if not entry:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Journal entry not found.",
        )

    journal_repo.delete(entry)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
