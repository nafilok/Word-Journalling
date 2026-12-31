# Word Journaling (v2)

An end-to-end, privacy-first daily journaling and wellbeing analytics application built with **Clean Architecture**, featuring a **FastAPI + SQLAlchemy 2** backend (PostgreSQL / SQLite), **Next.js 16 (App Router) + React 19 + Tailwind CSS v4** frontend, bilingual NLP sentiment analytics, weather correlation, flicker-free Dark Mode, hardened JWT/refresh-token security, and Progressive Web App (PWA) offline draft support.

---

## Table of Contents

1. [Architecture](#1-architecture)
2. [Tech Stack](#2-tech-stack)
3. [Project Structure](#3-project-structure)
4. [Key Features](#4-key-features)
5. [API Endpoints Reference](#5-api-endpoints-reference)
6. [Setup & Local Development](#6-setup--local-development)
7. [Database Migrations (Alembic & Startup)](#7-database-migrations-alembic--startup)
8. [Running Tests](#8-running-tests)
9. [Environment Variables](#9-environment-variables)

---

## 1. Architecture

The backend follows **Clean Architecture** so domain logic (word counts, tag normalization, local-timezone streaks, bilingual NLP sentiment, and wellbeing analytics) stays independent of HTTP frameworks, databases, and external APIs:

```text
+-----------------------+       +----------------------------+       +---------------------------+
|      Core Domain      | <---- |      Adapters / Data       | <---- |    Infrastructure / API   |
| entities, timezones,  |       | SQLAlchemy models, repos,  |       | FastAPI routers, CORS,    |
| nlp, security         |       | migrations, WeatherClient  |       | rate limiting, middleware |
+-----------------------+       +----------------------------+       +---------------------------+
```

- **Core (`backend/app/core/`)**: Pure Python domain entities (`JournalEntryEntity`, `StreakCalculator`), timezone helpers (`timezones.py`), bilingual English/Indonesian NLP sentiment & wellbeing analytics engine (`nlp.py`), and cryptographic utilities (`security.py`).
- **Adapters (`backend/app/adapters/`)**: SQLAlchemy 2 ORM models (`UserModel`, `JournalEntryModel`, `RefreshTokenModel`, `PasswordResetTokenModel`), repositories, idempotent startup migrations (`migrations.py`), and Open-Meteo `WeatherClient`.
- **Infrastructure (`backend/app/infrastructure/`)**: FastAPI application (`main.py`), error-handling & security-headers ASGI middlewares, CORS configuration, sliding-window rate limiter (`rate_limit.py`), and REST API routers (`auth.py`, `entries.py`, `analytics.py`).

---

## 2. Tech Stack

- **Backend**: Python 3.10+, FastAPI, Uvicorn, SQLAlchemy 2, Alembic, Pydantic v2, PostgreSQL (`psycopg2-binary`) / SQLite, Passlib (Bcrypt), `python-jose` (JWT), `tzdata`.
- **Frontend**: Next.js 16 (App Router), React 19, TypeScript 5, Tailwind CSS v4 (manual `.dark` class strategy + print styles), custom SVG analytics charts, Web App Manifest + Service Worker.

---

## 3. Project Structure

```text
Word-Journalling/
├── backend/
│   ├── alembic/
│   │   ├── env.py
│   │   ├── script.py.mako
│   │   └── versions/
│   │       └── 0001_initial_v2_schema.py
│   ├── alembic.ini
│   ├── app/
│   │   ├── adapters/
│   │   │   ├── database/
│   │   │   │   ├── migrations.py     # Idempotent PG/SQLite additive migrations
│   │   │   │   ├── models.py         # users, entries, refresh_tokens, password_reset_tokens
│   │   │   │   ├── repository.py     # User, Journal, RefreshToken, PasswordReset repositories
│   │   │   │   └── session.py        # Tuned SQLAlchemy engine & session factory
│   │   │   └── weather_client.py     # Open-Meteo adapter (stdlib urllib, 3.5s timeout)
│   │   ├── core/
│   │   │   ├── entities.py           # JournalEntryEntity, tag normalization, StreakCalculator
│   │   │   ├── nlp.py                # Bilingual EN/ID sentiment, keywords, wellbeing analytics
│   │   │   ├── security.py           # Bcrypt 10-round hashing, JWT + opaque SHA-256 tokens
│   │   │   └── timezones.py          # UTC normalization, ZoneInfo + tz_offset fallback
│   │   └── infrastructure/
│   │       ├── api/
│   │       │   ├── analytics.py      # /api/analytics/summary & /api/weather/current
│   │       │   ├── auth.py           # Auth, refresh rotation, logout, profile, reset flows
│   │       │   └── entries.py        # Journal CRUD, filters, stats, tags, calendar, export
│   │       ├── main.py               # FastAPI app, lifespan, CORS, security headers, health
│   │       └── rate_limit.py         # Thread-safe sliding-window in-memory rate limiter
│   ├── tests/
│   │   ├── test_account_profile.py
│   │   ├── test_entries_crud.py
│   │   ├── test_login_reliability.py
│   │   ├── test_nlp_analytics.py
│   │   └── test_security_auth_v2.py
│   ├── Procfile
│   └── requirements.txt
├── frontend/
│   ├── public/
│   │   ├── icon.svg
│   │   └── sw.js                     # Offline-safe Service Worker (never caches /api/)
│   ├── src/
│   │   ├── app/
│   │   │   ├── (auth)/               # /login, /register, /forgot-password, /reset-password
│   │   │   ├── (dashboard)/          # /journal, /analytics
│   │   │   ├── globals.css           # Tailwind v4 dark variant + @media print rules
│   │   │   ├── layout.tsx            # Pre-hydration theme script, PWA support, metadata
│   │   │   └── manifest.ts           # PWA Web App Manifest
│   │   ├── components/
│   │   │   ├── account/              # AccountSettingsModal (username & password)
│   │   │   ├── analytics/            # SentimentTrendChart, WritingActivityChart (SVG)
│   │   │   ├── journal/              # EntryCard, JournalCalendar, MarkdownText, TagInput, WritingPrompts
│   │   │   ├── layout/               # DashboardHeader (shared Journal / Analytics nav)
│   │   │   ├── pwa/                  # PwaSupport (SW registration & offline banner)
│   │   │   └── theme/                # ThemeProvider, ThemeToggle (Light / Dark / System)
│   │   ├── lib/                      # api.ts (single-flight 401 refresh), analytics.ts, calendar.ts, journal.ts, markdown.ts, theme.ts
│   │   └── types/                    # auth.ts, journal.ts, analytics.ts
│   └── tests/                        # Node test suites (api, journal, theme-calendar, analytics)
├── .gitignore
└── README.md
```

---

## 4. Key Features

### Journal Workspace & Rich Writing
- Full CRUD (`POST`, `GET`, `PATCH`, `DELETE`) with optional title, mood (`happy`, `neutral`, `sad`), normalized tags (max 10 tags, max 32 chars), live word count, safe zero-dependency Markdown rendering, and rotating English writing prompts.
- Debounced full-text search (`q` across title, content, and tags), mood pills, exact tag filtering, local-timezone date filtering, URL deep-linking (`/journal?q=...&tag=...`), and `X-Total-Count` pagination.
- Local `localStorage` draft auto-save (cleared on submit or sign out) and one-click export to **Markdown**, **JSON**, or **Print / Save PDF**.

### Timezone-Accurate Streaks, Heatmap Calendar & Dark Mode
- Streaks (`current_streak`, `longest_streak`, `wrote_today`) and daily calendar buckets are computed in the user's local timezone using IANA `ZoneInfo` with clamped `tz_offset` fallback.
- Mood-colored calendar heatmap displays daily entry counts, total words, and dominant mood intensity in both Light and Dark modes.
- Flicker-free `Light` / `Dark` / `System` theme switching with a pre-hydration inline script and `matchMedia` sync.

### Bilingual NLP Sentiment, Wellbeing Analytics & Weather
- Deterministic, pure-Python bilingual (**English + Indonesian**) sentiment analysis with clause-bounded negation, intensifiers/dampeners, and gentle emoji prior blending — computed on create/edit and on-the-fly for legacy entries.
- Weekly (7-day) and Monthly (30-day) `/analytics` dashboard featuring Wellbeing State (`Thriving`, `Balanced`, `Reflective`, `Needs Care`), period-over-period sentiment delta, custom SVG sentiment trend and daily writing activity charts, time-of-day breakdown, clickable recurring themes/tags, weather-to-mood correlations, and personalized English insights.
- Opt-in **Attach Weather** via Open-Meteo (`GET /api/weather/current`) with strict 3.5s timeout and graceful fallback.

### Hardened Auth, Session Rotation & Security
- Short-lived signed JWT access tokens (default 60 min) carrying `type: "access"` and `tv` (`token_version`), paired with rotating SHA-256 hashed opaque refresh tokens stored in `refresh_tokens` and delivered via `HttpOnly` cookie (`wj_refresh_token`) + JSON fallback.
- Automatic replay/reuse detection on revoked refresh tokens invalidates the entire user session family.
- Single-flight automatic `401` token refresh & request replay on the frontend.
- Changing or resetting a password bumps `token_version`, revokes all prior refresh tokens, and invalidates old access tokens immediately.
- Non-enumerating `/api/auth/forgot-password` and single-use 30-minute `/api/auth/reset-password` (optional SMTP delivery; `dev_reset_token` disabled by default in production).
- Thread-safe sliding-window rate limiting (`429` + `Retry-After`) on sensitive auth routes, plus standard HTTP security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`).
- Progressive cold-start resilience: `GET /health?warmup=1`, DB rollback before CPU-bound bcrypt, best-effort progressive rehashing of legacy 12-round bcrypt hashes to 10 rounds, and CORS-wrapped error responses.

### Progressive Web App (PWA) & Offline Support
- Installable Web App Manifest (`manifest.ts`) and lightweight Service Worker (`public/sw.js`) that caches static assets while strictly bypassing `/api/` and cross-origin requests so private journal entries are never cached in SW storage.
- Live offline indicator banner preserving unsaved drafts locally until reconnected.

---

## 5. API Endpoints Reference

Base URL: `http://127.0.0.1:8000`

### System Health
| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/` | Basic API status & Swagger docs link (`/docs`) |
| `GET` | `/health` | Fast liveness check (`?warmup=1` runs bounded `SELECT 1` DB probe) |

### Authentication & Account (`/api/auth`)
| Method | Endpoint | Auth | Rate Limit | Description |
| --- | --- | --- | --- | --- |
| `POST` | `/api/auth/register` | Public | 5 / 60s | Register user (`201 UserResponse`) |
| `POST` | `/api/auth/login` | Public | 10 / 60s | Login; returns `{ access_token, refresh_token, token_type, expires_in }` + `HttpOnly` cookie |
| `POST` | `/api/auth/refresh` | Cookie / Body | 30 / 60s | Rotate refresh token; revokes all user tokens on replay detection |
| `POST` | `/api/auth/logout` | Optional | — | Idempotently revokes refresh token(s) & clears `wj_refresh_token` cookie |
| `GET` | `/api/auth/me` | Bearer | — | Returns `{ id, username, email, created_at }` (UTC ISO) |
| `PATCH` | `/api/auth/me` | Bearer | — | Update username (`3..50` chars, `[A-Za-z0-9_.-]`; `409` on conflict) |
| `POST` | `/api/auth/change-password` | Bearer | — | Verify current password (`400` on mismatch), bump `token_version`, revoke prior sessions, return fresh tokens |
| `POST` | `/api/auth/forgot-password` | Public | 5 / 300s | Non-enumerating password reset initiation (`30m` single-use token) |
| `POST` | `/api/auth/reset-password` | Public | 5 / 300s | Consume reset token, update password, revoke all existing sessions |

### Journal Entries (`/api/entries`)
All endpoints require `Authorization: Bearer <access_token>`.

| Method | Endpoint | Description |
| --- | --- | --- |
| `POST` | `/api/entries` | Create entry (`title?`, `content`, `emoji`, `tags?`, `weather_condition?`, `weather_temp_c?`); auto-computes word count & NLP sentiment (`201`) |
| `GET` | `/api/entries` | List entries with `q`, `emoji`, `tag`, `date`, `tz`, `tz_offset`, `page`, `limit`; sets `X-Total-Count` header |
| `PATCH` | `/api/entries/{entry_id}` | Partial update (recomputes word count & sentiment as needed; `404` if not owned) |
| `DELETE` | `/api/entries/{entry_id}` | Delete owned entry (`204 No Content`; `404` if not owned) |
| `GET` | `/api/entries/stats` | Timezone-aware streaks (`current_streak`, `longest_streak`, `wrote_today`), `total_entries`, `total_words`, `mood_counts` |
| `GET` | `/api/entries/tags` | User tag counts sorted by frequency desc, name asc |
| `GET` | `/api/entries/calendar` | Monthly local-day summary (`count`, `word_count`, `dominant_emoji`, `emojis`) for `?year=YYYY&month=M` |
| `GET` | `/api/entries/export` | Downloadable export (`?format=markdown\|json`) with `Content-Disposition` |

### Analytics & Weather (`/api/analytics`, `/api/weather`)
All endpoints require `Authorization: Bearer <access_token>`.

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/api/analytics/summary` | Weekly (`?period=week`) or Monthly (`?period=month`) wellbeing summary, daily series, time-of-day breakdown, keywords, tags, weather correlations & insights |
| `GET` | `/api/weather/current` | Current weather from Open-Meteo for `?lat=...&lon=...` (`503` if upstream unavailable) |

---

## 6. Setup & Local Development

### Prerequisites
- Python 3.10+
- Node.js 20+ & npm
- PostgreSQL (or SQLite for local development)

### Backend Setup
```bash
cd backend
python -m venv .venv
# Windows PowerShell:
.venv\Scripts\Activate.ps1
# macOS / Linux:
# source .venv/bin/activate

pip install -r requirements.txt
uvicorn app.infrastructure.main:app --reload --port 8000
```
Interactive OpenAPI docs are available at `http://127.0.0.1:8000/docs`.

### Frontend Setup
```bash
cd frontend
npm install
npm run dev
```
Open `http://localhost:3000` in your browser.

---

## 7. Database Migrations (Alembic & Startup)

The backend supports both standard **Alembic** migrations and idempotent zero-config startup migrations:

- **Alembic (recommended for managed production changes)**:
  ```bash
  cd backend
  alembic upgrade head
  ```
  The initial full v2 revision lives in `backend/alembic/versions/0001_initial_v2_schema.py` and reads `DATABASE_URL` dynamically via `backend/alembic/env.py`.
- **Zero-config startup safety**: FastAPI's `lifespan` runs `Base.metadata.create_all()` followed by `app/adapters/database/migrations.py` (`run_migrations()`), which inspects existing columns/indexes first so already-current PostgreSQL tables are never unnecessarily locked.

---

## 8. Running Tests

### Backend Tests
```bash
cd backend
.venv\Scripts\python.exe -m unittest discover -s tests -v
```

### Frontend Tests & Type/Lint Checks
```bash
cd frontend
node --test tests/api.test.mjs tests/journal.test.mjs tests/theme-calendar.test.mjs tests/analytics.test.mjs
npx next typegen
npx tsc --noEmit
npm run lint
```

---

## 9. Environment Variables

### Backend (`backend/.env`)
| Variable | Default | Description |
| --- | --- | --- |
| `DATABASE_URL` | `postgresql://...` | PostgreSQL (or SQLite) connection string (`postgres://` auto-normalized) |
| `JWT_SECRET_KEY` | *(dev fallback)* | Strong random secret used to sign JWTs (**must be set in production**) |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | `60` | Access JWT lifetime in minutes |
| `REFRESH_TOKEN_EXPIRE_DAYS` | `14` | Refresh token & cookie lifetime in days |
| `PASSWORD_RESET_TOKEN_EXPIRE_MINUTES` | `30` | Single-use password reset token lifetime in minutes |
| `RATE_LIMIT_ENABLED` | `true` | Toggle sliding-window auth rate limiting (`false`/`0` disables) |
| `ENABLE_DEV_RESET_TOKEN` | `false` | When `true`, includes `dev_reset_token` in `/forgot-password` for local dev (**keep `false` in production**) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_FROM`, `SMTP_USE_TLS` | *(unset)* | Optional SMTP configuration for delivering password reset emails |
| `FRONTEND_URL` | `http://localhost:3000` | Base frontend URL used when formatting password reset links in emails |
| `CORS_ORIGINS` / `ALLOWED_ORIGINS` | *(local + Vercel)* | Comma-separated additional allowed browser origins |
| `CORS_ORIGIN_REGEX` | `^https://word-journalling(?:-[a-z0-9-]+)?\.vercel\.app$` | Optional regex for preview deployment origins |
| `DB_STATEMENT_TIMEOUT_MS` | `15000` | PostgreSQL statement timeout in ms (`0` disables; omitted on PgBouncer/pooled hosts) |

### Frontend (`frontend/.env.local`)
| Variable | Default | Description |
| --- | --- | --- |
| `NEXT_PUBLIC_API_URL` | `http://127.0.0.1:8000` | Base URL for the FastAPI backend |
