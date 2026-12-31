from __future__ import annotations

import logging
import os
import re
import smtplib
from datetime import datetime, timedelta
from email.message import EmailMessage
from typing import Any, Optional
from uuid import UUID

from fastapi import APIRouter, Body, Depends, HTTPException, Request, Response, status
from fastapi.responses import JSONResponse
from fastapi.security import OAuth2PasswordBearer
from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.adapters.database.repository import (
    PasswordResetTokenRepository,
    RefreshTokenRepository,
    UserRepository,
)
from app.adapters.database.session import get_db
from app.core import security
from app.core.security import (
    create_access_token,
    decode_access_token,
    generate_opaque_token,
    get_password_hash,
    hash_opaque_token,
    hash_password,
    needs_password_rehash,
    verify_password,
)
from app.core.timezones import ensure_utc, utc_now_naive
from app.infrastructure.rate_limit import rate_limit

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/auth", tags=["Authentication"])

# OAuth2 scheme for reading Bearer tokens from the Authorization header
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/auth/login")

USERNAME_PATTERN = re.compile(r"^[A-Za-z0-9_.-]+$")
REFRESH_COOKIE_NAME = "wj_refresh_token"
REFRESH_COOKIE_PATH = "/api/auth"

# Rate-limiting dependencies
_login_rate_limit = rate_limit("login", max_requests=10, window_seconds=60)
_register_rate_limit = rate_limit("register", max_requests=5, window_seconds=60)
_forgot_password_rate_limit = rate_limit("forgot_password", max_requests=5, window_seconds=300)
_reset_password_rate_limit = rate_limit("reset_password", max_requests=5, window_seconds=300)
_refresh_rate_limit = rate_limit("refresh", max_requests=30, window_seconds=60)


def _is_https_request(request: Request) -> bool:
    forwarded_proto = request.headers.get("x-forwarded-proto", "")
    if forwarded_proto:
        first_proto = forwarded_proto.split(",")[0].strip().lower()
        return first_proto == "https"
    return request.url.scheme.lower() == "https"


def _set_refresh_cookie(
    response: Response,
    request: Request,
    raw_refresh_token: str,
) -> None:
    is_https = _is_https_request(request)
    max_age = security.REFRESH_TOKEN_EXPIRE_DAYS * 24 * 60 * 60
    response.set_cookie(
        key=REFRESH_COOKIE_NAME,
        value=raw_refresh_token,
        httponly=True,
        path=REFRESH_COOKIE_PATH,
        secure=is_https,
        samesite="none" if is_https else "lax",
        max_age=max_age,
    )


def _clear_refresh_cookie(response: Response, request: Request) -> None:
    is_https = _is_https_request(request)
    response.delete_cookie(
        key=REFRESH_COOKIE_NAME,
        path=REFRESH_COOKIE_PATH,
        httponly=True,
        secure=is_https,
        samesite="none" if is_https else "lax",
    )


def _is_dev_reset_token_enabled() -> bool:
    raw = os.getenv("ENABLE_DEV_RESET_TOKEN", "false").strip().lower()
    return raw in {"1", "true", "yes"}


