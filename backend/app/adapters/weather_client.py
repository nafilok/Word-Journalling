from __future__ import annotations

import json
import logging
import threading
import time
import urllib.error
import urllib.request
from typing import Any, Callable, Optional

logger = logging.getLogger(__name__)

OPEN_METEO_FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
MET_NO_COMPACT_URL = "https://api.met.no/weatherapi/locationforecast/2.0/compact"
DEFAULT_WEATHER_TIMEOUT_SECONDS = 7.0
DEFAULT_WEATHER_CACHE_TTL_SECONDS = 600.0
USER_AGENT = "WordJournaling/2.0 (+https://word-journalling.vercel.app)"

_weather_cache_lock = threading.Lock()
_weather_cache: dict[tuple[float, float], tuple[float, dict[str, Any]]] = {}


def clear_weather_cache() -> None:
    """Clear the in-memory weather cache (used in tests)."""
    with _weather_cache_lock:
        _weather_cache.clear()


class WeatherServiceError(Exception):
    """Raised when the upstream weather provider fails, times out, or returns invalid data."""


def map_wmo_weather_code(weather_code: int) -> str:
    """Map a WMO weather interpretation code to a concise human-readable condition."""
    if weather_code == 0:
        return "Clear"
    if weather_code in (1, 2, 3):
        return "Partly Cloudy"
    if weather_code in (45, 48):
        return "Fog"
    if 51 <= weather_code <= 57:
        return "Drizzle"
    if (61 <= weather_code <= 67) or (80 <= weather_code <= 82):
        return "Rain"
    if (71 <= weather_code <= 77) or (85 <= weather_code <= 86):
        return "Snow"
    if 95 <= weather_code <= 99:
        return "Thunderstorm"
    return "Cloudy"


def map_met_no_symbol_code(symbol_code: str) -> tuple[str, int]:
    """Map a MET Norway symbol_code to a human-readable condition and approximate WMO code."""
    code = (symbol_code or "").strip().lower()
    if "thunder" in code:
        return "Thunderstorm", 95
    if "snow" in code or "sleet" in code:
        return "Snow", 71
    if "rain" in code:
        return "Rain", 61
    if "fog" in code:
        return "Fog", 45
    if "clearsky" in code or "fair" in code:
        return "Clear", 0
    if "partlycloudy" in code:
        return "Partly Cloudy", 2
    if "cloudy" in code:
        return "Cloudy", 3
    return "Partly Cloudy", 2


