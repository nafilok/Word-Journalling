from __future__ import annotations

import math
import re
from collections import Counter
from datetime import date, datetime, timedelta, timezone, tzinfo as TzInfo
from typing import Any, Iterable, Optional

from app.core.entities import VALID_EMOJIS
from app.core.timezones import to_local_date, to_local_datetime

_CLAUSE_SPLIT_RE = re.compile(r"[.!?;,\n]+")
_SENTIMENT_TOKEN_RE = re.compile(r"[a-zA-Z]+(?:'[a-zA-Z]+)?")
_KEYWORD_TOKEN_RE = re.compile(r"[a-zA-Z]{3,}")

EMOJI_PRIORS: dict[str, float] = {
    "happy": 0.35,
    "neutral": 0.0,
    "sad": -0.35,
}

POSITIVE_THRESHOLD = 0.15
NEGATIVE_THRESHOLD = -0.15

# Bilingual English + Indonesian sentiment lexicon (values in [-1.0, 1.0])
SENTIMENT_LEXICON: dict[str, float] = {
    # English positive
    "happy": 0.80,
    "grateful": 0.85,
    "thankful": 0.80,
    "blessed": 0.80,
    "joy": 0.85,
    "joyful": 0.85,
    "wonderful": 0.90,
    "amazing": 0.90,
    "awesome": 0.85,
    "great": 0.75,
    "good": 0.60,
    "excellent": 0.85,
    "fantastic": 0.90,
    "peaceful": 0.75,
    "calm": 0.65,
    "relaxed": 0.70,
    "proud": 0.80,
    "excited": 0.80,
    "inspired": 0.80,
    "motivated": 0.75,
    "energized": 0.75,
    "hopeful": 0.70,
    "optimistic": 0.75,
    "loved": 0.85,
    "love": 0.85,
    "loving": 0.80,
    "cheerful": 0.80,
    "content": 0.65,
    "fulfilled": 0.85,
    "accomplished": 0.80,
    "productive": 0.70,
    "refreshed": 0.70,
    "relieved": 0.70,
    "confident": 0.75,
    "delighted": 0.85,
    "bright": 0.60,
    "sunny": 0.55,
    "fun": 0.70,
    "enjoy": 0.70,
    "enjoyed": 0.75,
    "enjoying": 0.70,
    "smile": 0.65,
    "smiling": 0.70,
    "laugh": 0.70,
    "laughed": 0.75,
    "laughing": 0.75,
    "celebrate": 0.75,
    "celebrated": 0.80,
    "success": 0.80,
    "successful": 0.80,
    "win": 0.75,
    "won": 0.75,
    "progress": 0.65,
    "breakthrough": 0.85,
    "kind": 0.65,
    "kindness": 0.75,
    "supportive": 0.75,
    "warm": 0.55,
    "cozy": 0.65,
    "serene": 0.75,
    "balanced": 0.65,
    "strong": 0.60,
    "healthy": 0.65,
    "beautiful": 0.80,
    "lovely": 0.80,
    "sweet": 0.60,
    "nice": 0.55,
    "glad": 0.70,
    "pleased": 0.70,
    "thrilled": 0.90,
    "ecstatic": 0.95,
    "clarity": 0.65,
    "focused": 0.65,
    "achieved": 0.75,
    "achievement": 0.80,
    "better": 0.55,
    "best": 0.80,
    "healing": 0.70,
    "rested": 0.65,
    "comfort": 0.60,
    "comfortable": 0.65,
    "encouraged": 0.75,
    "appreciate": 0.75,
    "appreciated": 0.80,
    "appreciation": 0.75,
    "rewarding": 0.80,
    "meaningful": 0.75,
    "satisfied": 0.75,
    "satisfaction": 0.75,
    "creative": 0.65,
    "brilliant": 0.85,
    "smooth": 0.55,
    "smoothly": 0.60,
    "peace": 0.75,
    "harmony": 0.75,
    "thriving": 0.85,
    "yay": 0.75,
    # English negative
    "sad": -0.80,
    "unhappy": -0.80,
    "depressed": -0.90,
    "depressing": -0.85,
    "anxious": -0.80,
    "anxiety": -0.80,
    "stressed": -0.80,
    "stress": -0.75,
    "stressful": -0.80,
    "overwhelmed": -0.85,
    "overwhelming": -0.80,
    "exhausted": -0.80,
    "tired": -0.60,
    "drained": -0.75,
    "burnout": -0.90,
    "burned": -0.65,
    "burnt": -0.65,
    "lonely": -0.80,
    "isolated": -0.75,
    "angry": -0.85,
    "mad": -0.75,
    "furious": -0.90,
    "frustrated": -0.80,
    "frustrating": -0.80,
    "frustration": -0.75,
    "annoyed": -0.65,
    "annoying": -0.65,
    "irritated": -0.70,
    "upset": -0.75,
    "hurt": -0.75,
    "hurting": -0.80,
    "pain": -0.75,
    "painful": -0.80,
    "afraid": -0.75,
    "scared": -0.75,
    "fear": -0.75,
    "fearful": -0.75,
    "worried": -0.70,
    "worry": -0.70,
    "worrying": -0.70,
    "nervous": -0.65,
    "panic": -0.85,
    "panicked": -0.85,
    "hopeless": -0.90,
    "helpless": -0.85,
    "worthless": -0.90,
    "guilty": -0.70,
    "guilt": -0.70,
    "ashamed": -0.80,
    "shame": -0.75,
    "regret": -0.70,
    "regretted": -0.70,
    "disappointed": -0.75,
    "disappointing": -0.75,
    "disappointment": -0.75,
    "miserable": -0.90,
    "terrible": -0.85,
    "awful": -0.85,
    "horrible": -0.90,
    "bad": -0.65,
    "worse": -0.70,
    "worst": -0.85,
    "hard": -0.45,
    "difficult": -0.55,
    "struggle": -0.65,
    "struggled": -0.65,
    "struggling": -0.70,
    "fail": -0.75,
    "failed": -0.75,
    "failing": -0.75,
    "failure": -0.80,
    "lost": -0.60,
    "confused": -0.55,
    "stuck": -0.60,
    "empty": -0.70,
    "numb": -0.70,
    "heavy": -0.50,
    "gloomy": -0.70,
    "cry": -0.70,
    "cried": -0.75,
    "crying": -0.75,
    "tears": -0.60,
    "heartbroken": -0.90,
    "broken": -0.75,
    "rejected": -0.80,
    "rejection": -0.80,
    "insecure": -0.70,
    "doubt": -0.55,
    "doubting": -0.60,
    "sick": -0.65,
    "ill": -0.65,
    "headache": -0.60,
    "insomnia": -0.70,
    "sleepless": -0.65,
    "restless": -0.60,
    "tense": -0.65,
    "pressured": -0.65,
    "hate": -0.85,
    "hated": -0.85,
    "grief": -0.85,
    "grieving": -0.85,
    "sorrow": -0.85,
    "suffering": -0.85,
    "suffer": -0.80,
    "bitter": -0.70,
    "resentful": -0.75,
    "bored": -0.45,
    "boring": -0.50,
    "unmotivated": -0.65,
    "mistake": -0.55,
    "mistakes": -0.55,
    "chaotic": -0.70,
    "chaos": -0.70,
    "conflict": -0.65,
    "argued": -0.70,
    "argument": -0.65,
    "disaster": -0.85,
    "ruined": -0.85,
    "shattered": -0.85,
    "dread": -0.80,
    "dreading": -0.80,
    "uneasy": -0.60,
    "uncomfortable": -0.60,
    "defeated": -0.80,
    "despair": -0.90,
    "toxic": -0.80,
    # Indonesian positive
    "senang": 0.80,
    "bahagia": 0.85,
    "gembira": 0.85,
    "bersyukur": 0.85,
    "syukur": 0.80,
    "tenang": 0.70,
    "damai": 0.75,
    "nyaman": 0.70,
    "bangga": 0.80,
    "semangat": 0.80,
    "antusias": 0.80,
    "optimis": 0.75,
    "cinta": 0.85,
    "sayang": 0.75,
    "indah": 0.80,
    "bagus": 0.70,
    "hebat": 0.85,
    "keren": 0.80,
    "mantap": 0.80,
    "seru": 0.75,
    "asik": 0.75,
    "asyik": 0.75,
    "puas": 0.75,
    "lega": 0.75,
    "produktif": 0.75,
    "berhasil": 0.80,
    "sukses": 0.85,
    "menang": 0.80,
    "sehat": 0.70,
    "segar": 0.70,
    "ceria": 0.80,
    "hangat": 0.60,
    "ramah": 0.65,
    "baik": 0.60,
    "terbaik": 0.85,
    "nikmat": 0.75,
    "menyenangkan": 0.80,
    "membahagiakan": 0.85,
    "terinspirasi": 0.80,
    "termotivasi": 0.80,
    "fokus": 0.65,
    "lancar": 0.70,
    "aman": 0.60,
    "tenteram": 0.75,
    "tentram": 0.75,
    "tertawa": 0.75,
    "senyum": 0.70,
    "tersenyum": 0.70,
    "didukung": 0.75,
    "berharga": 0.75,
    "kreatif": 0.65,
    "cerah": 0.65,
    "pulih": 0.70,
    "kuat": 0.65,
    "yakin": 0.65,
    # Indonesian negative
    "sedih": -0.80,
    "kecewa": -0.80,
    "marah": -0.85,
    "kesal": -0.75,
    "kesel": -0.75,
    "benci": -0.85,
    "takut": -0.75,
    "cemas": -0.80,
    "khawatir": -0.75,
    "gelisah": -0.75,
    "panik": -0.85,
    "stres": -0.80,
    "tertekan": -0.85,
    "capek": -0.65,
    "cape": -0.65,
    "lelah": -0.65,
    "penat": -0.70,
    "kesepian": -0.80,
    "hampa": -0.75,
    "kosong": -0.65,
    "bingung": -0.55,
    "buntu": -0.65,
    "gagal": -0.80,
    "kalah": -0.70,
    "sakit": -0.70,
    "pusing": -0.60,
    "lemas": -0.65,
    "buruk": -0.75,
    "jelek": -0.70,
    "susah": -0.60,
    "sulit": -0.60,
    "berat": -0.55,
    "rumit": -0.55,
    "kacau": -0.75,
    "berantakan": -0.75,
    "menyesal": -0.75,
    "sesal": -0.75,
    "malu": -0.70,
    "bersalah": -0.70,
    "menyerah": -0.80,
    "nangis": -0.75,
    "menangis": -0.75,
    "luka": -0.70,
    "terluka": -0.80,
    "pedih": -0.80,
    "perih": -0.75,
    "murung": -0.75,
    "suram": -0.75,
    "galau": -0.70,
    "bete": -0.65,
    "bosan": -0.50,
    "bosen": -0.50,
    "malas": -0.50,
    "mager": -0.45,
    "masalah": -0.55,
    "konflik": -0.65,
    "bertengkar": -0.75,
    "rugi": -0.65,
    "kehilangan": -0.75,
    "ragu": -0.55,
    "minder": -0.70,
    "hancur": -0.85,
    "menderita": -0.85,
    "terbebani": -0.75,
    "beban": -0.65,
    "frustrasi": -0.80,
    "frustasi": -0.80,
    "jengkel": -0.75,
    "muak": -0.80,
    "jenuh": -0.65,
    "terpuruk": -0.85,
}