def _send_reset_email_if_configured(recipient_email: str, raw_token: str) -> None:
    smtp_host = os.getenv("SMTP_HOST", "").strip()
    if not smtp_host:
        return

    try:
        smtp_port = int(os.getenv("SMTP_PORT", "587").strip() or "587")
    except ValueError:
        smtp_port = 587

    smtp_user = os.getenv("SMTP_USERNAME", "").strip()
    smtp_password = os.getenv("SMTP_PASSWORD", "")
    smtp_from = os.getenv(
        "SMTP_FROM", smtp_user or "no-reply@wordjournaling.local"
    ).strip()
    use_tls = os.getenv("SMTP_USE_TLS", "true").strip().lower() not in {
        "0",
        "false",
        "off",
        "no",
    }
    frontend_url = os.getenv("FRONTEND_URL", "http://localhost:3000").strip().rstrip("/")
    reset_link = f"{frontend_url}/reset-password?token={raw_token}"

    msg = EmailMessage()
    msg["Subject"] = "Reset your Word Journaling password"
    msg["From"] = smtp_from
    msg["To"] = recipient_email
    msg.set_content(
        "You requested a password reset for your Word Journaling account.\n\n"
        f"Reset link (valid for {security.PASSWORD_RESET_TOKEN_EXPIRE_MINUTES} minutes):\n"
        f"{reset_link}\n\n"
        f"Or enter this reset token manually:\n{raw_token}\n\n"
        "If you did not request this, you can safely ignore this email."
    )

    try:
        with smtplib.SMTP(smtp_host, smtp_port, timeout=5) as server:
            if use_tls:
                server.starttls()
            if smtp_user:
                server.login(smtp_user, smtp_password)
            server.send_message(msg)
    except Exception:
        logger.warning("Failed to deliver password reset email via SMTP", exc_info=True)


def _issue_session_tokens(
    db: Session,
    user_id: UUID,
    token_version: int,
    http_request: Request,
    response: Response,
) -> dict[str, Any]:
    expires_minutes = security.ACCESS_TOKEN_EXPIRE_MINUTES
    expires_in = expires_minutes * 60
    access_token = create_access_token(
        subject=str(user_id),
        expires_delta=timedelta(minutes=expires_minutes),
        token_version=token_version,
    )
    raw_refresh = generate_opaque_token()
    refresh_hash = hash_opaque_token(raw_refresh)
    refresh_expires_at = utc_now_naive() + timedelta(
        days=security.REFRESH_TOKEN_EXPIRE_DAYS
    )

    refresh_repo = RefreshTokenRepository(db)
    refresh_repo.create(
        user_id=user_id,
        token_hash=refresh_hash,
        expires_at=refresh_expires_at,
    )
    _set_refresh_cookie(response, http_request, raw_refresh)
    return {
        "access_token": access_token,
        "refresh_token": raw_refresh,
        "token_type": "bearer",
        "expires_in": expires_in,
    }


# --- PYDANTIC SCHEMAS (DTOs) ---
class UserRegisterRequest(BaseModel):
    username: str
    email: EmailStr
    password: str


class UserLoginRequest(BaseModel):
    email: EmailStr
    password: str


class TokenResponse(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"
    expires_in: int


class RefreshTokenRequest(BaseModel):
    refresh_token: Optional[str] = None


class LogoutRequest(BaseModel):
    refresh_token: Optional[str] = None


class UserResponse(BaseModel):
    id: UUID
    username: str
    email: EmailStr
    created_at: Optional[datetime] = None

    model_config = ConfigDict(from_attributes=True)

    @field_validator("created_at", mode="after")
    @classmethod
    def _ensure_utc_created_at(cls, value: Optional[datetime]) -> Optional[datetime]:
        if value is None:
            return None
        return ensure_utc(value)


class UserProfileUpdateRequest(BaseModel):
    username: str = Field(..., min_length=3, max_length=50)

    @field_validator("username", mode="before")
    @classmethod
    def _strip_username(cls, value: Any) -> Any:
        if isinstance(value, str):
            return value.strip()
        return value

    @field_validator("username", mode="after")
    @classmethod
    def _validate_username_chars(cls, value: str) -> str:
        if not USERNAME_PATTERN.match(value):
            raise ValueError(
                "Username may only contain letters, numbers, underscores, hyphens, and periods."
            )
        return value


class ChangePasswordRequest(BaseModel):
    current_password: str = Field(..., min_length=1, max_length=128)
    new_password: str = Field(..., min_length=6, max_length=128)


class ChangePasswordResponse(BaseModel):
    message: str
    access_token: str
    refresh_token: str
    token_type: str = "bearer"
    expires_in: int


class ForgotPasswordRequest(BaseModel):
    email: EmailStr


class ForgotPasswordResponse(BaseModel):
    message: str
    dev_reset_token: Optional[str] = None


class ResetPasswordRequest(BaseModel):
    token: str = Field(..., min_length=1, max_length=256)
    new_password: str = Field(..., min_length=6, max_length=128)


class MessageResponse(BaseModel):
    message: str


# --- AUTHENTICATION DEPENDENCY ---
def get_current_user(
    token: str = Depends(oauth2_scheme),
    db: Session = Depends(get_db),
) -> UserResponse:
    """Verify the Bearer JWT (signature, type, token_version) and return the user."""
    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Invalid or expired authentication token.",
        headers={"WWW-Authenticate": "Bearer"},
    )

    payload = decode_access_token(token)
    if not payload:
        raise credentials_exception

    if payload.get("type") != "access":
        raise credentials_exception

    user_id = payload.get("sub")
    if not user_id or not isinstance(user_id, str):
        raise credentials_exception

    try:
        parsed_user_id = UUID(user_id)
    except ValueError:
        raise credentials_exception

    user_repo = UserRepository(db)
    user = user_repo.get_by_id(parsed_user_id)
    if not user:
        raise credentials_exception

    token_version_claim = payload.get("tv")
    if token_version_claim is not None:
        user_token_version = int(getattr(user, "token_version", 1) or 1)
        if token_version_claim != user_token_version:
            raise credentials_exception

    return UserResponse.model_validate(user)


