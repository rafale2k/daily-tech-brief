"use strict";

(function () {
  const DATE_SLUG_RE = /^\d{4}-\d{2}-\d{2}$/;
  const READ_STORAGE_KEY = "daily-tech-brief:read-ids";
  const THEME_STORAGE_KEY = "daily-tech-brief:theme";
  const PREFS_STORAGE_KEY = "daily-tech-brief:prefs-v1";
  const VOTES_STORAGE_KEY = "daily-tech-brief:votes-v1";
  const MAX_WEIGHT = 10;

  function emptyPrefs() {
    return {
      boost_sources: {},
      mute_sources: {},
      boost_tags: {},
      mute_tags: {},
      boost_keywords: [],
      mute_keywords: [],
      updated_at: "",
    };
  }

  const state = {
    index: null,
    edition: null,
    category: "all",
    sortMode: "recommended",
    query: "",
    unreadOnly: false,
    readIds: loadReadIds(),
    serverPrefs: emptyPrefs(),
    localPrefs: loadLocalPrefs(),
    votes: loadVotes(), // { articleId: 1 | -1 }
  };

  const els = {
    editionMeta: document.getElementById("edition-meta"),
    dateSelect: document.getElementById("date-select"),
    themeToggle: document.getElementById("theme-toggle"),
    sortSelect: document.getElementById("sort-select"),
    tabs: Array.from(document.querySelectorAll('[role="tab"]')),
    searchInput: document.getElementById("search-input"),
    unreadOnly: document.getElementById("unread-only"),
    briefingHeadline: document.getElementById("briefing-heading"),
    briefingHighlights: document.getElementById("briefing-highlights"),
    statusBanner: document.getElementById("status-banner"),
    articlesRoot: document.getElementById("articles-root"),
    footerStats: document.getElementById("footer-stats"),
    countAll: document.getElementById("count-all"),
    countAi: document.getElementById("count-ai"),
    countIt: document.getElementById("count-it"),
    countSecurity: document.getElementById("count-security"),
    prefsOpenBtn: document.getElementById("prefs-open-btn"),
    prefsCloseBtn: document.getElementById("prefs-close-btn"),
    prefsDialog: document.getElementById("prefs-dialog"),
    prefsCount: document.getElementById("prefs-count"),
    prefsBoostList: document.getElementById("prefs-boost-list"),
    prefsMuteList: document.getElementById("prefs-mute-list"),
    boostKwInput: document.getElementById("boost-kw-input"),
    boostKwAdd: document.getElementById("boost-kw-add"),
    muteKwInput: document.getElementById("mute-kw-input"),
    muteKwAdd: document.getElementById("mute-kw-add"),
    prefsCopyBtn: document.getElementById("prefs-copy-btn"),
    prefsResetBtn: document.getElementById("prefs-reset-btn"),
    prefsCopyStatus: document.getElementById("prefs-copy-status"),
  };

  function safeHttpUrl(raw) {
    if (typeof raw !== "string") return null;
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return parsed.href;
      }
    } catch (_) {
      return null;
    }
    return null;
  }

  function loadReadIds() {
    try {
      const raw = localStorage.getItem(READ_STORAGE_KEY);
      if (!raw) return new Set();
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return new Set(parsed.filter((v) => typeof v === "string").slice(-500));
      }
    } catch (_) {
      // Ignore storage errors.
    }
    return new Set();
  }

  function saveReadIds() {
    try {
      localStorage.setItem(READ_STORAGE_KEY, JSON.stringify(Array.from(state.readIds).slice(-500)));
    } catch (_) {
      // Ignore storage quota issues.
    }
  }

  function sanitizeWeightMap(raw) {
    const out = {};
    if (!raw || typeof raw !== "object") return out;
    for (const [k, v] of Object.entries(raw)) {
      const key = String(k || "").trim().slice(0, 40);
      const num = Math.max(0, Math.min(MAX_WEIGHT, Math.round(Number(v) || 0)));
      if (key && num > 0) out[key] = num;
    }
    return out;
  }

  function sanitizeKeywords(raw) {
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    const out = [];
    for (const item of raw) {
      const term = String(item || "").trim().slice(0, 40);
      const low = term.toLowerCase();
      if (term && !seen.has(low)) {
        seen.add(low);
        out.push(term);
      }
    }
    return out.slice(0, 60);
  }

  function sanitizePrefs(raw) {
    if (!raw || typeof raw !== "object") return emptyPrefs();
    return {
      boost_sources: sanitizeWeightMap(raw.boost_sources),
      mute_sources: sanitizeWeightMap(raw.mute_sources),
      boost_tags: sanitizeWeightMap(raw.boost_tags),
      mute_tags: sanitizeWeightMap(raw.mute_tags),
      boost_keywords: sanitizeKeywords(raw.boost_keywords),
      mute_keywords: sanitizeKeywords(raw.mute_keywords),
      updated_at: typeof raw.updated_at === "string" ? raw.updated_at.slice(0, 40) : "",
    };
  }

  function loadLocalPrefs() {
    try {
      const raw = localStorage.getItem(PREFS_STORAGE_KEY);
      if (raw) return sanitizePrefs(JSON.parse(raw));
    } catch (_) {
      // Ignore storage errors.
    }
    return emptyPrefs();
  }

  function saveLocalPrefs() {
    state.localPrefs.updated_at = new Date().toISOString();
    try {
      localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(state.localPrefs));
    } catch (_) {
      // Ignore quota errors.
    }
    updatePrefsBadge();
  }

  function loadVotes() {
    try {
      const raw = localStorage.getItem(VOTES_STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        const clean = {};
        for (const [k, v] of Object.entries(parsed)) {
          if (v === 1 || v === -1) clean[k] = v;
        }
        return clean;
      }
    } catch (_) {
      // Ignore storage errors.
    }
    return {};
  }

  function saveVotes() {
    try {
      const entries = Object.entries(state.votes).slice(-400);
      localStorage.setItem(VOTES_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
    } catch (_) {
      // Ignore quota errors.
    }
  }

  function mergeWeightMaps(a, b) {
    const out = { ...a };
    for (const [k, v] of Object.entries(b)) {
      out[k] = Math.min(MAX_WEIGHT, (out[k] || 0) + v);
    }
    return out;
  }

  function getEffectivePrefs() {
    const s = state.serverPrefs;
    const l = state.localPrefs;
    return {
      boost_sources: mergeWeightMaps(s.boost_sources, l.boost_sources),
      mute_sources: mergeWeightMaps(s.mute_sources, l.mute_sources),
      boost_tags: mergeWeightMaps(s.boost_tags, l.boost_tags),
      mute_tags: mergeWeightMaps(s.mute_tags, l.mute_tags),
      boost_keywords: sanitizeKeywords([...s.boost_keywords, ...l.boost_keywords]),
      mute_keywords: sanitizeKeywords([...s.mute_keywords, ...l.mute_keywords]),
      updated_at: l.updated_at || s.updated_at || new Date().toISOString(),
    };
  }

  function adjustWeight(mapObj, oppositeMap, key, delta) {
    const cleanKey = String(key || "").trim().slice(0, 40);
    if (!cleanKey) return;
    const current = (mapObj[cleanKey] || 0) - (oppositeMap[cleanKey] || 0) + delta;
    delete mapObj[cleanKey];
    delete oppositeMap[cleanKey];
    if (current > 0) {
      mapObj[cleanKey] = Math.min(MAX_WEIGHT, current);
    } else if (current < 0) {
      oppositeMap[cleanKey] = Math.min(MAX_WEIGHT, -current);
    }
  }

  function applyArticleVote(article, desiredVote) {
    const prevVote = state.votes[article.id] || 0;
    const nextVote = prevVote === desiredVote ? 0 : desiredVote;
    const diff = nextVote - prevVote;
    if (diff === 0) return;

    if (nextVote === 0) {
      delete state.votes[article.id];
    } else {
      state.votes[article.id] = nextVote;
    }

    // Update source weight (+1/-1) and tag weights (+1/-1)
    if (article.source) {
      adjustWeight(state.localPrefs.boost_sources, state.localPrefs.mute_sources, article.source, diff);
    }
    const tags = Array.isArray(article.tags) ? article.tags : [];
    for (const tag of tags) {
      adjustWeight(state.localPrefs.boost_tags, state.localPrefs.mute_tags, tag, diff);
    }

    saveVotes();
    saveLocalPrefs();
    renderArticles();
    if (els.prefsDialog.open) {
      renderPrefsDialog();
    }
  }

  function scoreArticle(article, prefs) {
    let score = 0;
    const directVote = state.votes[article.id] || 0;
    score += directVote * 4;

    const srcLow = String(article.source || "").toLowerCase();
    for (const [k, w] of Object.entries(prefs.boost_sources)) {
      if (k.toLowerCase() === srcLow) score += w * 2;
    }
    for (const [k, w] of Object.entries(prefs.mute_sources)) {
      if (k.toLowerCase() === srcLow) score -= w * 2;
    }

    const tagsLow = new Set(
      (Array.isArray(article.tags) ? article.tags : []).map((t) => String(t).toLowerCase())
    );
    const hay = [article.title_ja, article.original_title, article.summary_ja, article.why_it_matters]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();

    for (const [k, w] of Object.entries(prefs.boost_tags)) {
      const kl = k.toLowerCase();
      if (tagsLow.has(kl) || hay.includes(kl)) score += w;
    }
    for (const [k, w] of Object.entries(prefs.mute_tags)) {
      const kl = k.toLowerCase();
      if (tagsLow.has(kl) || hay.includes(kl)) score -= w;
    }
    for (const kw of prefs.boost_keywords) {
      if (hay.includes(kw.toLowerCase())) score += 3;
    }
    for (const kw of prefs.mute_keywords) {
      if (hay.includes(kw.toLowerCase())) score -= 3;
    }
    return score;
  }

  function updatePrefsBadge() {
    const p = getEffectivePrefs();
    const total =
      Object.keys(p.boost_sources).length +
      Object.keys(p.mute_sources).length +
      Object.keys(p.boost_tags).length +
      Object.keys(p.mute_tags).length +
      p.boost_keywords.length +
      p.mute_keywords.length;
    els.prefsCount.textContent = String(total);
  }

  function initTheme() {
    let theme = "light";
    try {
      const saved = localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === "dark" || saved === "light") {
        theme = saved;
      } else if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
        theme = "dark";
      }
    } catch (_) {
      // Default to light.
    }
    applyTheme(theme);
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    const isDark = theme === "dark";
    els.themeToggle.setAttribute("aria-pressed", String(isDark));
    els.themeToggle.textContent = isDark ? "ライト" : "ダーク";
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch (_) {
      // Ignore storage errors.
    }
  }

  function formatPublishedTime(isoStr) {
    if (!isoStr) return "";
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return "";
    return new Intl.DateTimeFormat("ja-JP", {
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(d);
  }

  function showBanner(message) {
    if (!message) {
      els.statusBanner.hidden = true;
      els.statusBanner.textContent = "";
      return;
    }
    els.statusBanner.textContent = message;
    els.statusBanner.hidden = false;
  }

  function updateTabCounts(edition) {
    const sections = edition.sections || {};
    const ai = sections.ai && sections.ai.articles ? sections.ai.articles.length : 0;
    const it = sections.it && sections.it.articles ? sections.it.articles.length : 0;
    const sec = sections.security && sections.security.articles ? sections.security.articles.length : 0;
    els.countAll.textContent = String(ai + it + sec);
    els.countAi.textContent = String(ai);
    els.countIt.textContent = String(it);
    els.countSecurity.textContent = String(sec);
  }

  function renderBriefing(edition) {
    els.briefingHeadline.textContent = edition.headline || `${edition.date} のニュース`;
    els.briefingHighlights.replaceChildren();
    const items = Array.isArray(edition.highlights) ? edition.highlights : [];
    if (items.length === 0) {
      const li = document.createElement("li");
      li.textContent = "ハイライト情報はありません。";
      els.briefingHighlights.appendChild(li);
      return;
    }
    for (const line of items) {
      const li = document.createElement("li");
      li.textContent = String(line);
      els.briefingHighlights.appendChild(li);
    }
  }

  function matchesFilters(article) {
    if (state.unreadOnly && state.readIds.has(article.id)) {
      return false;
    }
    if (!state.query) return true;
    const q = state.query.toLowerCase();
    const haystack = [
      article.title_ja,
      article.original_title,
      article.summary_ja,
      article.why_it_matters,
      article.source,
      ...(Array.isArray(article.tags) ? article.tags : []),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return haystack.includes(q);
  }

  function importancePoints(imp) {
    if (imp === "high") return 6;
    if (imp === "medium") return 3;
    return 0;
  }

  function sortArticles(articles, prefs) {
    const copy = [...articles];
    if (state.sortMode === "newest") {
      copy.sort((a, b) => String(b.published_at || "").localeCompare(String(a.published_at || "")));
      return copy;
    }
    if (state.sortMode === "importance") {
      copy.sort((a, b) => {
        const diff = importancePoints(b.importance) - importancePoints(a.importance);
        if (diff !== 0) return diff;
        return String(b.published_at || "").localeCompare(String(a.published_at || ""));
      });
      return copy;
    }
    // recommended: learned preference score + importance + recency
    copy.sort((a, b) => {
      const totalB = scoreArticle(b, prefs) + importancePoints(b.importance);
      const totalA = scoreArticle(a, prefs) + importancePoints(a.importance);
      if (totalB !== totalA) return totalB - totalA;
      return String(b.published_at || "").localeCompare(String(a.published_at || ""));
    });
    return copy;
  }

  function buildArticleCard(article, sectionLabel, prefScore) {
    const li = document.createElement("li");
    li.className = "article-card";
    const isRead = state.readIds.has(article.id);
    li.dataset.read = String(isRead);
    if (prefScore >= 3) {
      li.dataset.pref = "boosted";
    } else if (prefScore <= -3) {
      li.dataset.pref = "muted";
    }

    const metaRow = document.createElement("div");
    metaRow.className = "article-meta-row";

    const badges = document.createElement("div");
    badges.className = "badge-group";

    const catBadge = document.createElement("span");
    const catKey = ["ai", "it", "security"].includes(article.category) ? article.category : "it";
    catBadge.className = `badge badge-${catKey}`;
    catBadge.textContent = sectionLabel;
    badges.appendChild(catBadge);

    if (article.importance === "high") {
      const imp = document.createElement("span");
      imp.className = "badge badge-high";
      imp.textContent = "重要";
      badges.appendChild(imp);
    } else if (article.importance === "medium") {
      const imp = document.createElement("span");
      imp.className = "badge badge-medium";
      imp.textContent = "注目";
      badges.appendChild(imp);
    }

    if (prefScore >= 3) {
      const prefBadge = document.createElement("span");
      prefBadge.className = "badge badge-pref-up";
      prefBadge.textContent = `好み +${prefScore}`;
      badges.appendChild(prefBadge);
    } else if (prefScore <= -3) {
      const prefBadge = document.createElement("span");
      prefBadge.className = "badge badge-pref-down";
      prefBadge.textContent = `控えめ ${prefScore}`;
      badges.appendChild(prefBadge);
    }

    const sourceSpan = document.createElement("span");
    sourceSpan.className = "article-source";
    const timeText = formatPublishedTime(article.published_at);
    sourceSpan.textContent = timeText ? `${article.source} ・ ${timeText}` : String(article.source || "");

    metaRow.appendChild(badges);
    metaRow.appendChild(sourceSpan);
    li.appendChild(metaRow);

    const h3 = document.createElement("h3");
    h3.className = "article-title";
    const safeUrl = safeHttpUrl(article.url);
    if (safeUrl) {
      const a = document.createElement("a");
      a.className = "article-link";
      a.setAttribute("href", safeUrl);
      a.setAttribute("target", "_blank");
      a.setAttribute("rel", "noopener noreferrer");
      a.textContent = String(article.title_ja || article.original_title || "記事を開く");
      a.addEventListener("click", () => {
        state.readIds.add(article.id);
        saveReadIds();
        li.dataset.read = "true";
        readBtn.textContent = "既読（戻す）";
      });
      h3.appendChild(a);
    } else {
      h3.textContent = String(article.title_ja || article.original_title || "");
    }
    li.appendChild(h3);

    if (article.summary_ja) {
      const p = document.createElement("p");
      p.className = "article-summary";
      p.textContent = String(article.summary_ja);
      li.appendChild(p);
    }

    if (article.why_it_matters) {
      const why = document.createElement("p");
      why.className = "article-why";
      const strong = document.createElement("strong");
      strong.textContent = "注目点: ";
      why.appendChild(strong);
      why.appendChild(document.createTextNode(String(article.why_it_matters)));
      li.appendChild(why);
    }

    const footer = document.createElement("div");
    footer.className = "article-footer";

    const tagList = document.createElement("div");
    tagList.className = "tag-list";
    const tags = Array.isArray(article.tags) ? article.tags : [];
    for (const tag of tags) {
      const span = document.createElement("span");
      span.className = "tag-chip";
      span.textContent = `#${String(tag)}`;
      tagList.appendChild(span);
    }

    const actions = document.createElement("div");
    actions.className = "card-actions";
    const vote = state.votes[article.id] || 0;

    const upBtn = document.createElement("button");
    upBtn.type = "button";
    upBtn.className = "vote-btn vote-up";
    upBtn.setAttribute("aria-pressed", String(vote === 1));
    upBtn.textContent = "👍 もっと読みたい";
    upBtn.addEventListener("click", () => applyArticleVote(article, 1));

    const downBtn = document.createElement("button");
    downBtn.type = "button";
    downBtn.className = "vote-btn vote-down";
    downBtn.setAttribute("aria-pressed", String(vote === -1));
    downBtn.textContent = "👎 あまり見ない";
    downBtn.addEventListener("click", () => applyArticleVote(article, -1));

    const readBtn = document.createElement("button");
    readBtn.type = "button";
    readBtn.className = "read-btn";
    readBtn.textContent = isRead ? "既読（戻す）" : "既読";
    readBtn.addEventListener("click", () => {
      if (state.readIds.has(article.id)) {
        state.readIds.delete(article.id);
      } else {
        state.readIds.add(article.id);
      }
      saveReadIds();
      renderArticles();
    });

    actions.appendChild(upBtn);
    actions.appendChild(downBtn);
    actions.appendChild(readBtn);

    footer.appendChild(tagList);
    footer.appendChild(actions);
    li.appendChild(footer);

    return li;
  }

  function renderArticles() {
    if (!state.edition) return;
    els.articlesRoot.replaceChildren();
    const prefs = getEffectivePrefs();

    const sections = state.edition.sections || {};
    const orderedIds = state.category === "all" ? ["ai", "it", "security"] : [state.category];
    let shownTotal = 0;

    for (const catId of orderedIds) {
      const sec = sections[catId];
      if (!sec) continue;
      const filtered = (Array.isArray(sec.articles) ? sec.articles : []).filter(matchesFilters);
      const articles = sortArticles(filtered, prefs);
      if (articles.length === 0 && state.category === "all" && (state.query || state.unreadOnly)) {
        continue;
      }

      const sectionEl = document.createElement("section");
      sectionEl.className = "category-section";
      sectionEl.setAttribute("aria-labelledby", `sec-title-${catId}`);

      const header = document.createElement("div");
      header.className = "category-header";

      const title = document.createElement("h2");
      title.className = "category-title";
      title.id = `sec-title-${catId}`;
      title.textContent = `${sec.label || catId}（${articles.length}件）`;
      header.appendChild(title);

      if (sec.lead) {
        const lead = document.createElement("p");
        lead.className = "category-lead";
        lead.textContent = String(sec.lead);
        header.appendChild(lead);
      }

      sectionEl.appendChild(header);

      if (articles.length === 0) {
        const empty = document.createElement("div");
        empty.className = "empty-state";
        empty.textContent = "条件に一致する記事はありません。";
        sectionEl.appendChild(empty);
      } else {
        const ul = document.createElement("ul");
        ul.className = "article-list";
        for (const art of articles) {
          const score = scoreArticle(art, prefs);
          ul.appendChild(buildArticleCard(art, sec.label || catId, score));
          shownTotal += 1;
        }
        sectionEl.appendChild(ul);
      }

      els.articlesRoot.appendChild(sectionEl);
    }

    if (shownTotal === 0 && els.articlesRoot.childElementCount === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.textContent = "条件に一致する記事がありません。検索語や「未読のみ」を解除してみてください。";
      els.articlesRoot.appendChild(empty);
    }

    els.footerStats.textContent = `表示中 ${shownTotal} 件 / 本日合計 ${state.edition.total_articles || 0} 件`;
  }

  function renderChipBucket(container, items, onRemove) {
    container.replaceChildren();
    if (items.length === 0) {
      const span = document.createElement("span");
      span.className = "article-source";
      span.textContent = "まだ登録がありません";
      container.appendChild(span);
      return;
    }
    for (const item of items) {
      const chip = document.createElement("span");
      chip.className = "pref-chip";
      chip.textContent = item.label;
      if (item.removable) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "pref-chip-remove";
        btn.setAttribute("aria-label", `${item.label} を削除`);
        btn.textContent = "×";
        btn.addEventListener("click", () => onRemove(item));
        chip.appendChild(btn);
      }
      container.appendChild(chip);
    }
  }

  function renderPrefsDialog() {
    const p = getEffectivePrefs();
    const boostItems = [
      ...Object.entries(p.boost_sources).map(([k, w]) => ({
        kind: "boost_sources",
        key: k,
        label: `媒体:${k} (+${w})`,
        removable: Object.prototype.hasOwnProperty.call(state.localPrefs.boost_sources, k),
      })),
      ...Object.entries(p.boost_tags).map(([k, w]) => ({
        kind: "boost_tags",
        key: k,
        label: `#${k} (+${w})`,
        removable: Object.prototype.hasOwnProperty.call(state.localPrefs.boost_tags, k),
      })),
      ...p.boost_keywords.map((k) => ({
        kind: "boost_keywords",
        key: k,
        label: `語:${k}`,
        removable: state.localPrefs.boost_keywords.includes(k),
      })),
    ];

    const muteItems = [
      ...Object.entries(p.mute_sources).map(([k, w]) => ({
        kind: "mute_sources",
        key: k,
        label: `媒体:${k} (-${w})`,
        removable: Object.prototype.hasOwnProperty.call(state.localPrefs.mute_sources, k),
      })),
      ...Object.entries(p.mute_tags).map(([k, w]) => ({
        kind: "mute_tags",
        key: k,
        label: `#${k} (-${w})`,
        removable: Object.prototype.hasOwnProperty.call(state.localPrefs.mute_tags, k),
      })),
      ...p.mute_keywords.map((k) => ({
        kind: "mute_keywords",
        key: k,
        label: `語:${k}`,
        removable: state.localPrefs.mute_keywords.includes(k),
      })),
    ];

    const handleRemove = (item) => {
      if (item.kind === "boost_keywords" || item.kind === "mute_keywords") {
        state.localPrefs[item.kind] = state.localPrefs[item.kind].filter((v) => v !== item.key);
      } else {
        delete state.localPrefs[item.kind][item.key];
      }
      saveLocalPrefs();
      renderPrefsDialog();
      renderArticles();
    };

    renderChipBucket(els.prefsBoostList, boostItems, handleRemove);
    renderChipBucket(els.prefsMuteList, muteItems, handleRemove);
  }

  function addKeyword(kind, inputEl) {
    const val = inputEl.value.trim().slice(0, 40);
    if (!val) return;
    const list = state.localPrefs[kind];
    if (!list.some((x) => x.toLowerCase() === val.toLowerCase())) {
      list.push(val);
    }
    inputEl.value = "";
    saveLocalPrefs();
    renderPrefsDialog();
    renderArticles();
  }

  function selectCategory(catId) {
    state.category = catId;
    for (const tab of els.tabs) {
      const active = tab.dataset.category === catId;
      tab.setAttribute("aria-selected", String(active));
      tab.setAttribute("tabindex", active ? "0" : "-1");
      if (active) {
        els.articlesRoot.setAttribute("aria-labelledby", tab.id);
      }
    }
    renderArticles();
  }

  async function loadServerPreferences() {
    try {
      const resp = await fetch("./data/preferences.json", { cache: "no-cache" });
      if (resp.ok) {
        state.serverPrefs = sanitizePrefs(await resp.json());
      }
    } catch (_) {
      // Optional file; fall back to empty defaults.
    }
    updatePrefsBadge();
  }

  async function loadEdition(dateSlug) {
    if (!DATE_SLUG_RE.test(dateSlug)) {
      showBanner("不正な日付形式です。");
      return;
    }
    showBanner("");
    try {
      const resp = await fetch(`./data/${dateSlug}.json`, { cache: "no-cache" });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const data = await resp.json();
      state.edition = data;

      const updatedText = data.generated_at ? formatPublishedTime(data.generated_at) : "";
      els.editionMeta.textContent = `${data.date} 号${updatedText ? ` ・ 更新 ${updatedText}` : ""}`;
      updateTabCounts(data);
      renderBriefing(data);
      renderArticles();

      const params = new URLSearchParams(window.location.search);
      params.set("date", dateSlug);
      window.history.replaceState(null, "", `?${params.toString()}`);
    } catch (_) {
      showBanner("指定された日付のニュースデータを読み込めませんでした。");
      els.articlesRoot.replaceChildren();
    }
  }

  async function bootstrap() {
    initTheme();
    updatePrefsBadge();

    els.themeToggle.addEventListener("click", () => {
      const current = document.documentElement.getAttribute("data-theme");
      applyTheme(current === "dark" ? "light" : "dark");
    });

    els.sortSelect.addEventListener("change", () => {
      state.sortMode = els.sortSelect.value;
      renderArticles();
    });

    els.prefsOpenBtn.addEventListener("click", () => {
      els.prefsCopyStatus.textContent = "";
      renderPrefsDialog();
      if (typeof els.prefsDialog.showModal === "function") {
        els.prefsDialog.showModal();
      } else {
        els.prefsDialog.setAttribute("open", "");
      }
      els.prefsCloseBtn.focus();
    });

    els.prefsCloseBtn.addEventListener("click", () => {
      if (typeof els.prefsDialog.close === "function") {
        els.prefsDialog.close();
      } else {
        els.prefsDialog.removeAttribute("open");
      }
      els.prefsOpenBtn.focus();
    });

    els.boostKwAdd.addEventListener("click", () => addKeyword("boost_keywords", els.boostKwInput));
    els.muteKwAdd.addEventListener("click", () => addKeyword("mute_keywords", els.muteKwInput));
    els.boostKwInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        addKeyword("boost_keywords", els.boostKwInput);
      }
    });
    els.muteKwInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        addKeyword("mute_keywords", els.muteKwInput);
      }
    });

    els.prefsCopyBtn.addEventListener("click", async () => {
      const payload = JSON.stringify(getEffectivePrefs(), null, 2);
      try {
        await navigator.clipboard.writeText(payload);
        els.prefsCopyStatus.textContent = "好みJSONをコピーしました。GitHub の config/preferences.json に貼り付けて保存してください。";
      } catch (_) {
        els.prefsCopyStatus.textContent = "クリップボードにコピーできませんでした。ブラウザの権限を確認してください。";
      }
    });

    els.prefsResetBtn.addEventListener("click", () => {
      state.localPrefs = emptyPrefs();
      state.votes = {};
      saveLocalPrefs();
      saveVotes();
      renderPrefsDialog();
      renderArticles();
      els.prefsCopyStatus.textContent = "この端末に保存されていた好みの重みをリセットしました。";
    });

    for (let i = 0; i < els.tabs.length; i += 1) {
      const tab = els.tabs[i];
      tab.addEventListener("click", () => selectCategory(tab.dataset.category));
      tab.addEventListener("keydown", (e) => {
        if (e.key === "ArrowRight") {
          e.preventDefault();
          const next = els.tabs[(i + 1) % els.tabs.length];
          next.focus();
          selectCategory(next.dataset.category);
        } else if (e.key === "ArrowLeft") {
          e.preventDefault();
          const prev = els.tabs[(i - 1 + els.tabs.length) % els.tabs.length];
          prev.focus();
          selectCategory(prev.dataset.category);
        } else if (e.key === "Home") {
          e.preventDefault();
          els.tabs[0].focus();
          selectCategory(els.tabs[0].dataset.category);
        } else if (e.key === "End") {
          e.preventDefault();
          const last = els.tabs[els.tabs.length - 1];
          last.focus();
          selectCategory(last.dataset.category);
        }
      });
    }

    els.searchInput.addEventListener("input", () => {
      state.query = els.searchInput.value.trim();
      renderArticles();
    });

    els.unreadOnly.addEventListener("change", () => {
      state.unreadOnly = els.unreadOnly.checked;
      renderArticles();
    });

    els.dateSelect.addEventListener("change", () => {
      loadEdition(els.dateSelect.value);
    });

    await loadServerPreferences();

    try {
      const resp = await fetch("./data/index.json", { cache: "no-cache" });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const index = await resp.json();
      state.index = index;
      const editions = Array.isArray(index.editions) ? index.editions : [];
      if (editions.length === 0) {
        showBanner("まだ配信されたニュースがありません。GitHub Actions の初回実行を行ってください。");
        els.briefingHeadline.textContent = "準備中";
        els.articlesRoot.replaceChildren();
        return;
      }

      els.dateSelect.replaceChildren();
      for (const ed of editions) {
        if (!DATE_SLUG_RE.test(String(ed.date || ""))) continue;
        const opt = document.createElement("option");
        opt.value = ed.date;
        opt.textContent = `${ed.date}（${ed.total || 0}件）`;
        els.dateSelect.appendChild(opt);
      }

      const requestedDate = new URLSearchParams(window.location.search).get("date");
      const targetDate =
        requestedDate && editions.some((e) => e.date === requestedDate)
          ? requestedDate
          : index.latest || editions[0].date;

      els.dateSelect.value = targetDate;
      await loadEdition(targetDate);
    } catch (_) {
      showBanner("アーカイブ一覧（data/index.json）の読み込みに失敗しました。");
      els.briefingHeadline.textContent = "読み込みエラー";
      els.articlesRoot.replaceChildren();
    }
  }

  document.addEventListener("DOMContentLoaded", bootstrap);
})();