NEGATIONS: set[str] = {
    "not",
    "no",
    "never",
    "none",
    "neither",
    "nor",
    "nothing",
    "nowhere",
    "hardly",
    "barely",
    "scarcely",
    "without",
    "don't",
    "dont",
    "doesn't",
    "doesnt",
    "didn't",
    "didnt",
    "won't",
    "wont",
    "wouldn't",
    "wouldnt",
    "can't",
    "cant",
    "cannot",
    "couldn't",
    "couldnt",
    "shouldn't",
    "shouldnt",
    "isn't",
    "isnt",
    "aren't",
    "arent",
    "wasn't",
    "wasnt",
    "weren't",
    "werent",
    "haven't",
    "havent",
    "hasn't",
    "hasnt",
    "hadn't",
    "hadnt",
    "tidak",
    "tak",
    "tiada",
    "bukan",
    "belum",
    "kurang",
    "jangan",
    "gak",
    "ga",
    "nggak",
    "ngga",
    "engga",
    "enggak",
    "tdk",
}

INTENSIFIERS: set[str] = {
    "very",
    "really",
    "super",
    "so",
    "extremely",
    "incredibly",
    "deeply",
    "truly",
    "totally",
    "completely",
    "absolutely",
    "quite",
    "too",
    "immensely",
    "sangat",
    "banget",
    "bgt",
    "sekali",
    "amat",
    "sungguh",
    "terlalu",
}