# --- ENDPOINTS ---
@router.post(
    "/register",
    response_model=UserResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(_register_rate_limit)],
)
def register(request: UserRegisterRequest, db: Session = Depends(get_db)):
    user_repo = UserRepository(db)

    clean_email = request.email.strip().lower()
    clean_username = request.username.strip()

    if user_repo.get_by_email(clean_email):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Email is already registered.",
        )
    if user_repo.get_by_username_ci(clean_username):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Username is already taken.",
        )

    hashed_pwd = hash_password(request.password)
    new_user = user_repo.create(
        username=clean_username,
        email=clean_email,
        password_hash=hashed_pwd,
    )
    return new_user


@router.post(
    "/login",
    response_model=TokenResponse,
    dependencies=[Depends(_login_rate_limit)],
)
def login(
    request: UserLoginRequest,
    http_request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    user_repo = UserRepository(db)

    clean_email = request.email.strip().lower()

    # Copy fields needed before releasing the DB connection back to the pool
    user = user_repo.get_by_email(clean_email)
    user_id = user.id if user else None
    stored_password_hash = user.password_hash if user else None
    user_token_version = int(getattr(user, "token_version", 1) or 1) if user else 1

    # End read transaction before CPU-bound bcrypt runs
    db.rollback()

    if (
        not user_id
        or not stored_password_hash
        or not verify_password(request.password, stored_password_hash)
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password.",
        )

    # Best-effort progressive rehash: downgrade legacy >10-round hashes to 10 rounds
    # so subsequent logins are faster without ever failing the current login.
    if needs_password_rehash(stored_password_hash):
        try:
            upgraded_hash = hash_password(request.password)
            user_repo.update_password_hash(user_id, upgraded_hash)
        except Exception:
            try:
                db.rollback()
            except Exception:
                pass
            logger.warning(
                "Progressive password rehash skipped due to database error for user %s",
                user_id,
                exc_info=True,
            )

    tokens = _issue_session_tokens(
        db=db,
        user_id=user_id,
        token_version=user_token_version,
        http_request=http_request,
        response=response,
    )
    return TokenResponse(**tokens)


@router.post(
    "/refresh",
    response_model=TokenResponse,
    dependencies=[Depends(_refresh_rate_limit)],
)
def refresh_session(
    http_request: Request,
    response: Response,
    body: Optional[RefreshTokenRequest] = Body(default=None),
    db: Session = Depends(get_db),
):
    """Rotate a valid refresh token (from body or HttpOnly cookie) and issue new tokens."""
    body_token = body.refresh_token.strip() if body and body.refresh_token else None
    cookie_token = http_request.cookies.get(REFRESH_COOKIE_NAME)
    raw_token = body_token or (cookie_token.strip() if cookie_token else None)

    def _unauthorized(detail: str) -> JSONResponse:
        err = JSONResponse(
            status_code=status.HTTP_401_UNAUTHORIZED,
            content={"detail": detail},
            headers={"WWW-Authenticate": "Bearer"},
        )
        _clear_refresh_cookie(err, http_request)
        return err

    if not raw_token:
        return _unauthorized("Refresh token is required.")

    refresh_repo = RefreshTokenRepository(db)
    token_hash = hash_opaque_token(raw_token)
    record = refresh_repo.get_by_token_hash(token_hash)

    if record is None:
        return _unauthorized("Invalid or expired refresh token.")

    # Reuse / replay detection: revoked token re-presented -> revoke entire family for user
    if record.revoked_at is not None:
        refresh_repo.revoke_all_for_user(record.user_id)
        logger.warning(
            "Refresh token reuse detected for user %s; revoked all active sessions.",
            record.user_id,
        )
        return _unauthorized("Refresh token has been revoked. Please sign in again.")

    if record.expires_at <= utc_now_naive():
        refresh_repo.revoke_token(record)
        return _unauthorized("Refresh token has expired. Please sign in again.")

    user_repo = UserRepository(db)
    user = user_repo.get_by_id(record.user_id)
    if not user:
        refresh_repo.revoke_token(record)
        return _unauthorized("Invalid or expired refresh token.")

    # Rotate: revoke consumed token, then issue a fresh access + refresh pair
    refresh_repo.revoke_token(record)
    user_token_version = int(getattr(user, "token_version", 1) or 1)
    tokens = _issue_session_tokens(
        db=db,
        user_id=user.id,
        token_version=user_token_version,
        http_request=http_request,
        response=response,
    )
    return TokenResponse(**tokens)


@router.post("/logout", response_model=MessageResponse)
def logout(
    http_request: Request,
    response: Response,
    body: Optional[LogoutRequest] = Body(default=None),
    db: Session = Depends(get_db),
):
    """Idempotently revoke the presented refresh token(s) and clear the session cookie."""
    candidates: list[str] = []
    if body and body.refresh_token and body.refresh_token.strip():
        candidates.append(body.refresh_token.strip())
    cookie_token = http_request.cookies.get(REFRESH_COOKIE_NAME)
    if cookie_token and cookie_token.strip():
        candidates.append(cookie_token.strip())

    if candidates:
        refresh_repo = RefreshTokenRepository(db)
        seen_hashes: set[str] = set()
        for raw_token in candidates:
            token_hash = hash_opaque_token(raw_token)
            if token_hash in seen_hashes:
                continue
            seen_hashes.add(token_hash)
            record = refresh_repo.get_by_token_hash(token_hash)
            if record is not None and record.revoked_at is None:
                refresh_repo.revoke_token(record)

    _clear_refresh_cookie(response, http_request)
    return MessageResponse(message="Signed out successfully.")


@router.get("/me", response_model=UserResponse)
def get_me(current_user: UserResponse = Depends(get_current_user)):
    """Return the currently authenticated user's profile."""
    return current_user


@router.patch("/me", response_model=UserResponse)
def update_me(
    request: UserProfileUpdateRequest,
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Update the authenticated user's username."""
    new_username = request.username
    if new_username == current_user.username:
        return current_user

    user_repo = UserRepository(db)
    existing = user_repo.get_by_username_ci(new_username)
    if existing is not None and existing.id != current_user.id:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Username is already taken.",
        )

    try:
        updated_user = user_repo.update_username(current_user.id, new_username)
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Username is already taken.",
        )

    if updated_user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired authentication token.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    return UserResponse.model_validate(updated_user)


