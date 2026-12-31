import logging
from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.security import OAuth2PasswordBearer
from pydantic import BaseModel, EmailStr
from sqlalchemy.orm import Session
from typing import Optional
from uuid import UUID

from app.adapters.database.session import get_db
from app.adapters.database.repository import UserRepository
from app.core.security import (
    hash_password,
    verify_password,
    needs_password_rehash,
    create_access_token,
    decode_access_token,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/auth", tags=["Authentication"])

# Skema OAuth2 untuk membaca Bearer Token dari Header HTTP
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/auth/login")


# --- PYDANTIC SCHEMAS (Data Transfer Objects / DTO) ---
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

    class Config:
        from_attributes = True


# --- DEPENDENCY INJECTION UNTUK PROTEKSI ENDPOINT ---
def get_current_user(
    token: str = Depends(oauth2_scheme), 
    db: Session = Depends(get_db)
) -> UserResponse:
    """
    Middleware/Dependency untuk memverifikasi token pada endpoint tertutup.
    """
    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Token tidak valid atau telah kadaluwarsa.",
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
    
    # 1. Normalisasi Data (Sanitasi Spasi & Huruf Kecil pada Email)
    clean_email = request.email.strip().lower()
    clean_username = request.username.strip()
    
    # 2. Validasi Keunikan Email & Username
    if user_repo.get_by_email(clean_email):
        raise HTTPException(status_code=400, detail="Email sudah terdaftar.")
    if user_repo.get_by_username(clean_username):
        raise HTTPException(status_code=400, detail="Username sudah digunakan.")
    
    # 3. Hashing Password sebelum disimpan ke DB
    hashed_pwd = hash_password(request.password)
    new_user = user_repo.create(
        username=clean_username,
        email=clean_email,
        password_hash=hashed_pwd
    )
    return new_user


@router.post("/login", response_model=TokenResponse)
def login(
    request: UserLoginRequest, # <--- PERBAIKAN: Menerima JSON Body dari Frontend Next.js
    db: Session = Depends(get_db)
):
    user_repo = UserRepository(db)
    
    # 1. Normalisasi Email Input
    clean_email = request.email.strip().lower()
    
    # 2. Cari User Berdasarkan Email & salin field yang dibutuhkan sebelum melepas transaksi DB
    user = user_repo.get_by_email(clean_email)
    user_id = user.id if user else None
    stored_password_hash = user.password_hash if user else None

    # Akhiri transaksi baca & kembalikan koneksi ke pool sebelum CPU-bound bcrypt berjalan
    db.rollback()
    
    # 3. Verifikasi Keberadaan User & Kebenaran Password
    if not user_id or not stored_password_hash or not verify_password(request.password, stored_password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Email atau password salah."
        )

    # 4. Progressive rehash (best-effort): turunkan hash legacy >10 rounds ke 10 rounds
    # agar login berikutnya ~4x lebih cepat tanpa pernah menggagalkan login saat ini.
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
    
    # 5. Generate Access Token (Konversi UUID user_id ke string)
    access_token = create_access_token(subject=str(user_id))
    return TokenResponse(access_token=access_token)


@router.get("/me", response_model=UserResponse)
def get_me(current_user: UserResponse = Depends(get_current_user)):
    """Endpoint terproteksi untuk mengecek profil pengguna yang sedang login."""
    return current_user