POST_INTENSIFIERS: set[str] = {
    "banget",
    "bgt",
    "sekali",
    "pol",
}

DAMPENERS: set[str] = {
    "slightly",
    "somewhat",
    "mildly",
    "little",
    "bit",
    "fairly",
    "rather",
    "partially",
    "agak",
    "sedikit",
    "lumayan",
    "cukup",
}

# English + Indonesian stopwords for keyword/theme extraction
STOPWORDS: set[str] = {
    # English
    "the", "and", "for", "that", "this", "with", "from", "have", "has", "had",
    "was", "were", "are", "been", "being", "will", "would", "could", "should",
    "can", "may", "might", "must", "shall", "not", "but", "yet", "nor", "you",
    "your", "yours", "they", "them", "their", "theirs", "she", "her", "hers",
    "him", "his", "its", "our", "ours", "who", "whom", "whose", "which", "what",
    "when", "where", "why", "how", "all", "any", "both", "each", "few", "more",
    "most", "other", "some", "such", "only", "own", "same", "than", "too",
    "very", "just", "really", "super", "quite", "rather", "also", "then",
    "now", "here", "there", "about", "after", "before", "above", "below",
    "between", "into", "through", "during", "under", "over", "again", "once",
    "until", "while", "because", "although", "though", "since", "unless",
    "still", "even", "much", "many", "well", "back", "down", "out", "off",
    "today", "yesterday", "tomorrow", "day", "days", "week", "month", "year",
    "time", "feel", "felt", "feeling", "feelings", "got", "get", "getting",
    "did", "does", "doing", "done", "make", "made", "making", "going", "went",
    "gone", "come", "came", "coming", "take", "took", "taken", "give", "gave",
    "thing", "things", "something", "anything", "everything", "nothing",
    "really", "actually", "maybe", "always", "never", "often", "sometimes",
    "don", "didn", "doesn", "won", "wouldn", "couldn", "shouldn", "isn", "aren",
    "wasn", "weren", "haven", "hasn", "cant", "cannot", "dont", "didnt",
    "bit", "lot", "lots", "little", "pretty", "kind", "like", "just", "way",
    "one", "two", "three", "first", "last", "next", "new", "good", "bad",
    # Indonesian
    "yang", "dan", "ini", "itu", "untuk", "dengan", "dari", "pada", "dalam",
    "tidak", "bukan", "sudah", "udah", "belum", "akan", "juga", "atau", "tapi",
    "tetapi", "karena", "karna", "kalau", "kalo", "jika", "bila", "bisa",
    "dapat", "ada", "adalah", "ialah", "saya", "aku", "kamu", "anda", "kita",
    "kami", "mereka", "dia", "beliau", "nya", "hari", "sangat", "banget",
    "bgt", "sekali", "lagi", "masih", "hanya", "cuma", "cuman", "semua",
    "banyak", "lebih", "jadi", "buat", "sama", "oleh", "seperti", "kayak",
    "agar", "supaya", "saat", "ketika", "waktu", "tadi", "nanti", "besok",
    "kemarin", "sekarang", "terlalu", "agak", "sedikit", "punya", "mau",
    "ingin", "harus", "perlu", "boleh", "sedang", "telah", "para", "pun",
    "dong", "deh", "sih", "kok", "nih", "tuh", "gitu", "gak", "nggak", "ngga",
    "engga", "enggak", "aja", "saja", "memang", "emang", "terus", "lalu",
    "kemudian", "setelah", "sebelum", "sampai", "hingga", "antara", "tanpa",
    "tentang", "melalui", "selama", "sejak", "terhadap", "bagi", "atas",
    "bawah", "depan", "belakang", "merasa", "rasa", "rasanya", "banget",
    "cukup", "lumayan", "bikin", "mulai", "baru", "lama", "kali", "biar",
    "pun", "tak", "tdk", "yg", "dgn", "utk", "klo", "krn", "hrs", "sdh",
}