def _default_json_fetcher(url: str, timeout: float) -> dict[str, Any]:
    request = urllib.request.Request(
        url,
        headers={
            "Accept": "application/json",
            "User-Agent": USER_AGENT,
        },
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        raw_body = response.read().decode("utf-8")
    payload = json.loads(raw_body)
    if not isinstance(payload, dict):
        raise ValueError("Unexpected non-object weather JSON response.")
    return payload


def _parse_open_meteo_payload(payload: dict[str, Any]) -> dict[str, Any]:
    current = payload.get("current")
    if isinstance(current, dict):
        raw_temp = current.get("temperature_2m")
        raw_code = current.get("weather_code")
    else:
        # Support legacy Open-Meteo `current_weather` fallback shape
        legacy = payload.get("current_weather")
        if not isinstance(legacy, dict):
            raise TypeError("Missing 'current' weather object.")
        raw_temp = legacy.get("temperature")
        raw_code = legacy.get("weathercode")

    if raw_temp is None or raw_code is None:
        raise ValueError("Incomplete weather metrics.")
    temperature_c = round(float(raw_temp), 1)
    weather_code = int(raw_code)
    return {
        "condition": map_wmo_weather_code(weather_code),
        "temperature_c": temperature_c,
        "weather_code": weather_code,
    }


def _parse_met_no_payload(payload: dict[str, Any]) -> dict[str, Any]:
    timeseries = payload["properties"]["timeseries"]
    if not isinstance(timeseries, list) or not timeseries:
        raise ValueError("Empty MET Norway timeseries.")
    data = timeseries[0]["data"]
    instant_details = data["instant"]["details"]
    raw_temp = instant_details["air_temperature"]
    if raw_temp is None:
        raise ValueError("Missing air_temperature.")

    symbol_code = ""
    for horizon in ("next_1_hours", "next_6_hours", "next_12_hours"):
        block = data.get(horizon)
        if isinstance(block, dict):
            summary = block.get("summary")
            if isinstance(summary, dict) and isinstance(summary.get("symbol_code"), str):
                symbol_code = summary["symbol_code"]
                break

    condition, approx_wmo = map_met_no_symbol_code(symbol_code)
    return {
        "condition": condition,
        "temperature_c": round(float(raw_temp), 1),
        "weather_code": approx_wmo,
    }


class WeatherClient:
    """Resilient weather adapter (Open-Meteo primary, MET Norway fallback, short TTL cache)."""

    def __init__(
        self,
        timeout_seconds: float = DEFAULT_WEATHER_TIMEOUT_SECONDS,
        fetcher: Optional[Callable[[str, float], dict[str, Any]]] = None,
        use_cache: Optional[bool] = None,
        enable_fallback: Optional[bool] = None,
    ) -> None:
        self.timeout_seconds = timeout_seconds
        self._has_custom_fetcher = fetcher is not None
        self._fetcher = fetcher or _default_json_fetcher
        # Disable global cache & secondary provider by default when a custom test fetcher is injected
        self._use_cache = (not self._has_custom_fetcher) if use_cache is None else use_cache
        self._enable_fallback = (
            (not self._has_custom_fetcher) if enable_fallback is None else enable_fallback
        )

    def _fetch_open_meteo(self, lat: float, lon: float) -> dict[str, Any]:
        url = (
            f"{OPEN_METEO_FORECAST_URL}"
            f"?latitude={lat:.4f}&longitude={lon:.4f}"
            "&current=temperature_2m,weather_code&timezone=auto"
        )
        attempts = 1 if self._has_custom_fetcher else 2
        last_exc: Optional[Exception] = None
        for attempt in range(attempts):
            try:
                payload = self._fetcher(url, self.timeout_seconds)
                return _parse_open_meteo_payload(payload)
            except (
                urllib.error.URLError,
                TimeoutError,
                OSError,
                json.JSONDecodeError,
                KeyError,
                TypeError,
                ValueError,
            ) as exc:
                last_exc = exc
                if attempt + 1 < attempts:
                    time.sleep(0.25)
        raise WeatherServiceError(
            "Unable to fetch current weather right now. Please try again later."
        ) from last_exc

    def _fetch_met_no(self, lat: float, lon: float) -> dict[str, Any]:
        url = f"{MET_NO_COMPACT_URL}?lat={lat:.4f}&lon={lon:.4f}"
        try:
            payload = self._fetcher(url, self.timeout_seconds)
            return _parse_met_no_payload(payload)
        except (
            urllib.error.URLError,
            TimeoutError,
            OSError,
            json.JSONDecodeError,
            KeyError,
            TypeError,
            ValueError,
        ) as exc:
            raise WeatherServiceError(
                "Unable to fetch current weather right now. Please try again later."
            ) from exc

    def get_current_weather(self, lat: float, lon: float) -> dict[str, Any]:
        cache_key = (round(lat, 2), round(lon, 2))
        now = time.monotonic()

        if self._use_cache:
            with _weather_cache_lock:
                cached = _weather_cache.get(cache_key)
                if cached is not None and (now - cached[0]) < DEFAULT_WEATHER_CACHE_TTL_SECONDS:
                    return dict(cached[1])

        try:
            result = self._fetch_open_meteo(lat, lon)
        except WeatherServiceError as primary_err:
            if not self._enable_fallback:
                raise
            logger.warning(
                "Primary Open-Meteo weather lookup failed for (%.2f, %.2f); trying MET Norway fallback: %s",
                lat,
                lon,
                primary_err,
            )
            result = self._fetch_met_no(lat, lon)

        if self._use_cache:
            with _weather_cache_lock:
                if len(_weather_cache) > 512:
                    _weather_cache.clear()
                _weather_cache[cache_key] = (now, dict(result))

        return result
