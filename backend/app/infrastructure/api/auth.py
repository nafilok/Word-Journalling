import logging
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.security import OAuth2PasswordBearer
from pydantic import BaseModel, ConfigDict, EmailStr
from sqlalchemy.orm import Session

from app.adapters.database.repository import UserRepository
from app.adapters.database.session import get_db
from app.core.security import (
    create_access_token,
    decode_access_token,
    hash_password,
    needs_password_rehash,
    verify_password,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/auth", tags=["Authentication"])

# OAuth2 scheme for reading Bearer tokens from the Authorization header
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/auth/login")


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

    model_config = ConfigDict(from_attributes=True)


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
    if user_repo.get_by_username(clean_username):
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
