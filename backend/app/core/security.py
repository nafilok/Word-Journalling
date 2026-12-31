from __future__ import annotations

import hashlib
import os
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from dotenv import load_dotenv
from jose import JWTError, jwt
from passlib.context import CryptContext
from passlib.exc import UnknownHashError

load_dotenv()


def _read_positive_int_env(name: str, default: int) -> int:
    raw = os.getenv(name)
    if raw is None:
        return default
    try:
        value = int(raw.strip())
        return value if value > 0 else default
    except ValueError:
        return default


# Cryptographic configuration from environment variables
SECRET_KEY = os.getenv(
    "JWT_SECRET_KEY",
    "SUPER_SECRET_KEY_HARUS_DIGANTI_DI_PRODUCTION_123456789",
)
ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_MINUTES = _read_positive_int_env("ACCESS_TOKEN_EXPIRE_MINUTES", 60)
REFRESH_TOKEN_EXPIRE_DAYS = _read_positive_int_env("REFRESH_TOKEN_EXPIRE_DAYS", 14)
PASSWORD_RESET_TOKEN_EXPIRE_MINUTES = _read_positive_int_env(
    "PASSWORD_RESET_TOKEN_EXPIRE_MINUTES", 30
)
BCRYPT_ROUNDS = 10

# Bcrypt password hashing (cost 10 balances security & latency on constrained CPUs;
# legacy cost-12 hashes remain verifiable and are progressively rehashed on login).
pwd_context = CryptContext(
    schemes=["bcrypt"],
    bcrypt__rounds=BCRYPT_ROUNDS,
    deprecated="auto",
)


def hash_password(password: str) -> str:
    """Hash a plain-text password with bcrypt (10 rounds)."""
    return pwd_context.hash(password)


get_password_hash = hash_password


def verify_password(plain_password: str, hashed_password: str) -> bool:
    """Verify a plain-text password against a stored bcrypt hash."""
    if not plain_password or not hashed_password:
        return False
    try:
        return pwd_context.verify(plain_password, hashed_password)
    except (UnknownHashError, ValueError, TypeError):
        return False


def needs_password_rehash(hashed_password: str) -> bool:
    """Determine whether a stored password hash should be updated to current rounds."""
    if not hashed_password:
        return False
    try:
        return pwd_context.needs_update(hashed_password)
    except (UnknownHashError, ValueError, TypeError):
        return False


def generate_opaque_token() -> str:
    """Generate a cryptographically secure URL-safe opaque token."""
    return secrets.token_urlsafe(32)


def hash_opaque_token(token: str) -> str:
    """Compute a hex SHA-256 digest of an opaque token for safe DB storage."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def create_access_token(
    subject: Any,
    expires_delta: Optional[timedelta] = None,
    token_version: Optional[int] = None,
) -> str:
    """Create a signed JWT access token embedding subject, token type, and optional token_version."""
    now = datetime.now(timezone.utc)
    if expires_delta:
        expire = now + expires_delta
    else:
        expire = now + timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)

    to_encode: dict[str, Any] = {
        "exp": expire,
        "sub": str(subject),
        "type": "access",
    }
    if token_version is not None:
        to_encode["tv"] = int(token_version)

    return jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)


def decode_access_token(token: str) -> Optional[dict]:
    """Decode and validate JWT signature and expiration."""
    try:
        return jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
    except JWTError:
        return None