@router.post("/change-password", response_model=ChangePasswordResponse)
def change_password(
    request: ChangePasswordRequest,
    http_request: Request,
    response: Response,
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Verify current password, update hash, bump token_version & revoke prior
    refresh tokens, and issue fresh tokens so the current session stays active.
    """
    if request.current_password == request.new_password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="New password must be different from your current password.",
        )

    user_repo = UserRepository(db)
    user = user_repo.get_by_id(current_user.id)
    stored_password_hash = user.password_hash if user else None

    # Release the DB transaction before running CPU-bound bcrypt verification/hashing
    db.rollback()

    if not stored_password_hash or not verify_password(
        request.current_password, stored_password_hash
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Current password is incorrect.",
        )

    new_password_hash = get_password_hash(request.new_password)
    user_repo.update_password_hash(current_user.id, new_password_hash)
    new_token_version = user_repo.increment_token_version(current_user.id)

    refresh_repo = RefreshTokenRepository(db)
    refresh_repo.revoke_all_for_user(current_user.id)

    tokens = _issue_session_tokens(
        db=db,
        user_id=current_user.id,
        token_version=new_token_version,
        http_request=http_request,
        response=response,
    )
    return ChangePasswordResponse(
        message="Password updated successfully.",
        **tokens,
    )


@router.post(
    "/forgot-password",
    response_model=ForgotPasswordResponse,
    response_model_exclude_none=True,
    dependencies=[Depends(_forgot_password_rate_limit)],
)
def forgot_password(
    request: ForgotPasswordRequest,
    db: Session = Depends(get_db),
):
    """
    Initiate password recovery without disclosing whether an account exists.
    Never returns reset tokens unless ENABLE_DEV_RESET_TOKEN is explicitly truthy.
    """
    generic_message = (
        "If an account with that email exists, password reset instructions have been prepared."
    )
    clean_email = request.email.strip().lower()
    user_repo = UserRepository(db)
    user = user_repo.get_by_email(clean_email)

    if not user:
        return ForgotPasswordResponse(message=generic_message)

    raw_token = generate_opaque_token()
    token_hash = hash_opaque_token(raw_token)
    expires_at = utc_now_naive() + timedelta(
        minutes=security.PASSWORD_RESET_TOKEN_EXPIRE_MINUTES
    )

    reset_repo = PasswordResetTokenRepository(db)
    reset_repo.create(
        user_id=user.id,
        token_hash=token_hash,
        expires_at=expires_at,
    )

    _send_reset_email_if_configured(clean_email, raw_token)

    dev_token = raw_token if _is_dev_reset_token_enabled() else None
    return ForgotPasswordResponse(message=generic_message, dev_reset_token=dev_token)


@router.post(
    "/reset-password",
    response_model=MessageResponse,
    dependencies=[Depends(_reset_password_rate_limit)],
)
def reset_password(
    request: ResetPasswordRequest,
    http_request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    """Reset a user's password using a single-use, unexpired reset token."""
    raw_token = request.token.strip()
    token_hash = hash_opaque_token(raw_token)

    reset_repo = PasswordResetTokenRepository(db)
    record = reset_repo.get_by_token_hash(token_hash)

    invalid_exc = HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST,
        detail="Invalid or expired password reset token.",
    )

    if (
        record is None
        or record.used_at is not None
        or record.expires_at <= utc_now_naive()
    ):
        raise invalid_exc

    target_user_id = record.user_id

    # Release DB transaction before CPU-bound bcrypt hashing
    db.rollback()

    new_password_hash = get_password_hash(request.new_password)

    # Re-verify token is still unused before committing password change
    fresh_record = reset_repo.get_by_token_hash(token_hash)
    if (
        fresh_record is None
        or fresh_record.used_at is not None
        or fresh_record.expires_at <= utc_now_naive()
    ):
        raise invalid_exc

    user_repo = UserRepository(db)
    user_repo.update_password_hash(target_user_id, new_password_hash)
    user_repo.increment_token_version(target_user_id)

    reset_repo.mark_used(fresh_record)
    reset_repo.invalidate_unused_for_user(target_user_id)

    refresh_repo = RefreshTokenRepository(db)
    refresh_repo.revoke_all_for_user(target_user_id)

    _clear_refresh_cookie(response, http_request)
    return MessageResponse(
        message="Password has been reset successfully. You can now sign in."
    )