def _score_to_label(score: float) -> str:
    if score >= POSITIVE_THRESHOLD:
        return "positive"
    if score <= NEGATIVE_THRESHOLD:
        return "negative"
    return "neutral"


def analyze_entry_sentiment(
    title: Optional[str],
    content: str,
    emoji: Optional[str] = "happy",
) -> tuple[float, str]:
    """
    Compute bilingual (English + Indonesian) sentiment score in [-1.0, 1.0]
    and label ('positive' | 'neutral' | 'negative') with negation, intensifier,
    dampener, and gentle emoji prior blending.
    """
    combined = f"{title}. {content}" if title and title.strip() else (content or "")
    clauses = _CLAUSE_SPLIT_RE.split(combined)
    matched_scores: list[float] = []

    for clause in clauses:
        tokens = [t.lower() for t in _SENTIMENT_TOKEN_RE.findall(clause)]
        if not tokens:
            continue

        for idx, token in enumerate(tokens):
            base = SENTIMENT_LEXICON.get(token)
            if base is None:
                continue

            # Inspect up to 3 preceding tokens within the same clause (stop at an earlier sentiment word)
            negated = False
            intensified = False
            dampened = False

            lookback_start = max(0, idx - 3)
            for back_idx in range(idx - 1, lookback_start - 1, -1):
                prev = tokens[back_idx]
                if prev in SENTIMENT_LEXICON:
                    break
                if prev in NEGATIONS:
                    negated = not negated
                elif idx - back_idx <= 2:
                    if prev in INTENSIFIERS:
                        intensified = True
                    elif prev in DAMPENERS:
                        dampened = True

            # Handle Indonesian post-position intensifiers (e.g. "senang banget")
            if idx + 1 < len(tokens) and tokens[idx + 1] in POST_INTENSIFIERS:
                intensified = True

            score = base
            if negated:
                # Flip sentiment polarity; avoid over-amplifying negated intensifiers ("not very happy")
                score = -base * (0.75 if intensified else 0.85)
            else:
                if intensified:
                    score *= 1.35
                elif dampened:
                    score *= 0.60

            matched_scores.append(score)

    emoji_key = emoji if emoji in EMOJI_PRIORS else "neutral"
    emoji_prior = EMOJI_PRIORS[emoji_key]

    if not matched_scores:
        final_score = round(max(-1.0, min(1.0, emoji_prior)), 3)
        return final_score, _score_to_label(final_score)

    lexical_score = math.tanh(
        sum(matched_scores) / math.sqrt(len(matched_scores) + 1.0)
    )
    lex_weight = min(0.90, 0.72 + 0.05 * len(matched_scores))
    blended = (lex_weight * lexical_score) + ((1.0 - lex_weight) * emoji_prior)
    final_score = round(max(-1.0, min(1.0, blended)), 3)
    return final_score, _score_to_label(final_score)


