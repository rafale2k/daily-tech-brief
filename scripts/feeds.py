"""Secure RSS / Atom / RDF feed fetcher and parser using Python stdlib only."""

from __future__ import annotations

import datetime as dt
import email.utils
import hashlib
import html
import re
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from typing import Any

MAX_FEED_BYTES = 2 * 1024 * 1024  # 2 MiB hard cap per feed
MAX_ARTICLE_BYTES = 1 * 1024 * 1024  # 1 MiB hard cap per article page
REQUEST_TIMEOUT_SEC = 15
ARTICLE_TIMEOUT_SEC = 10
USER_AGENT = "DailyTechBriefBot/1.0 (+https://github.com/daily-tech-brief)"

_UNSAFE_XML_PATTERN = re.compile(rb"<!(?:DOCTYPE|ENTITY)\b", re.IGNORECASE)
_NOISE_BLOCK_PATTERN = re.compile(
    r"<(script|style|noscript|svg|nav|header|footer|aside|form)\b[^>]*>.*?</\1>",
    re.IGNORECASE | re.DOTALL,
)
_ARTICLE_CONTAINER_PATTERN = re.compile(
    r"<(article|main)\b[^>]*>(.*?)</\1>",
    re.IGNORECASE | re.DOTALL,
)
_PARAGRAPH_PATTERN = re.compile(r"<p\b[^>]*>(.*?)</p>", re.IGNORECASE | re.DOTALL)
_META_DESC_PATTERN = re.compile(
    r'<meta\b[^>]*(?:name=["\'](?:description|twitter:description)["\']|property=["\']og:description["\'])[^>]*content=["\']([^"\']+)["\']',
    re.IGNORECASE,
)
_HTML_TAG_PATTERN = re.compile(r"<[^>]+>")
_WHITESPACE_PATTERN = re.compile(r"\s+")
_TRACKING_PARAM_PREFIXES = ("utm_", "fbclid", "gclid", "mc_cid", "mc_eid", "ref")


@dataclass(frozen=True)
class RawArticle:
    """Normalized untrusted article extracted from an RSS/Atom/RDF feed."""

    id: str
    category: str
    source: str
    lang: str
    title: str
    url: str
    published_at: str
    excerpt: str
    body_text: str = ""


def validate_http_url(url: str, *, require_https: bool = False) -> str | None:
    """Validate URL against strict http(s) scheme allow-list and strip whitespace."""
    if not isinstance(url, str):
        return None
    cleaned = url.strip()
    if not cleaned or len(cleaned) > 2048:
        return None
    try:
        parsed = urllib.parse.urlsplit(cleaned)
    except ValueError:
        return None

    allowed_schemes = ("https",) if require_https else ("https", "http")
    if parsed.scheme.lower() not in allowed_schemes:
        return None
    if not parsed.netloc or parsed.username or parsed.password:
        return None
    return cleaned


def normalize_url_for_dedup(url: str) -> str:
    """Strip common tracking query parameters and fragments for deduplication."""
    parsed = urllib.parse.urlsplit(url)
    kept_params = [
        (k, v)
        for k, v in urllib.parse.parse_qsl(parsed.query, keep_blank_values=False)
        if not k.lower().startswith(_TRACKING_PARAM_PREFIXES)
    ]
    clean_query = urllib.parse.urlencode(kept_params, doseq=True)
    path = parsed.path.rstrip("/") or "/"
    return urllib.parse.urlunsplit(
        (parsed.scheme.lower(), parsed.netloc.lower(), path, clean_query, "")
    )


def article_id_from_url(url: str) -> str:
    """Generate deterministic short ID from a normalized article URL."""
    canonical = normalize_url_for_dedup(url)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:16]


def clean_plain_text(raw: str | None, *, max_len: int = 420) -> str:
    """Strip HTML tags, unescape entities, and normalize whitespace."""
    if not raw:
        return ""
    # Unescape once before and after stripping tags to handle double-encoded feeds safely.
    text = html.unescape(raw)
    text = _HTML_TAG_PATTERN.sub(" ", text)
    text = html.unescape(text)
    text = _WHITESPACE_PATTERN.sub(" ", text).strip()
    if len(text) > max_len:
        return text[: max_len - 1].rstrip() + "…"
    return text


