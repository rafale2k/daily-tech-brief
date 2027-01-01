"""User preference weights for article ranking and Gemini curation guidance."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

MAX_WEIGHT = 10
MIN_WEIGHT = 0
MAX_ENTRIES = 60
MAX_TERM_LEN = 40


def default_preferences() -> dict[str, Any]:
    return {
        "boost_sources": {},
        "mute_sources": {},
        "boost_tags": {},
        "mute_tags": {},
        "boost_keywords": [],
        "mute_keywords": [],
        "updated_at": "",
    }


def _sanitize_weight_map(raw: Any) -> dict[str, int]:
    if not isinstance(raw, dict):
        return {}
    cleaned: dict[str, int] = {}
    for k, v in raw.items():
        if not isinstance(k, str):
            continue
        key = k.strip()[:MAX_TERM_LEN]
        if not key:
            continue
        try:
            num = int(v)
        except (TypeError, ValueError):
            continue
        num = max(MIN_WEIGHT, min(MAX_WEIGHT, num))
        if num > 0:
            cleaned[key] = num
        if len(cleaned) >= MAX_ENTRIES:
            break
    return cleaned


def _sanitize_term_list(raw: Any) -> list[str]:
    if not isinstance(raw, list):
        return []
    cleaned: list[str] = []
    seen: set[str] = set()
    for item in raw:
        if not isinstance(item, str):
            continue
        term = item.strip()[:MAX_TERM_LEN]
        low = term.lower()
        if term and low not in seen:
            seen.add(low)
            cleaned.append(term)
        if len(cleaned) >= MAX_ENTRIES:
            break
    return cleaned


def sanitize_preferences(raw: Any) -> dict[str, Any]:
    """Validate and clamp untrusted preference JSON to safe bounds."""
    if not isinstance(raw, dict):
        return default_preferences()
    return {
        "boost_sources": _sanitize_weight_map(raw.get("boost_sources")),
        "mute_sources": _sanitize_weight_map(raw.get("mute_sources")),
        "boost_tags": _sanitize_weight_map(raw.get("boost_tags")),
        "mute_tags": _sanitize_weight_map(raw.get("mute_tags")),
        "boost_keywords": _sanitize_term_list(raw.get("boost_keywords")),
        "mute_keywords": _sanitize_term_list(raw.get("mute_keywords")),
        "updated_at": str(raw.get("updated_at") or "")[:40],
    }


def load_preferences(path: Path | None) -> dict[str, Any]:
    if path is None or not path.exists():
        return default_preferences()
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return default_preferences()
    return sanitize_preferences(raw)


def score_article_preference(
    *,
    source: str,
    title: str,
    excerpt: str = "",
    tags: list[str] | None = None,
    prefs: dict[str, Any] | None = None,
) -> int:
    """Compute a bounded preference score (positive = preferred, negative = muted)."""
    if not prefs:
        return 0

    score = 0
    src_low = source.strip().lower()
    for k, w in prefs.get("boost_sources", {}).items():
        if k.lower() == src_low:
            score += int(w) * 2
    for k, w in prefs.get("mute_sources", {}).items():
        if k.lower() == src_low:
            score -= int(w) * 2

    haystack = f"{title} {excerpt}".lower()
    tag_lows = {t.strip().lower() for t in (tags or []) if isinstance(t, str)}

    for k, w in prefs.get("boost_tags", {}).items():
        kl = k.lower()
        if kl in tag_lows or kl in haystack:
            score += int(w)
    for k, w in prefs.get("mute_tags", {}).items():
        kl = k.lower()
        if kl in tag_lows or kl in haystack:
            score -= int(w)

    for kw in prefs.get("boost_keywords", []):
        if kw.lower() in haystack:
            score += 3
    for kw in prefs.get("mute_keywords", []):
        if kw.lower() in haystack:
            score -= 3

    return max(-50, min(50, score))


def format_preferences_for_prompt(prefs: dict[str, Any] | None) -> str:
    """Render concise Japanese preference guidance for Gemini summarization prompts."""
    if not prefs:
        return ""
    parts: list[str] = []

    boost_src = sorted(prefs.get("boost_sources", {}).items(), key=lambda x: x[1], reverse=True)[:8]
    mute_src = sorted(prefs.get("mute_sources", {}).items(), key=lambda x: x[1], reverse=True)[:8]
    boost_tags = sorted(prefs.get("boost_tags", {}).items(), key=lambda x: x[1], reverse=True)[:12]
    mute_tags = sorted(prefs.get("mute_tags", {}).items(), key=lambda x: x[1], reverse=True)[:12]
    boost_kw = prefs.get("boost_keywords", [])[:12]
    mute_kw = prefs.get("mute_keywords", [])[:12]

    if boost_src or boost_tags or boost_kw:
        likes = [k for k, _ in boost_src] + [k for k, _ in boost_tags] + list(boost_kw)
        parts.append("・読者が『もっと読みたい』傾向: " + "、".join(likes[:16]))
    if mute_src or mute_tags or mute_kw:
        dislikes = [k for k, _ in mute_src] + [k for k, _ in mute_tags] + list(mute_kw)
        parts.append("・読者が『あまり読みたくない』傾向: " + "、".join(dislikes[:16]))

    if not parts:
        return ""
    return (
        "読者の興味プロファイル（重要度 importance とハイライト選定の参考にしてください。事実の要約自体は歪めないでください）:\n"
        + "\n".join(parts)
    )