def extract_keywords(
    texts: Iterable[str],
    top_k: int = 10,
) -> list[dict[str, Any]]:
    """
    Extract top recurring alphabetic themes (>= 3 chars) excluding English &
    Indonesian stopwords, sorted by frequency descending then alphabetically.
    """
    if top_k <= 0:
        return []

    counts: Counter[str] = Counter()
    for text in texts:
        if not text:
            continue
        for token in _KEYWORD_TOKEN_RE.findall(text.lower()):
            if token in STOPWORDS:
                continue
            counts[token] += 1

    sorted_items = sorted(counts.items(), key=lambda item: (-item[1], item[0]))
    return [{"word": word, "count": count} for word, count in sorted_items[:top_k]]


def _entry_attr(entry: Any, key: str, default: Any = None) -> Any:
    if isinstance(entry, dict):
        return entry.get(key, default)
    return getattr(entry, key, default)


def _time_window_for_hour(hour: int) -> str:
    if 5 <= hour <= 11:
        return "morning"
    if 12 <= hour <= 16:
        return "afternoon"
    if 17 <= hour <= 20:
        return "evening"
    return "night"


def _compute_dominant_emoji(
    counts: dict[str, int],
    last_seen: dict[str, int],
) -> str:
    return max(VALID_EMOJIS, key=lambda mood: (counts[mood], last_seen[mood]))


def _classify_wellbeing_state(
    total_entries: int,
    avg_sentiment: float,
    period_phrase: str,
) -> dict[str, str]:
    if total_entries == 0:
        return {
            "label": "No Data Yet",
            "tone": "empty",
            "summary": (
                f"Write your first journal entry for {period_phrase} "
                "to unlock personalized mood, sentiment, and wellbeing insights."
            ),
        }

    if avg_sentiment >= 0.25:
        return {
            "label": "Thriving",
            "tone": "positive",
            "summary": (
                f"Your writing across {period_phrase} carries a strongly upbeat, "
                "resilient emotional tone."
            ),
        }

    if avg_sentiment >= 0.0:
        return {
            "label": "Balanced",
            "tone": "neutral",
            "summary": (
                f"Your entries across {period_phrase} reflect a steady, grounded "
                "emotional balance."
            ),
        }

    if avg_sentiment > -0.25:
        return {
            "label": "Reflective",
            "tone": "neutral",
            "summary": (
                f"Your writing across {period_phrase} leans quietly reflective, "
                "mixing thoughtful moments with minor stressors."
            ),
        }

    return {
        "label": "Needs Care",
        "tone": "caution",
        "summary": (
            f"Your entries across {period_phrase} show heavier emotional weight. "
            "Consider slowing down, resting, or leaning on supportive routines."
        ),
    }