def parse_timestamp(raw: str | None) -> dt.datetime | None:
    """Parse RFC 2822 or ISO 8601 timestamps into timezone-aware UTC datetimes."""
    if not raw:
        return None
    value = raw.strip()
    if not value:
        return None

    # ISO 8601 (Atom / RDF dc:date)
    iso_candidate = value.replace("Z", "+00:00")
    try:
        parsed = dt.datetime.fromisoformat(iso_candidate)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=dt.timezone.utc)
        return parsed.astimezone(dt.timezone.utc)
    except ValueError:
        pass

    # RFC 2822 (RSS 2.0 pubDate)
    try:
        parsed = email.utils.parsedate_to_datetime(value)
        if parsed is not None:
            if parsed.tzinfo is None:
                parsed = parsed.replace(tzinfo=dt.timezone.utc)
            return parsed.astimezone(dt.timezone.utc)
    except (TypeError, ValueError):
        pass

    return None


def _local_name(tag: str) -> str:
    if "}" in tag:
        return tag.rsplit("}", 1)[1].lower()
    return tag.lower()


def _child_text(elem: ET.Element, names: tuple[str, ...]) -> str:
    for child in elem:
        if _local_name(child.tag) in names:
            text = "".join(child.itertext()).strip()
            if text:
                return text
    return ""


def _extract_atom_link(entry: ET.Element) -> str:
    fallback = ""
    for child in entry:
        if _local_name(child.tag) != "link":
            continue
        href = (child.attrib.get("href") or "").strip()
        rel = (child.attrib.get("rel") or "alternate").strip().lower()
        if href:
            if rel == "alternate":
                return href
            if not fallback:
                fallback = href
        elif child.text and not fallback:
            fallback = child.text.strip()
    return fallback


def parse_feed_xml(
    xml_bytes: bytes,
    *,
    category: str,
    source: str,
    lang: str,
    max_items: int = 5,
    cutoff_utc: dt.datetime | None = None,
) -> list[RawArticle]:
    """Parse RSS 2.0, Atom, or RSS 1.0/RDF XML safely without DTD/entity expansion."""
    if not xml_bytes or len(xml_bytes) > MAX_FEED_BYTES:
        raise ValueError("Feed payload is empty or exceeds size limit.")
    if _UNSAFE_XML_PATTERN.search(xml_bytes):
        raise ValueError("Rejected XML containing DOCTYPE or ENTITY declaration.")

    root = ET.fromstring(xml_bytes)
    root_name = _local_name(root.tag)

    entries: list[ET.Element] = []
    if root_name == "feed":
        entries = [el for el in root if _local_name(el.tag) == "entry"]
    elif root_name == "rss":
        channel = next((el for el in root if _local_name(el.tag) == "channel"), None)
        if channel is not None:
            entries = [el for el in channel if _local_name(el.tag) == "item"]
    elif root_name == "rdf":
        entries = [el for el in root if _local_name(el.tag) == "item"]
    else:
        entries = [
            el for el in root.iter() if _local_name(el.tag) in ("item", "entry")
        ]

    articles: list[RawArticle] = []
    seen_local: set[str] = set()
    now_utc = dt.datetime.now(dt.timezone.utc)

    for entry in entries:
        raw_title = _child_text(entry, ("title",))
        raw_link = (
            _extract_atom_link(entry)
            if root_name == "feed"
            else _child_text(entry, ("link",))
        )
        valid_url = validate_http_url(raw_link, require_https=False)
        title = clean_plain_text(raw_title, max_len=200)
        if not title or not valid_url:
            continue

        raw_date = _child_text(entry, ("published", "updated", "pubdate", "date"))
        published_dt = parse_timestamp(raw_date)
        if cutoff_utc is not None and published_dt is not None:
            if published_dt < cutoff_utc:
                continue

        raw_excerpt = _child_text(entry, ("summary", "description", "encoded", "content"))
        excerpt = clean_plain_text(raw_excerpt, max_len=420)

        art_id = article_id_from_url(valid_url)
        if art_id in seen_local:
            continue
        seen_local.add(art_id)

        iso_ts = (published_dt or now_utc).isoformat().replace("+00:00", "Z")
        articles.append(
            RawArticle(
                id=art_id,
                category=category,
                source=source,
                lang=lang,
                title=title,
                url=valid_url,
                published_at=iso_ts,
                excerpt=excerpt,
            )
        )
        if len(articles) >= max_items:
            break

    return articles


