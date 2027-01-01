"use strict";

(function () {
  const DATE_SLUG_RE = /^\d{4}-\d{2}-\d{2}$/;
  const READ_STORAGE_KEY = "daily-tech-brief:read-ids";
  const THEME_STORAGE_KEY = "daily-tech-brief:theme";

  const state = {
    index: null,
    edition: null,
    category: "all",
    query: "",
    unreadOnly: false,
    readIds: loadReadIds(),
  };

  const els = {
    editionMeta: document.getElementById("edition-meta"),
    dateSelect: document.getElementById("date-select"),
    themeToggle: document.getElementById("theme-toggle"),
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
      // Ignore storage failures in private browsing.
    }
    return new Set();
  }

  function saveReadIds() {
    try {
      const arr = Array.from(state.readIds).slice(-500);
      localStorage.setItem(READ_STORAGE_KEY, JSON.stringify(arr));
    } catch (_) {
      // Ignore storage quota issues.
    }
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
    const ai = (sections.ai && sections.ai.articles ? sections.ai.articles.length : 0);
    const it = (sections.it && sections.it.articles ? sections.it.articles.length : 0);
    const sec = (sections.security && sections.security.articles ? sections.security.articles.length : 0);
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

  function buildArticleCard(article, sectionLabel) {
    const li = document.createElement("li");
    li.className = "article-card";
    const isRead = state.readIds.has(article.id);
    li.dataset.read = String(isRead);

    // Top metadata row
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

    const sourceSpan = document.createElement("span");
    sourceSpan.className = "article-source";
    const timeText = formatPublishedTime(article.published_at);
    sourceSpan.textContent = timeText ? `${article.source} ・ ${timeText}` : String(article.source || "");

    metaRow.appendChild(badges);
    metaRow.appendChild(sourceSpan);
    li.appendChild(metaRow);

    // Title link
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

    // Summary
    if (article.summary_ja) {
      const p = document.createElement("p");
      p.className = "article-summary";
      p.textContent = String(article.summary_ja);
      li.appendChild(p);
    }

    // Why it matters
    if (article.why_it_matters) {
      const why = document.createElement("p");
      why.className = "article-why";
      const strong = document.createElement("strong");
      strong.textContent = "注目点: ";
      why.appendChild(strong);
      why.appendChild(document.createTextNode(String(article.why_it_matters)));
      li.appendChild(why);
    }

    // Footer (tags + read button)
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

    const readBtn = document.createElement("button");
    readBtn.type = "button";
    readBtn.className = "read-btn";
    readBtn.textContent = isRead ? "既読（戻す）" : "既読にする";
    readBtn.addEventListener("click", () => {
      if (state.readIds.has(article.id)) {
        state.readIds.delete(article.id);
      } else {
        state.readIds.add(article.id);
      }
      saveReadIds();
      renderArticles();
    });

    footer.appendChild(tagList);
    footer.appendChild(readBtn);
    li.appendChild(footer);

    return li;
  }

  function renderArticles() {
    if (!state.edition) return;
    els.articlesRoot.replaceChildren();

    const sections = state.edition.sections || {};
    const orderedIds =
      state.category === "all" ? ["ai", "it", "security"] : [state.category];

    let shownTotal = 0;

    for (const catId of orderedIds) {
      const sec = sections[catId];
      if (!sec) continue;
      const articles = (Array.isArray(sec.articles) ? sec.articles : []).filter(matchesFilters);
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
          ul.appendChild(buildArticleCard(art, sec.label || catId));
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

    els.themeToggle.addEventListener("click", () => {
      const current = document.documentElement.getAttribute("data-theme");
      applyTheme(current === "dark" ? "light" : "dark");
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
