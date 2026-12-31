from __future__ import annotations

import logging
import re
from datetime import datetime
from typing import Any, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.security import OAuth2PasswordBearer
from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.adapters.database.repository import UserRepository
from app.adapters.database.session import get_db
from app.core.security import (
    create_access_token,
    decode_access_token,
    get_password_hash,
    hash_password,
    needs_password_rehash,
    verify_password,
)
from app.core.timezones import ensure_utc

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/auth", tags=["Authentication"])

# OAuth2 scheme for reading Bearer tokens from the Authorization header
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/auth/login")

USERNAME_PATTERN = re.compile(r"^[A-Za-z0-9_.-]+$")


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
    token_type: str = "bearer"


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


class MessageResponse(BaseModel):
    message: str


# --- AUTHENTICATION DEPENDENCY ---
def get_current_user(
    token: str = Depends(oauth2_scheme),
    db: Session = Depends(get_db),
) -> UserResponse:
    """Verify the Bearer JWT and return the authenticated user."""
    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Invalid or expired authentication token.",
        headers={"WWW-Authenticate": "Bearer"},
    )

    payload = decode_access_token(token)
    if not payload:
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
    return UserResponse.model_validate(user)


# --- ENDPOINTS ---
@router.post("/register", response_model=UserResponse, status_code=status.HTTP_201_CREATED)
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


@router.post("/login", response_model=TokenResponse)
def login(
    request: UserLoginRequest,
    db: Session = Depends(get_db),
):
    user_repo = UserRepository(db)

    clean_email = request.email.strip().lower()

    # Copy fields needed before releasing the DB connection back to the pool
    user = user_repo.get_by_email(clean_email)
    user_id = user.id if user else None
    stored_password_hash = user.password_hash if user else None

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

    access_token = create_access_token(subject=str(user_id))
    return TokenResponse(access_token=access_token)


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


@router.post("/change-password", response_model=MessageResponse)
def change_password(
    request: ChangePasswordRequest,
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Verify the current password and update it to a new password."""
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
    return MessageResponse(message="Password updated successfully.")