def _build_insights(
    *,
    days: int,
    is_custom: bool,
    total_entries: int,
    active_days: int,
    total_words: int,
    avg_words_per_entry: float,
    avg_sentiment: float,
    previous_avg_sentiment: Optional[float],
    sentiment_delta: Optional[float],
    trend_direction: str,
    writing_time_breakdown: dict[str, Any],
    top_keywords: list[dict[str, Any]],
    top_tags: list[dict[str, Any]],
    weather_correlations: list[dict[str, Any]],
    mood_distribution: dict[str, int],
) -> list[str]:
    day_span_label = "1 day" if days == 1 else f"{days} days"
    range_phrase = f"this {day_span_label} range" if is_custom else f"the last {day_span_label}"

    if total_entries == 0:
        return [
            f"You have not logged any entries in {range_phrase} yet — even a few sentences a day reveals meaningful patterns.",
            "Try tagging your entries and attaching local weather to discover which routines and conditions lift your mood.",
            "Consistency matters more than length; a short check-in builds momentum fast.",
        ]

    insights: list[str] = []

    entry_word = "entry" if total_entries == 1 else "entries"
    insights.append(
        f"You logged {total_entries} {entry_word} across {active_days} of {range_phrase}, "
        f"writing {total_words:,} words total ({avg_words_per_entry:.1f} words per entry)."
    )

    if trend_direction == "improving" and sentiment_delta is not None:
        insights.append(
            f"Your average sentiment rose by +{sentiment_delta:.2f} compared to the previous {days}-day window "
            f"(from {previous_avg_sentiment:+.2f} to {avg_sentiment:+.2f})."
        )
    elif trend_direction == "declining" and sentiment_delta is not None:
        insights.append(
            f"Your average sentiment dipped by {abs(sentiment_delta):.2f} compared to the previous {days}-day window "
            f"(from {previous_avg_sentiment:+.2f} to {avg_sentiment:+.2f})."
        )
    elif trend_direction == "steady" and sentiment_delta is not None:
        insights.append(
            f"Your emotional tone stayed steady compared to the previous {days}-day window "
            f"(average sentiment {avg_sentiment:+.2f}, delta {sentiment_delta:+.2f})."
        )
    else:
        insights.append(
            f"Your baseline average sentiment for this {days}-day window is {avg_sentiment:+.2f}; "
            "keep journaling to unlock period-over-period trend comparisons."
        )

    peak_window = writing_time_breakdown.get("peak_window")
    if peak_window:
        peak_count = writing_time_breakdown[peak_window]
        insights.append(
            f"You journal most often in the {peak_window} ({peak_count} of {total_entries} {entry_word})."
        )

    if top_keywords:
        top_theme_words = ", ".join(f'"{item["word"]}"' for item in top_keywords[:3])
        insights.append(
            f"Your most recurring reflection themes include {top_theme_words}."
        )
    elif top_tags:
        top_tag_names = ", ".join(f'#{item["name"]}' for item in top_tags[:3])
        insights.append(f"Your most frequent tags in this period are {top_tag_names}.")

    if weather_correlations:
        best_weather = max(
            weather_correlations,
            key=lambda item: (item["avg_sentiment"], item["entry_count"]),
        )
        insights.append(
            f'Entries logged during {best_weather["condition"]} weather averaged a '
            f'{best_weather["avg_sentiment"]:+.2f} sentiment across {best_weather["entry_count"]} '
            f'{"entry" if best_weather["entry_count"] == 1 else "entries"}.'
        )
    else:
        dominant_mood = max(VALID_EMOJIS, key=lambda m: mood_distribution[m])
        mood_count = mood_distribution[dominant_mood]
        if mood_count > 0 and len(insights) < 5:
            insights.append(
                f"Your most frequently selected mood was {dominant_mood.capitalize()} "
                f"({mood_count} of {total_entries} {entry_word})."
            )

    return insights[:5]


PRESET_PERIOD_DAYS: dict[str, tuple[int, str]] = {
    "week": (7, "the past 7 days"),
    "month": (30, "the past 30 days"),
    "6months": (180, "the past 6 months"),
    "year": (365, "the past 1 year"),
}


