import uuid
from sqlalchemy import Column, DateTime, Float, ForeignKey, Index, Integer, JSON, String, Text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import relationship

from app.adapters.database.session import Base
from app.core.timezones import utc_now_naive


class UserModel(Base):
    """SQLAlchemy model for the 'users' table."""

    __tablename__ = "users"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    username = Column(String(50), unique=True, nullable=False, index=True)
    email = Column(String(100), unique=True, nullable=False, index=True)
    password_hash = Column(String(255), nullable=False)
    token_version = Column(Integer, nullable=False, default=1)
    created_at = Column(DateTime, default=utc_now_naive, nullable=False)

    # 1-to-Many relationships
    entries = relationship(
        "JournalEntryModel", back_populates="user", cascade="all, delete-orphan"
    )
    refresh_tokens = relationship(
        "RefreshTokenModel", back_populates="user", cascade="all, delete-orphan"
    )
    password_reset_tokens = relationship(
        "PasswordResetTokenModel", back_populates="user", cascade="all, delete-orphan"
    )


class JournalEntryModel(Base):
    """SQLAlchemy model for the 'entries' table."""

    __tablename__ = "entries"
    __table_args__ = (
        Index("ix_entries_user_id_created_at", "user_id", "created_at"),
    )

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    title = Column(String(150), nullable=True)
    content = Column(Text, nullable=False)
    emoji = Column(String(20), nullable=True, default="happy")
    tags = Column(JSON, nullable=False, default=list)
    word_count = Column(Integer, nullable=False, default=0)
    sentiment_score = Column(Float, nullable=True)
    sentiment_label = Column(String(20), nullable=True)
    weather_condition = Column(String(50), nullable=True)
    weather_temp_c = Column(Float, nullable=True)
    created_at = Column(DateTime, default=utc_now_naive, nullable=False, index=True)
    updated_at = Column(
        DateTime,
        default=utc_now_naive,
        onupdate=utc_now_naive,
        nullable=False,
    )

    # Back-reference to owning user
    user = relationship("UserModel", back_populates="entries")


class RefreshTokenModel(Base):
    """SQLAlchemy model for persisted hashed refresh tokens supporting rotation & revocation."""

    __tablename__ = "refresh_tokens"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    token_hash = Column(String(64), unique=True, nullable=False, index=True)
    expires_at = Column(DateTime, nullable=False)
    revoked_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=utc_now_naive, nullable=False)

    user = relationship("UserModel", back_populates="refresh_tokens")


class PasswordResetTokenModel(Base):
    """SQLAlchemy model for single-use, time-limited password reset tokens (stored hashed)."""

    __tablename__ = "password_reset_tokens"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    token_hash = Column(String(64), unique=True, nullable=False, index=True)
    expires_at = Column(DateTime, nullable=False)
    used_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=utc_now_naive, nullable=False)

    user = relationship("UserModel", back_populates="password_reset_tokens")
