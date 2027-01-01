"""Static data archive & RSS feed writer for GitHub Pages."""

from __future__ import annotations

import datetime as dt
import email.utils
import json
import re
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

DATE_SLUG_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def safe_resolve_child(base_dir: Path, filename: str) -> Path:
    """Resolve a filename strictly inside base_dir, preventing path traversal."""
    if "/" in filename or "\\" in filename or ".." in filename:
        raise ValueError(f"Invalid filename: {filename}")
    base_resolved = base_dir.resolve()
    target = (base_resolved / filename).resolve()
    if not str(target).startswith(str(base_resolved) + "/") and target != base_resolved:
        raise ValueError(f"Path escapes base directory: {filename}")
    return target


def load_seen_state(data_dir: Path, retention_days: int = 90) -> dict[str, str]:
    """Load deduplication map {article_id: YYYY-MM-DD} and prune expired entries."""
    state_path = safe_resolve_child(data_dir, "seen.json")
    if not state_path.exists():
        return {}
    try:
        raw = json.loads(state_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    if not isinstance(raw, dict):
        return {}

    cutoff = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=retention_days)).date()
    pruned: dict[str, str] = {}
    for art_id, date_str in raw.items():
        if not isinstance(art_id, str) or not isinstance(date_str, str):
            continue
        if not DATE_SLUG_RE.match(date_str):
            continue
        try:
            d = dt.date.fromisoformat(date_str)
        except ValueError:
            continue
        if d >= cutoff:
            pruned[art_id] = date_str
    return pruned


def save_seen_state(data_dir: Path, seen: dict[str, str]) -> None:
    data_dir.mkdir(parents=True, exist_ok=True)
    state_path = safe_resolve_child(data_dir, "seen.json")
    state_path.write_text(
        json.dumps(seen, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )


def write_edition_and_index(
    docs_dir: Path,
    edition: dict[str, Any],
    *,
    max_archive_days: int = 90,
) -> Path:
    """Write docs/data/YYYY-MM-DD.json, update docs/data/index.json, and build docs/feed.xml."""
    date_slug = str(edition["date"])
    if not DATE_SLUG_RE.match(date_slug):
        raise ValueError(f"Invalid edition date slug: {date_slug}")

    data_dir = docs_dir / "data"
    data_dir.mkdir(parents=True, exist_ok=True)

    edition_path = safe_resolve_child(data_dir, f"{date_slug}.json")
    edition_path.write_text(
        json.dumps(edition, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    # Rebuild archive index from existing YYYY-MM-DD.json files
    editions_meta: list[dict[str, Any]] = []
    for candidate in sorted(data_dir.glob("????-??-??.json"), reverse=True):
        slug = candidate.stem
        if not DATE_SLUG_RE.match(slug):
            continue
        try:
            doc = json.loads(candidate.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        counts = {
            cat_id: len(cat_data.get("articles", []))
            for cat_id, cat_data in (doc.get("sections") or {}).items()
            if isinstance(cat_data, dict)
        }
        editions_meta.append(
            {
                "date": slug,
                "headline": str(doc.get("headline") or f"{slug} のニュース"),
                "total": sum(counts.values()),
                "counts": counts,
                "generated_at": str(doc.get("generated_at") or ""),
            }
        )

    editions_meta = editions_meta[:max_archive_days]
    index_payload = {
        "latest": editions_meta[0]["date"] if editions_meta else date_slug,
        "updated_at": edition.get("generated_at", ""),
        "editions": editions_meta,
    }
    index_path = safe_resolve_child(data_dir, "index.json")
    index_path.write_text(
        json.dumps(index_payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    write_rss_feed(docs_dir, edition)
    return edition_path


def write_rss_feed(docs_dir: Path, edition: dict[str, Any]) -> Path:
    """Write a safe XML RSS 2.0 feed of the latest Japanese digest at docs/feed.xml."""
    rss = ET.Element("rss", attrib={"version": "2.0"})
    channel = ET.SubElement(rss, "channel")
    ET.SubElement(channel, "title").text = "Daily Tech Brief（AI / IT / セキュリティ日刊）"
    ET.SubElement(channel, "description").text = str(edition.get("headline") or "毎日のAI・IT・セキュリティ日本語ダイジェスト")
    ET.SubElement(channel, "language").text = "ja"
    ET.SubElement(channel, "lastBuildDate").text = email.utils.format_datetime(
        dt.datetime.now(dt.timezone.utc)
    )

    for sec in (edition.get("sections") or {}).values():
        if not isinstance(sec, dict):
            continue
        label = str(sec.get("label") or "")
        for art in sec.get("articles", []):
            item = ET.SubElement(channel, "item")
            ET.SubElement(item, "title").text = f"[{label}] {art.get('title_ja', '')}"
            ET.SubElement(item, "link").text = str(art.get("url", ""))
            ET.SubElement(item, "guid").text = str(art.get("id", ""))
            summary = str(art.get("summary_ja", ""))
            why = str(art.get("why_it_matters", ""))
            ET.SubElement(item, "description").text = f"{summary}\n注目点: {why}" if why else summary

    tree = ET.ElementTree(rss)
    ET.indent(tree, space="  ")
    feed_path = safe_resolve_child(docs_dir, "feed.xml")
    tree.write(feed_path, encoding="utf-8", xml_declaration=True)
    return feed_path