def build_wellbeing_analytics(
    entries: Iterable[Any],
    period: str = "week",
    tzinfo: TzInfo = timezone.utc,
    reference_dt: Optional[datetime] = None,
    start_date: Optional[date] = None,
    end_date: Optional[date] = None,
) -> dict[str, Any]:
    """
    Build wellbeing analytics for week (7d), month (30d), 6months (180d),
    year (365d), or a custom date range in the user's local timezone,
    comparing against the immediately preceding equal-length window.
    Computes sentiment on-the-fly for legacy entries where sentiment_score is None.
    """
    ref_utc = reference_dt or datetime.now(timezone.utc)
    today_local = to_local_date(ref_utc, tzinfo)

    if period == "custom" and start_date is not None and end_date is not None:
        effective_period = "custom"
        resolved_start = start_date
        resolved_end = end_date
        if resolved_start > resolved_end:
            raise ValueError("start_date must be on or before end_date.")
        days = (resolved_end - resolved_start).days + 1
        period_phrase = (
            f"the selected date ({resolved_start.isoformat()})"
            if days == 1
            else f"the selected {days}-day range"
        )
    else:
        effective_period = period if period in PRESET_PERIOD_DAYS else "week"
        days, period_phrase = PRESET_PERIOD_DAYS[effective_period]
        resolved_end = today_local
        resolved_start = resolved_end - timedelta(days=days - 1)

    prev_end_date = resolved_start - timedelta(days=1)
    prev_start_date = prev_end_date - timedelta(days=days - 1)

    current_records: list[dict[str, Any]] = []
    previous_scores: list[float] = []

    for order_idx, entry in enumerate(entries):
        created_at = _entry_attr(entry, "created_at")
        if created_at is None:
            continue

        local_dt = to_local_datetime(created_at, tzinfo)
        local_day = local_dt.date()

        in_current = resolved_start <= local_day <= resolved_end
        in_previous = prev_start_date <= local_day <= prev_end_date
        if not in_current and not in_previous:
            continue

        title = _entry_attr(entry, "title")
        content = _entry_attr(entry, "content", "") or ""
        raw_emoji = _entry_attr(entry, "emoji")
        emoji = raw_emoji if raw_emoji in VALID_EMOJIS else "happy"

        raw_score = _entry_attr(entry, "sentiment_score")
        raw_label = _entry_attr(entry, "sentiment_label")
        if raw_score is None or raw_label not in ("positive", "neutral", "negative"):
            score, label = analyze_entry_sentiment(title, content, emoji)
        else:
            score = round(max(-1.0, min(1.0, float(raw_score))), 3)
            label = str(raw_label)

        if in_previous:
            previous_scores.append(score)
            continue

        word_count = int(_entry_attr(entry, "word_count") or 0)
        raw_tags = _entry_attr(entry, "tags") or []
        weather_cond_raw = _entry_attr(entry, "weather_condition")
        weather_cond = (
            weather_cond_raw.strip()
            if isinstance(weather_cond_raw, str) and weather_cond_raw.strip()
            else None
        )

        current_records.append(
            {
                "order_idx": order_idx,
                "local_dt": local_dt,
                "local_day": local_day,
                "title": title,
                "content": content,
                "emoji": emoji,
                "tags": [str(t).strip().lower() for t in raw_tags if str(t).strip()],
                "word_count": word_count,
                "sentiment_score": score,
                "sentiment_label": label,
                "weather_condition": weather_cond,
            }
        )

    total_entries = len(current_records)
    total_words = sum(rec["word_count"] for rec in current_records)
    avg_words_per_entry = round(total_words / total_entries, 1) if total_entries > 0 else 0.0
    avg_sentiment = (
        round(sum(rec["sentiment_score"] for rec in current_records) / total_entries, 3)
        if total_entries > 0
        else 0.0
    )

    previous_avg_sentiment: Optional[float] = (
        round(sum(previous_scores) / len(previous_scores), 3)
        if previous_scores
        else None
    )
    sentiment_delta: Optional[float] = (
        round(avg_sentiment - previous_avg_sentiment, 3)
        if total_entries > 0 and previous_avg_sentiment is not None
        else None
    )

    if sentiment_delta is None:
        trend_direction = "insufficient_data"
    elif sentiment_delta >= 0.08:
        trend_direction = "improving"
    elif sentiment_delta <= -0.08:
        trend_direction = "declining"
    else:
        trend_direction = "steady"

    mood_distribution = {"happy": 0, "neutral": 0, "sad": 0}
    sentiment_distribution = {"positive": 0, "neutral": 0, "negative": 0}
    time_counts = {"morning": 0, "afternoon": 0, "evening": 0, "night": 0}
    tag_counts: Counter[str] = Counter()
    weather_buckets: dict[str, dict[str, Any]] = {}
    day_buckets: dict[str, dict[str, Any]] = {}

    # Sort current records chronologically so dominant_emoji tie-breaking is deterministic
    current_records.sort(key=lambda r: (r["local_dt"], r["order_idx"]))

    for idx, rec in enumerate(current_records):
        mood_distribution[rec["emoji"]] += 1
        sentiment_distribution[rec["sentiment_label"]] += 1

        window_key = _time_window_for_hour(rec["local_dt"].hour)
        time_counts[window_key] += 1

        for tag in set(rec["tags"]):
            tag_counts[tag] += 1

        day_key = rec["local_day"].isoformat()
        day_bucket = day_buckets.get(day_key)
        if day_bucket is None:
            day_bucket = {
                "entry_count": 0,
                "word_count": 0,
                "sentiment_sum": 0.0,
                "emojis": {"happy": 0, "neutral": 0, "sad": 0},
                "last_seen": {"happy": -1, "neutral": -1, "sad": -1},
            }
            day_buckets[day_key] = day_bucket

        day_bucket["entry_count"] += 1
        day_bucket["word_count"] += rec["word_count"]
        day_bucket["sentiment_sum"] += rec["sentiment_score"]
        day_bucket["emojis"][rec["emoji"]] += 1
        day_bucket["last_seen"][rec["emoji"]] = idx

        cond = rec["weather_condition"]
        if cond is not None:
            wb = weather_buckets.get(cond)
            if wb is None:
                wb = {
                    "condition": cond,
                    "entry_count": 0,
                    "sentiment_sum": 0.0,
                    "emojis": {"happy": 0, "neutral": 0, "sad": 0},
                    "last_seen": {"happy": -1, "neutral": -1, "sad": -1},
                }
                weather_buckets[cond] = wb
            wb["entry_count"] += 1
            wb["sentiment_sum"] += rec["sentiment_score"]
            wb["emojis"][rec["emoji"]] += 1
            wb["last_seen"][rec["emoji"]] = idx

    active_days = len(day_buckets)

    daily_series: list[dict[str, Any]] = []
    for offset in range(days):
        day_obj = resolved_start + timedelta(days=offset)
        day_key = day_obj.isoformat()
        bucket = day_buckets.get(day_key)
        if bucket is None:
            daily_series.append(
                {
                    "date": day_key,
                    "entry_count": 0,
                    "word_count": 0,
                    "avg_sentiment": None,
                    "dominant_emoji": None,
                }
            )
        else:
            count = bucket["entry_count"]
            daily_series.append(
                {
                    "date": day_key,
                    "entry_count": count,
                    "word_count": bucket["word_count"],
                    "avg_sentiment": round(bucket["sentiment_sum"] / count, 3),
                    "dominant_emoji": _compute_dominant_emoji(
                        bucket["emojis"], bucket["last_seen"]
                    ),
                }
            )

    peak_window: Optional[str] = None
    if total_entries > 0:
        peak_window = max(
            ("morning", "afternoon", "evening", "night"),
            key=lambda w: time_counts[w],
        )

    writing_time_breakdown = {
        "morning": time_counts["morning"],
        "afternoon": time_counts["afternoon"],
        "evening": time_counts["evening"],
        "night": time_counts["night"],
        "peak_window": peak_window,
    }

    keyword_texts = [
        f'{rec["title"] or ""} {rec["content"]}' for rec in current_records
    ]
    top_keywords = extract_keywords(keyword_texts, top_k=10)

    sorted_tags = sorted(tag_counts.items(), key=lambda item: (-item[1], item[0]))
    top_tags = [{"name": name, "count": count} for name, count in sorted_tags[:8]]

    weather_correlations: list[dict[str, Any]] = []
    for wb in weather_buckets.values():
        weather_correlations.append(
            {
                "condition": wb["condition"],
                "entry_count": wb["entry_count"],
                "avg_sentiment": round(wb["sentiment_sum"] / wb["entry_count"], 3),
                "dominant_emoji": _compute_dominant_emoji(wb["emojis"], wb["last_seen"]),
            }
        )
    weather_correlations.sort(
        key=lambda item: (-item["entry_count"], item["condition"].lower())
    )

    wellbeing_state = _classify_wellbeing_state(
        total_entries=total_entries,
        avg_sentiment=avg_sentiment,
        period_phrase=period_phrase,
    )

    insights = _build_insights(
        days=days,
        is_custom=(effective_period == "custom"),
        total_entries=total_entries,
        active_days=active_days,
        total_words=total_words,
        avg_words_per_entry=avg_words_per_entry,
        avg_sentiment=avg_sentiment,
        previous_avg_sentiment=previous_avg_sentiment,
        sentiment_delta=sentiment_delta,
        trend_direction=trend_direction,
        writing_time_breakdown=writing_time_breakdown,
        top_keywords=top_keywords,
        top_tags=top_tags,
        weather_correlations=weather_correlations,
        mood_distribution=mood_distribution,
    )

    return {
        "period": effective_period,
        "days": days,
        "start_date": resolved_start.isoformat(),
        "end_date": resolved_end.isoformat(),
        "total_entries": total_entries,
        "active_days": active_days,
        "total_words": total_words,
        "avg_words_per_entry": avg_words_per_entry,
        "avg_sentiment": avg_sentiment,
        "previous_avg_sentiment": previous_avg_sentiment,
        "sentiment_delta": sentiment_delta,
        "trend_direction": trend_direction,
        "wellbeing_state": wellbeing_state,
        "mood_distribution": mood_distribution,
        "sentiment_distribution": sentiment_distribution,
        "daily_series": daily_series,
        "writing_time_breakdown": writing_time_breakdown,
        "top_keywords": top_keywords,
        "top_tags": top_tags,
        "weather_correlations": weather_correlations,
        "insights": insights,
    }
