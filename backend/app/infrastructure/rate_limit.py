from __future__ import annotations

import math
import os
import threading
import time
from collections import deque
from typing import Callable

from fastapi import HTTPException, Request, status

_lock = threading.Lock()
_buckets: dict[tuple[str, str], deque[float]] = {}


def is_rate_limit_enabled() -> bool:
    """Check RATE_LIMIT_ENABLED env flag (defaults to True)."""
    raw = os.getenv("RATE_LIMIT_ENABLED", "true").strip().lower()
    return raw not in {"0", "false", "off", "no"}


def get_client_ip(request: Request) -> str:
    """Extract client IP, preferring the leftmost X-Forwarded-For address when present."""
    forwarded_for = request.headers.get("x-forwarded-for", "")
    if forwarded_for:
        leftmost = forwarded_for.split(",")[0].strip()
        if leftmost:
            return leftmost
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


def reset_rate_limiter() -> None:
    """Clear all in-memory sliding-window buckets (intended for unit tests)."""
    with _lock:
        _buckets.clear()


def check_rate_limit(
    bucket: str,
    client_ip: str,
    max_requests: int,
    window_seconds: int,
) -> None:
    """
    Thread-safe sliding-window rate limiter check.
    Raises HTTP 429 with Retry-After header when the limit is exceeded.
    """
    if not is_rate_limit_enabled():
        return

    now = time.monotonic()
    cutoff = now - window_seconds
    key = (bucket, client_ip)

    with _lock:
        entries = _buckets.get(key)
        if entries is None:
            entries = deque()
            _buckets[key] = entries

        while entries and entries[0] <= cutoff:
            entries.popleft()

        if len(entries) >= max_requests:
            retry_after = max(1, math.ceil(window_seconds - (now - entries[0])))
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=f"Too many requests. Please try again in {retry_after} seconds.",
                headers={"Retry-After": str(retry_after)},
            )

        entries.append(now)


def rate_limit(
    bucket: str,
    max_requests: int,
    window_seconds: int,
) -> Callable[[Request], None]:
    """Create a FastAPI dependency enforcing a sliding-window rate limit."""

    def _dependency(request: Request) -> None:
        client_ip = get_client_ip(request)
        check_rate_limit(
            bucket=bucket,
            client_ip=client_ip,
            max_requests=max_requests,
            window_seconds=window_seconds,
        )

    return _dependency
