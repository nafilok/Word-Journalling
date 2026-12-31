import os
from datetime import datetime, timedelta, timezone
from typing import Optional, Any
from passlib.context import CryptContext
from passlib.exc import UnknownHashError
from jose import jwt, JWTError
from dotenv import load_dotenv

load_dotenv()

# Konfigurasi Kriptografi dari Environment Variables
SECRET_KEY = os.getenv("JWT_SECRET_KEY", "SUPER_SECRET_KEY_HARUS_DIGANTI_DI_PRODUCTION_123456789")
ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_MINUTES = 60 * 24  # Token berlaku selama 24 Jam
BCRYPT_ROUNDS = 10

# Konfigurasi Hashing menggunakan Bcrypt (cost 10 untuk performa optimal di CPU terbatas;
# hash legacy cost 12 tetap dapat diverifikasi dan akan direhash progresif saat login)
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
    """Memvalidasi apakah plain-text password cocok dengan hash di database."""
    if not plain_password or not hashed_password:
        return False
    try:
        return pwd_context.verify(plain_password, hashed_password)
    except (UnknownHashError, ValueError, TypeError):
        return False


def needs_password_rehash(hashed_password: str) -> bool:
    """Menentukan apakah hash password perlu diperbarui ke konfigurasi rounds saat ini."""
    if not hashed_password:
        return False
    try:
        return pwd_context.needs_update(hashed_password)
    except (UnknownHashError, ValueError, TypeError):
        return False


def create_access_token(subject: Any, expires_delta: Optional[timedelta] = None) -> str:
    """Membangkitkan JSON Web Token (JWT) secara digital."""
    now = datetime.now(timezone.utc)
    if expires_delta:
        expire = now + expires_delta
    else:
        expire = now + timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)
    
    # Payload menyimpan klaim identitas (sub = subject / user_id)
    to_encode = {"exp": expire, "sub": str(subject)}
    encoded_jwt = jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)
    return encoded_jwt


def decode_access_token(token: str) -> Optional[dict]:
    """Mendekode dan memvalidasi integritas digital JWT."""
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        return payload
    except JWTError:
        return None