from __future__ import annotations

import json
import urllib.error
import urllib.request
from typing import Any, Callable, Optional

OPEN_METEO_FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
DEFAULT_WEATHER_TIMEOUT_SECONDS = 3.5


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


def _default_json_fetcher(url: str, timeout: float) -> dict[str, Any]:
    request = urllib.request.Request(
        url,
        headers={
            "Accept": "application/json",
            "User-Agent": "WordJournaling/1.0",
        },
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        raw_body = response.read().decode("utf-8")
    payload = json.loads(raw_body)
    if not isinstance(payload, dict):
        raise ValueError("Unexpected non-object weather JSON response.")
    return payload


class WeatherClient:
    """Lightweight Open-Meteo adapter using Python stdlib urllib with strict timeout."""

    def __init__(
        self,
        timeout_seconds: float = DEFAULT_WEATHER_TIMEOUT_SECONDS,
        fetcher: Optional[Callable[[str, float], dict[str, Any]]] = None,
    ) -> None:
        self.timeout_seconds = timeout_seconds
        self._fetcher = fetcher or _default_json_fetcher

    def get_current_weather(self, lat: float, lon: float) -> dict[str, Any]:
        url = (
            f"{OPEN_METEO_FORECAST_URL}"
            f"?latitude={lat:.4f}&longitude={lon:.4f}"
            "&current=temperature_2m,weather_code&timezone=auto"
        )
        try:
            payload = self._fetcher(url, self.timeout_seconds)
        except WeatherServiceError:
            raise
        except (
            urllib.error.URLError,
            TimeoutError,
            OSError,
            json.JSONDecodeError,
            ValueError,
        ) as exc:
            raise WeatherServiceError(
                "Unable to fetch current weather right now. Please try again later."
            ) from exc

        try:
            current = payload["current"]
            if not isinstance(current, dict):
                raise TypeError("Missing 'current' weather object.")
            raw_temp = current["temperature_2m"]
            raw_code = current["weather_code"]
            if raw_temp is None or raw_code is None:
                raise ValueError("Incomplete weather metrics.")
            temperature_c = round(float(raw_temp), 1)
            weather_code = int(raw_code)
        except (KeyError, TypeError, ValueError) as exc:
            raise WeatherServiceError(
                "Weather service returned an unexpected response."
            ) from exc

        return {
            "condition": map_wmo_weather_code(weather_code),
            "temperature_c": temperature_c,
            "weather_code": weather_code,
        }
