from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.adapters.database.repository import JournalRepository
from app.adapters.database.session import get_db
from app.adapters.weather_client import WeatherClient, WeatherServiceError
from app.core.nlp import PRESET_PERIOD_DAYS, build_wellbeing_analytics
from app.core.timezones import local_date_bounds_utc, resolve_timezone, to_local_date
from app.infrastructure.api.auth import UserResponse, get_current_user

router = APIRouter(prefix="/api", tags=["Analytics & Weather"])

PeriodLiteral = Literal["week", "month", "6months", "year", "custom"]
MAX_CUSTOM_RANGE_DAYS = 731
TrendDirectionLiteral = Literal["improving", "steady", "declining", "insufficient_data"]
WellbeingLabelLiteral = Literal[
    "Thriving", "Balanced", "Reflective", "Needs Care", "No Data Yet"
]
WellbeingToneLiteral = Literal["positive", "neutral", "caution", "empty"]
EmojiLiteral = Literal["happy", "neutral", "sad"]
TimeWindowLiteral = Literal["morning", "afternoon", "evening", "night"]


# --- PYDANTIC SCHEMAS (DTOs) ---
class WellbeingStateResponse(BaseModel):
    label: WellbeingLabelLiteral
    tone: WellbeingToneLiteral
    summary: str


class MoodDistributionResponse(BaseModel):
    happy: int
    neutral: int
    sad: int


class SentimentDistributionResponse(BaseModel):
    positive: int
    neutral: int
    negative: int


class DailySeriesItemResponse(BaseModel):
    date: str
    entry_count: int
    word_count: int
    avg_sentiment: Optional[float] = None
    dominant_emoji: Optional[EmojiLiteral] = None


class WritingTimeBreakdownResponse(BaseModel):
    morning: int
    afternoon: int
    evening: int
    night: int
    peak_window: Optional[TimeWindowLiteral] = None


class KeywordCountResponse(BaseModel):
    word: str
    count: int


class TagCountResponse(BaseModel):
    name: str
    count: int


class WeatherCorrelationResponse(BaseModel):
    condition: str
    entry_count: int
    avg_sentiment: float
    dominant_emoji: EmojiLiteral


class WellbeingAnalyticsResponse(BaseModel):
    period: PeriodLiteral
    days: int
    start_date: str
    end_date: str
    total_entries: int
    active_days: int
    total_words: int
    avg_words_per_entry: float
    avg_sentiment: float
    previous_avg_sentiment: Optional[float] = None
    sentiment_delta: Optional[float] = None
    trend_direction: TrendDirectionLiteral
    wellbeing_state: WellbeingStateResponse
    mood_distribution: MoodDistributionResponse
    sentiment_distribution: SentimentDistributionResponse
    daily_series: List[DailySeriesItemResponse]
    writing_time_breakdown: WritingTimeBreakdownResponse
    top_keywords: List[KeywordCountResponse]
    top_tags: List[TagCountResponse]
    weather_correlations: List[WeatherCorrelationResponse]
    insights: List[str]


class WeatherCurrentResponse(BaseModel):
    condition: str
    temperature_c: float
    weather_code: int


def get_weather_client() -> WeatherClient:
    """Dependency factory for WeatherClient (easily overridable in tests)."""
    return WeatherClient()


# --- ENDPOINTS ---
@router.get("/analytics/summary", response_model=WellbeingAnalyticsResponse)
def get_wellbeing_analytics_summary(
    period: PeriodLiteral = Query(
        default="week",
        description="Analysis window: week (7d), month (30d), 6months (180d), year (365d), or custom",
    ),
    start_date: Optional[str] = Query(
        default=None, description="Custom range start date (YYYY-MM-DD), required when period=custom"
    ),
    end_date: Optional[str] = Query(
        default=None, description="Custom range end date (YYYY-MM-DD), required when period=custom"
    ),
    tz: Optional[str] = Query(default=None, description="IANA timezone name"),
    tz_offset: Optional[int] = Query(
        default=None, description="Timezone offset in minutes east of UTC"
    ),
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Compute NLP & wellbeing analytics for preset or custom date windows."""
    user_tz = resolve_timezone(tz, tz_offset)
    now_utc = datetime.now(timezone.utc)
    today_local = to_local_date(now_utc, user_tz)

    custom_start: Optional[date] = None
    custom_end: Optional[date] = None

    if period == "custom":
        if not start_date or not end_date:
            raise HTTPException(
                status_code=422,
                detail="Both start_date and end_date (YYYY-MM-DD) are required for custom range analytics.",
            )
        try:
            custom_start = date.fromisoformat(start_date.strip())
            custom_end = date.fromisoformat(end_date.strip())
        except ValueError as exc:
            raise HTTPException(
                status_code=422,
                detail="Invalid date format. Please use YYYY-MM-DD for start_date and end_date.",
            ) from exc

        if custom_start > custom_end:
            raise HTTPException(
                status_code=422,
                detail="Start date must be on or before end date.",
            )

        days = (custom_end - custom_start).days + 1
        if days > MAX_CUSTOM_RANGE_DAYS:
            raise HTTPException(
                status_code=422,
                detail=f"Custom range cannot exceed {MAX_CUSTOM_RANGE_DAYS} days.",
            )

        prev_start_local = custom_start - timedelta(days=days)
        query_end_local = custom_end
    else:
        days, _ = PRESET_PERIOD_DAYS[period]
        prev_start_local = today_local - timedelta(days=(days * 2) - 1)
        query_end_local = today_local

    # Fetch both the previous and current equal-length local windows in one indexed query
    start_utc, _ = local_date_bounds_utc(prev_start_local.isoformat(), user_tz)
    _, end_utc = local_date_bounds_utc(query_end_local.isoformat(), user_tz)

    journal_repo = JournalRepository(db)
    entries = journal_repo.get_user_entries_full_in_range(
        user_id=current_user.id,
        start_utc=start_utc,
        end_utc=end_utc,
    )

    summary = build_wellbeing_analytics(
        entries=entries,
        period=period,
        tzinfo=user_tz,
        reference_dt=now_utc,
        start_date=custom_start,
        end_date=custom_end,
    )
    return WellbeingAnalyticsResponse(**summary)


@router.get("/weather/current", response_model=WeatherCurrentResponse)
def get_current_weather(
    lat: float = Query(..., ge=-90.0, le=90.0, description="Latitude (-90..90)"),
    lon: float = Query(..., ge=-180.0, le=180.0, description="Longitude (-180..180)"),
    _current_user: UserResponse = Depends(get_current_user),
    weather_client: WeatherClient = Depends(get_weather_client),
):
    """Fetch current weather condition and temperature from Open-Meteo."""
    try:
        weather = weather_client.get_current_weather(lat=lat, lon=lon)
    except WeatherServiceError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc

    return WeatherCurrentResponse(**weather)
