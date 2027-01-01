"""Unit and security verification tests for Daily Tech Brief."""

from __future__ import annotations

import datetime as dt
import json
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "scripts"))

from feeds import (  # noqa: E402
    article_id_from_url,
    clean_plain_text,
    extract_primary_text_from_html,
    normalize_url_for_dedup,
    parse_feed_xml,
    validate_http_url,
)
from site_builder import (  # noqa: E402
    load_seen_state,
    safe_resolve_child,
    save_seen_state,
    write_edition_and_index,
)
from summarizer import extract_interaction_output_text, summarize_category  # noqa: E402


class SecurityAndParsingTests(unittest.TestCase):
    def test_validate_http_url_rejects_dangerous_schemes(self) -> None:
        self.assertIsNone(validate_http_url("javascript:alert(1)"))
        self.assertIsNone(validate_http_url("data:text/html,<script>alert(1)</script>"))
        self.assertIsNone(validate_http_url("file:///etc/passwd"))
        self.assertIsNone(validate_http_url("https://user:pass@example.com/feed"))
        self.assertIsNone(validate_http_url("http://example.com/feed", require_https=True))
        self.assertEqual(
            validate_http_url("https://example.com/post?id=1", require_https=True),
            "https://example.com/post?id=1",
        )

    def test_url_dedup_strips_tracking_params(self) -> None:
        a = "https://example.com/article/?utm_source=x&utm_medium=social&id=42#top"
        b = "https://EXAMPLE.COM/article?id=42"
        self.assertEqual(normalize_url_for_dedup(a), normalize_url_for_dedup(b))
        self.assertEqual(article_id_from_url(a), article_id_from_url(b))

    def test_parse_feed_rejects_doctype_xxe(self) -> None:
        malicious = (
            b'<?xml version="1.0"?>'
            b'<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>'
            b"<rss><channel><item><title>&xxe;</title><link>https://example.com</link></item></channel></rss>"
        )
        with self.assertRaises(ValueError):
            parse_feed_xml(malicious, category="security", source="Test", lang="en")

    def test_parse_rss_atom_and_rdf_and_strip_html(self) -> None:
        rss = (
            b'<?xml version="1.0" encoding="UTF-8"?>'
            b"<rss version=\"2.0\"><channel>"
            b"<item><title>&lt;script&gt;alert(1)&lt;/script&gt; New CVE</title>"
            b"<link>https://example.com/cve-1</link>"
            b"<description>&lt;p&gt;Details &lt;b&gt;here&lt;/b&gt;&lt;/p&gt;</description>"
            b"<pubDate>Fri, 01 Jan 2027 10:00:00 GMT</pubDate></item>"
            b"<item><title>Bad Link</title><link>javascript:alert(1)</link></item>"
            b"</channel></rss>"
        )
        items = parse_feed_xml(rss, category="security", source="SecFeed", lang="en")
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0].url, "https://example.com/cve-1")
        self.assertNotIn("<script>", items[0].title)
        self.assertEqual(items[0].excerpt, "Details here")

        atom = (
            b'<?xml version="1.0" encoding="UTF-8"?>'
            b'<feed xmlns="http://www.w3.org/2005/Atom">'
            b'<entry><title>Atom Post</title><link rel="alternate" href="https://example.com/atom"/>'
            b"<updated>2027-01-01T12:00:00Z</updated><summary>Hello Atom</summary></entry>"
            b"</feed>"
        )
        atom_items = parse_feed_xml(atom, category="ai", source="AtomFeed", lang="en")
        self.assertEqual(len(atom_items), 1)
        self.assertEqual(atom_items[0].title, "Atom Post")

        rdf = (
            b'<?xml version="1.0" encoding="UTF-8"?>'
            b'<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" '
            b'xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">'
            b"<item><title>JPCERT Alert</title><link>https://www.jpcert.or.jp/at/2027/at270001.html</link>"
            b"<dc:date>2027-01-01T09:00:00+09:00</dc:date></item>"
            b"</rdf:RDF>"
        )
        rdf_items = parse_feed_xml(rdf, category="security", source="JPCERT", lang="ja")
        self.assertEqual(len(rdf_items), 1)
        self.assertEqual(rdf_items[0].title, "JPCERT Alert")

    def test_clean_plain_text_removes_markup(self) -> None:
        self.assertEqual(clean_plain_text("<div>Hello <b>World</b></div>"), "Hello World")

    def test_safe_resolve_child_blocks_traversal(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            with self.assertRaises(ValueError):
                safe_resolve_child(base, "../escape.json")
            with self.assertRaises(ValueError):
                safe_resolve_child(base, "sub/file.json")

    def test_extract_interaction_output_text(self) -> None:
        resp = {
            "steps": [
                {"type": "thought", "summary": "thinking..."},
                {
                    "type": "model_output",
                    "content": [{"type": "text", "text": '{"ok": true}'}],
                },
            ]
        }
        self.assertEqual(extract_interaction_output_text(resp), '{"ok": true}')

    def test_archive_write_and_seen_pruning(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            docs_dir = Path(tmp)
            data_dir = docs_dir / "data"
            today = dt.datetime.now(dt.timezone.utc).date().isoformat()
            old = (dt.datetime.now(dt.timezone.utc).date() - dt.timedelta(days=120)).isoformat()
            save_seen_state(data_dir, {"fresh": today, "expired": old})
            loaded = load_seen_state(data_dir, retention_days=90)
            self.assertIn("fresh", loaded)
            self.assertNotIn("expired", loaded)

            edition = {
                "date": "2027-01-02",
                "timezone": "Asia/Tokyo",
                "generated_at": "2027-01-02T07:00:00+09:00",
                "headline": "テスト見出し",
                "highlights": ["ポイント1"],
                "total_articles": 1,
                "sections": {
                    "ai": {
                        "id": "ai",
                        "label": "AI",
                        "lead": "AIリード",
                        "articles": [
                            {
                                "id": "abc123",
                                "category": "ai",
                                "source": "TestSource",
                                "url": "https://example.com/1",
                                "title_ja": "テスト記事",
                                "summary_ja": "テスト要約",
                                "why_it_matters": "重要点",
                                "importance": "high",
                                "tags": ["AI"],
                            }
                        ],
                    }
                },
            }
            write_edition_and_index(docs_dir, edition)
            index = json.loads((data_dir / "index.json").read_text(encoding="utf-8"))
            self.assertEqual(index["latest"], "2027-01-02")
            self.assertTrue((docs_dir / "feed.xml").exists())

    def test_frontend_has_no_innerhtml_or_inline_script(self) -> None:
        app_js = (REPO_ROOT / "docs" / "assets" / "app.js").read_text(encoding="utf-8")
        index_html = (REPO_ROOT / "docs" / "index.html").read_text(encoding="utf-8")
        for forbidden in ("innerHTML", "outerHTML", "insertAdjacentHTML", "document.write"):
            self.assertNotIn(forbidden, app_js)
        self.assertIn("Content-Security-Policy", index_html)
        self.assertNotIn("unsafe-inline", index_html)

    def test_summarize_category_no_ai_fallback(self) -> None:
        rss = (
            b'<?xml version="1.0" encoding="UTF-8"?>'
            b"<rss version=\"2.0\"><channel>"
            b"<item><title>AI News</title><link>https://example.com/ai</link>"
            b"<description>Summary text</description></item></channel></rss>"
        )
        raw = parse_feed_xml(rss, category="ai", source="TestAI", lang="en")
        lead, items, note = summarize_category(
            category_id="ai", category_label="AI", articles=raw, use_ai=False
        )
        self.assertIn("AI", lead)
        self.assertEqual(len(items), 1)
        self.assertIsNone(note)

    def test_source_diversity_round_robin(self) -> None:
        from collect_and_build import collect_articles
        from feeds import RawArticle
        from unittest import mock

        noisy = [
            RawArticle(f"n{i}", "ai", "NoisyFeed", "ja", f"N{i}", f"https://n.example/{i}", f"2027-01-02T0{i}:00:00Z", "")
            for i in range(1, 6)
        ]
        official = [
            RawArticle("o1", "ai", "OfficialBlog", "en", "O1", "https://o.example/1", "2027-01-01T01:00:00Z", "")
        ]
        cfg = {
            "lookback_hours": 168,
            "max_items_per_category": 3,
            "categories": [{"id": "ai", "label": "AI"}],
            "sources": [{"name": "NoisyFeed"}, {"name": "OfficialBlog"}],
        }
        with mock.patch("collect_and_build.fetch_feed", side_effect=[(noisy, None), (official, None)]):
            grouped, warnings = collect_articles(cfg, seen={}, ignore_seen=True)
        self.assertEqual(warnings, [])
        sources_picked = {a.source for a in grouped["ai"]}
        self.assertEqual(sources_picked, {"NoisyFeed", "OfficialBlog"})

    def test_extract_primary_text_from_html_strips_scripts_and_nav(self) -> None:
        sample = (
            "<html><head><style>.x{color:red}</style><script>alert(1)</script></head>"
            "<body><nav>Home About Contact Menu Navigation Links Here</nav>"
            "<article><p>This is a primary source paragraph describing a major AI release in detail.</p>"
            "<script>evil()</script>"
            "<p>Second paragraph explains concrete benchmark improvements and security mitigations.</p></article>"
            "<footer>Copyright 2027 Example Corp All Rights Reserved</footer></body></html>"
        )
        extracted = extract_primary_text_from_html(sample)
        self.assertIn("major AI release", extracted)
        self.assertIn("security mitigations", extracted)
        self.assertNotIn("alert(1)", extracted)
        self.assertNotIn("evil()", extracted)
        self.assertNotIn("Home About", extracted)

    def test_preference_scoring_and_clamping(self) -> None:
        from preferences import (
            format_preferences_for_prompt,
            sanitize_preferences,
            score_article_preference,
        )

        prefs = sanitize_preferences(
            {
                "boost_sources": {"Zenn AI": 99},
                "mute_sources": {"Noisy": 2},
                "boost_tags": {"エージェント": 3},
                "mute_tags": {"暗号資産": 4},
                "boost_keywords": ["Rust"],
                "mute_keywords": ["広告"],
            }
        )
        self.assertEqual(prefs["boost_sources"]["Zenn AI"], 10)  # clamped
        high = score_article_preference(
            source="Zenn AI",
            title="Rustで作るAIエージェント基盤",
            tags=["エージェント"],
            prefs=prefs,
        )
        low = score_article_preference(
            source="Noisy",
            title="暗号資産の広告まとめ",
            tags=["暗号資産"],
            prefs=prefs,
        )
        self.assertGreater(high, 0)
        self.assertLess(low, 0)
        prompt_text = format_preferences_for_prompt(prefs)
        self.assertIn("もっと読みたい", prompt_text)
        self.assertIn("あまり読みたくない", prompt_text)


if __name__ == "__main__":
    unittest.main()
