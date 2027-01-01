#!/usr/bin/env python3
"""Daily AI / IT / Security news collector, Japanese summarizer, and static archive builder."""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import json
import sys
from pathlib import Path
from zoneinfo import ZoneInfo

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent
sys.path.insert(0, str(SCRIPT_DIR))

from feeds import RawArticle, enrich_article_with_primary_source, fetch_feed  # noqa: E402
from preferences import load_preferences, score_article_preference  # noqa: E402
from site_builder import load_seen_state, safe_resolve_child, save_seen_state, write_edition_and_index  # noqa: E402
from summarizer import summarize_category, summarize_daily_overview  # noqa: E402


def collect_articles(
    config: dict,
    *,
    seen: dict[str, str],
    ignore_seen: bool = False,
    prefs: dict | None = None,
) -> tuple[dict[str, list[RawArticle]], list[str]]:
    """Fetch all configured feeds in parallel, deduplicate, and group by category."""
    lookback_hours = int(config.get("lookback_hours", 48))
    max_per_cat = int(config.get("max_items_per_category", 8))
    cutoff_utc = dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=lookback_hours)

    grouped: dict[str, list[RawArticle]] = {
        c["id"]: [] for c in config.get("categories", [])
    }
    warnings: list[str] = []
    sources = config.get("sources", [])

    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        futures = [
            pool.submit(fetch_feed, src, cutoff_utc=cutoff_utc) for src in sources
        ]
        for fut in concurrent.futures.as_completed(futures):
            items, err = fut.result()
            if err:
                warnings.append(err)
            for art in items:
                if not ignore_seen and art.id in seen:
                    continue
                grouped.setdefault(art.category, []).append(art)

    # Deduplicate across feeds and round-robin across sources so high-frequency feeds
    # do not crowd out slower official blogs / security advisories.
    final_grouped: dict[str, list[RawArticle]] = {}
    global_seen: set[str] = set()
    for cat_id, items in grouped.items():
        by_source: dict[str, list[RawArticle]] = {}
        for art in sorted(items, key=lambda x: x.published_at, reverse=True):
            if art.id in global_seen:
                continue
            global_seen.add(art.id)
            by_source.setdefault(art.source, []).append(art)

        # Order sources by preference score first, then newest article, and interleave round-robin
        for q in by_source.values():
            q.sort(
                key=lambda a: (
                    score_article_preference(
                        source=a.source, title=a.title, excerpt=a.excerpt, prefs=prefs
                    ),
                    a.published_at,
                ),
                reverse=True,
            )
        source_queues = sorted(
            by_source.values(),
            key=lambda q: (
                score_article_preference(
                    source=q[0].source, title=q[0].title, excerpt=q[0].excerpt, prefs=prefs
                ),
                q[0].published_at,
            ),
            reverse=True,
        )
        picked: list[RawArticle] = []
        round_idx = 0
        while len(picked) < max_per_cat:
            added_any = False
            for q in source_queues:
                if round_idx < len(q):
                    picked.append(q[round_idx])
                    added_any = True
                    if len(picked) >= max_per_cat:
                        break
            if not added_any:
                break
            round_idx += 1
        final_grouped[cat_id] = picked

    return final_grouped, warnings