def fetch_feed(
    source_cfg: dict[str, Any],
    *,
    cutoff_utc: dt.datetime | None = None,
) -> tuple[list[RawArticle], str | None]:
    """Fetch and parse a single configured HTTPS feed with size and timeout guards."""
    url = validate_http_url(str(source_cfg.get("url", "")), require_https=True)
    name = str(source_cfg.get("name", "Unknown"))
    category = str(source_cfg.get("category", "it"))
    lang = str(source_cfg.get("lang", "en"))
    max_items = int(source_cfg.get("max_items", 4))

    if not url:
        return [], f"{name}: invalid or non-HTTPS feed URL"

    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.1",
        },
        method="GET",
    )

    try:
        with urllib.request.urlopen(req, timeout=REQUEST_TIMEOUT_SEC) as resp:
            final_url = validate_http_url(resp.geturl(), require_https=True)
            if not final_url:
                return [], f"{name}: redirected to non-HTTPS URL"
            payload = resp.read(MAX_FEED_BYTES + 1)
            if len(payload) > MAX_FEED_BYTES:
                return [], f"{name}: feed exceeded {MAX_FEED_BYTES} bytes"
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        return [], f"{name}: fetch failed ({type(exc).__name__})"

    try:
        items = parse_feed_xml(
            payload,
            category=category,
            source=name,
            lang=lang,
            max_items=max_items,
            cutoff_utc=cutoff_utc,
        )
    except (ET.ParseError, ValueError) as exc:
        return [], f"{name}: XML parse failed ({exc})"

    return items, None


def extract_primary_text_from_html(raw_html: str, *, max_len: int = 1800) -> str:
    """Extract clean article body text from untrusted HTML safely."""
    if not raw_html:
        return ""
    stripped = _NOISE_BLOCK_PATTERN.sub(" ", raw_html)

    container_match = _ARTICLE_CONTAINER_PATTERN.search(stripped)
    scope = container_match.group(2) if container_match else stripped

    paragraphs = [
        clean_plain_text(p, max_len=500)
        for p in _PARAGRAPH_PATTERN.findall(scope)
    ]
    meaningful = [p for p in paragraphs if len(p) >= 35]
    if meaningful:
        joined = " ".join(meaningful)
        if len(joined) > max_len:
            return joined[: max_len - 1].rstrip() + "…"
        return joined

    meta_match = _META_DESC_PATTERN.search(raw_html)
    if meta_match:
        return clean_plain_text(meta_match.group(1), max_len=max_len)

    return clean_plain_text(scope, max_len=max_len)


def enrich_article_with_primary_source(article: RawArticle) -> RawArticle:
    """Fetch the primary source HTTPS article page and attach extracted body text."""
    url = validate_http_url(article.url, require_https=True)
    if not url:
        return article

    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
        },
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=ARTICLE_TIMEOUT_SEC) as resp:
            final_url = validate_http_url(resp.geturl(), require_https=True)
            content_type = (resp.headers.get("Content-Type") or "").lower()
            if not final_url or ("html" not in content_type and "xml" not in content_type and content_type):
                return article
            payload = resp.read(MAX_ARTICLE_BYTES + 1)
            if len(payload) > MAX_ARTICLE_BYTES:
                payload = payload[:MAX_ARTICLE_BYTES]
            decoded = payload.decode("utf-8", errors="replace")
    except (urllib.error.URLError, TimeoutError, OSError):
        return article

    extracted = extract_primary_text_from_html(decoded, max_len=1800)
    if not extracted:
        return article

    better_excerpt = article.excerpt
    if len(better_excerpt) < 80:
        better_excerpt = extracted[:320].rstrip() + ("…" if len(extracted) > 320 else "")

    return RawArticle(
        id=article.id,
        category=article.category,
        source=article.source,
        lang=article.lang,
        title=article.title,
        url=article.url,
        published_at=article.published_at,
        excerpt=better_excerpt,
        body_text=extracted,
    )