def run_pipeline(
    *,
    config_path: Path,
    docs_dir: Path,
    prefs_path: Path | None = None,
    use_ai: bool = True,
    ignore_seen: bool = False,
) -> dict:
    config = json.loads(config_path.read_text(encoding="utf-8"))
    prefs = load_preferences(prefs_path)
    tz_name = str(config.get("timezone", "Asia/Tokyo"))
    tz = ZoneInfo(tz_name)
    now_local = dt.datetime.now(tz)
    date_slug = now_local.strftime("%Y-%m-%d")

    data_dir = docs_dir / "data"
    retention_days = int(config.get("archive_retention_days", 90))
    seen = load_seen_state(data_dir, retention_days=retention_days)

    grouped_raw, feed_warnings = collect_articles(
        config, seen=seen, ignore_seen=ignore_seen, prefs=prefs
    )

    # Enrich selected articles with primary-source page body text in parallel
    flat_refs: list[tuple[str, int, RawArticle]] = [
        (cat_id, idx, art)
        for cat_id, items in grouped_raw.items()
        for idx, art in enumerate(items)
    ]
    if flat_refs:
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            future_to_ref = {
                pool.submit(enrich_article_with_primary_source, art): (cat_id, idx)
                for cat_id, idx, art in flat_refs
            }
            for fut in concurrent.futures.as_completed(future_to_ref):
                cat_id, idx = future_to_ref[fut]
                grouped_raw[cat_id][idx] = fut.result()

    sections: dict[str, dict] = {}
    all_articles: list[dict] = []
    notes: list[str] = list(feed_warnings)
    categories = config.get("categories", [])

    # Summarize all categories in parallel to minimize total wall time
    cat_results: dict[str, tuple[str, list[dict], str | None]] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, len(categories))) as pool:
        future_map = {
            pool.submit(
                summarize_category,
                category_id=cat["id"],
                category_label=cat["label"],
                articles=grouped_raw.get(cat["id"], []),
                use_ai=use_ai,
                prefs=prefs,
            ): cat
            for cat in categories
        }
        for fut in concurrent.futures.as_completed(future_map):
            cat = future_map[fut]
            cat_results[cat["id"]] = fut.result()

    for cat in categories:
        cat_id = cat["id"]
        cat_label = cat["label"]
        lead, summarized, note = cat_results[cat_id]
        if note:
            notes.append(f"[{cat_label}] {note}")
        sections[cat_id] = {
            "id": cat_id,
            "label": cat_label,
            "description": cat.get("description", ""),
            "lead": lead,
            "articles": summarized,
        }
        all_articles.extend(summarized)
        for art in summarized:
            seen[art["id"]] = date_slug

    headline, highlights = summarize_daily_overview(
        date_label=date_slug,
        all_articles=all_articles,
        use_ai=use_ai,
        prefs=prefs,
    )

    edition = {
        "date": date_slug,
        "timezone": tz_name,
        "generated_at": now_local.isoformat(timespec="seconds"),
        "headline": headline,
        "highlights": highlights,
        "total_articles": len(all_articles),
        "sections": sections,
        "diagnostics": {
            "feed_warnings": feed_warnings,
            "ai_enabled": use_ai,
            "notes": notes,
        },
    }

    existing_edition_path = safe_resolve_child(data_dir, f"{date_slug}.json")
    prefs_out = safe_resolve_child(data_dir, "preferences.json")
    data_dir.mkdir(parents=True, exist_ok=True)
    prefs_out.write_text(
        json.dumps(prefs, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    if not all_articles and existing_edition_path.exists() and not ignore_seen:
        # Preserve today's already-generated edition instead of overwriting with 0 items
        return json.loads(existing_edition_path.read_text(encoding="utf-8"))

    write_edition_and_index(
        docs_dir,
        edition,
        max_archive_days=retention_days,
    )
    save_seen_state(data_dir, seen)
    return edition


def main() -> int:
    parser = argparse.ArgumentParser(description="Build daily AI/IT/Security Japanese news brief.")
    parser.add_argument(
        "--config",
        type=Path,
        default=REPO_ROOT / "config" / "sources.json",
        help="Path to sources.json",
    )
    parser.add_argument(
        "--prefs",
        type=Path,
        default=REPO_ROOT / "config" / "preferences.json",
        help="Path to preferences.json",
    )
    parser.add_argument(
        "--docs-dir",
        type=Path,
        default=REPO_ROOT / "docs",
        help="Output static site directory",
    )
    parser.add_argument(
        "--no-ai",
        action="store_true",
        help="Skip Gemini API summarization and emit original excerpts",
    )
    parser.add_argument(
        "--ignore-seen",
        action="store_true",
        help="Ignore previously collected article IDs (useful for manual rebuilds)",
    )
    args = parser.parse_args()

    edition = run_pipeline(
        config_path=args.config,
        docs_dir=args.docs_dir,
        prefs_path=args.prefs,
        use_ai=not args.no_ai,
        ignore_seen=args.ignore_seen,
    )
    print(
        f"Built {edition['date']} edition: {edition['total_articles']} articles "
        f"(warnings: {len(edition['diagnostics']['feed_warnings'])})"
    )
    for w in edition["diagnostics"]["feed_warnings"]:
        print(f"  WARN: {w}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
