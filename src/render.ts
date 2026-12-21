import {
  CAVEAT_LABELS,
  type TopicLabel,
  type Topic,
} from "./constants";
import type { ArchiveDay, ViewItem } from "./db";
import { formatLocalDateTime, formatLocalDay } from "./time";
import type { Config } from "./config";
import { isXPostUrl, displayHostOf, allowedImage } from "./post";
import { CLIENT_SCRIPT } from "./client";
import rawCss from "./style.css";

export type Appearance = "light" | "dark" | "system";

export type PagePrefs = {
  theme: Appearance;
  eink: boolean;
  thumbs: boolean;
  next: string;
};

function minifyCss(css: string): string {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\s+/g, " ")
    .replace(/\s*([{};:,>~])\s*/g, "$1")
    .replace(/;}/g, "}")
    .trim();
}

export const MINIFIED_CSS = minifyCss(rawCss);

const ESC_RE = /[&<>"']/;
const ESC_MAP: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function esc(value: string): string {
  if (!ESC_RE.test(value)) return value;
  return value.replace(/[&<>"']/g, (ch) => ESC_MAP[ch]!);
}

function appearanceLabel(prefs: PagePrefs): string {
  if (prefs.eink) return "E-ink";
  if (prefs.theme === "dark") return "Dark";
  if (prefs.theme === "light") return "Light";
  return "System";
}

const BRAND_MARK =
  '<svg class="brand-mark" width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">' +
  '<path d="M2 13.5h14M4.5 10.5a4.5 4.5 0 0 1 9 0M9 2.5v2.2M3.6 5.6l1.5 1.5M14.4 5.6l-1.5 1.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>' +
  "</svg>";

const FAVICON_HREF =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 18 18' fill='none'%3E%3Cpath d='M2 13.5h14M4.5 10.5a4.5 4.5 0 0 1 9 0M9 2.5v2.2M3.6 5.6l1.5 1.5M14.4 5.6l-1.5 1.5' stroke='%231b4d3e' stroke-width='1.7' stroke-linecap='round'/%3E%3C/svg%3E";

const THUMB_SIZES = "(max-width: 640px) calc(100vw - 4rem), 448px";
const TWIMG_MEDIA_RE =
  /^https:\/\/pbs\.twimg\.com\/media\/([A-Za-z0-9_-]+)(?:\.(?:jpe?g|png|webp))?(?:\?.*)?$/i;

function resolveThumb(url: string): { src: string; srcset: string | null } {
  const match = TWIMG_MEDIA_RE.exec(url);
  if (!match) return { src: url, srcset: null };
  const base = `https://pbs.twimg.com/media/${match[1]!}`;
  return {
    src: `${base}?format=webp&name=small`,
    srcset: `${base}?format=webp&name=360x360 360w, ${base}?format=webp&name=small 680w, ${base}?format=webp&name=900x900 900w`,
  };
}

export function firstThumbOrigin(
  items: ViewItem[],
  topic: Topic | null,
  thumbs: boolean,
  config: Config,
): string | null {
  if (!thumbs) return null;
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if (topic && item.topic !== topic) continue;
    if (item.thumbnailUrl && allowedImage(item.thumbnailUrl, config.imageHosts)) {
      try {
        return new URL(item.thumbnailUrl).origin;
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function renderLayout(
  prefs: PagePrefs,
  title: string,
  section: string,
  content: string,
  description = "A daily digest that ends.",
  preconnect?: string | null,
  buildLabel = "v0.1.0 · dev",
): string {
  const appearance = appearanceLabel(prefs);
  const nextEsc = esc(prefs.next);
  const einkStr = prefs.eink ? "1" : "0";
  const colorScheme = prefs.eink ? "light" : "light dark";

  const navLink = (href: string, id: string, label: string) =>
    `<li><a href="${href}"${section === id ? ' aria-current="page"' : ""}>${label}</a></li>`;

  const themeBtn = (val: Appearance, label: string) =>
    `<button type="submit" name="theme" value="${val}" aria-pressed="${!prefs.eink && prefs.theme === val ? "true" : "false"}">${label}</button>`;

  return (
    `<!DOCTYPE html><html lang="en" data-theme="${prefs.theme}" data-eink="${einkStr}">` +
    `<head>` +
    `<meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="robots" content="noindex">` +
    `<meta name="description" content="${esc(description)}">` +
    `<meta name="color-scheme" content="${colorScheme}">` +
    (preconnect ? `<link rel="preconnect" href="${esc(preconnect)}">` : "") +
    `<link rel="icon" href="${FAVICON_HREF}">` +
    `<title>${esc(title)}</title>` +
    `<style>${MINIFIED_CSS}</style>` +
    `</head>` +
    `<body data-section="${esc(section)}">` +
    `<a class="skip" href="#content">Skip to content</a>` +
    `<div class="sheet">` +
    `<header class="masthead">` +
    `<div class="mast-row">` +
    `<a class="brand" href="/">${BRAND_MARK}<span>Fullstop Digest</span></a>` +
    `<nav aria-label="Sections"><ul class="nav">` +
    navLink("/", "today", "Today") +
    navLink("/archive", "archive", "Archive") +
    navLink("/saved", "saved", "Saved") +
    `</ul></nav>` +
    `</div>` +
    `<div class="utility-bar">` +
    `<p class="mode-now">Appearance: <span data-mode-label>${appearance}</span></p>` +
    `<form method="post" action="/prefs" class="modes">` +
    `<input type="hidden" name="next" value="${nextEsc}">` +
    `<div class="seg" role="group" aria-label="Theme">` +
    themeBtn("light", "Light") +
    themeBtn("dark", "Dark") +
    themeBtn("system", "System") +
    `</div>` +
    `<button type="submit" class="util-btn" name="eink" value="${prefs.eink ? "0" : "1"}" aria-pressed="${prefs.eink ? "true" : "false"}">${prefs.eink ? "Leave e-ink" : "E-ink"}</button>` +
    `<button type="submit" class="util-btn" name="thumbs" value="${prefs.thumbs ? "0" : "1"}" aria-pressed="${prefs.thumbs ? "true" : "false"}">${prefs.thumbs ? "Hide images" : "Show images"}</button>` +
    `</form>` +
    `</div>` +
    `</header>` +
    `<main id="content">${content}</main>` +
    `<footer>` +
    `<p>A daily digest that ends. · <a href="/prompt">Prompt</a></p>` +
    `<p class="build">${esc(buildLabel)}</p>` +
    `<p class="kbd-hint" aria-hidden="true">j/k move · r read · s save · o open</p>` +
    `</footer>` +
    `</div>` +
    `<script>${CLIENT_SCRIPT}</script>` +
    `</body></html>`
  );
}

function topicLabels(topics: TopicLabel[], items: ViewItem[]) {
  const labels = new Map(topics.map(({slug, label}) => [slug, label]));
  for (const {topic} of items) {
    if (!labels.has(topic)) labels.set(topic, topic.replace(/-/g, " ").replace(/^./, ch => ch.toUpperCase()));
  }
  return labels;
}

function renderTopicNav(base: string, active: Topic | null, items: ViewItem[], labels: Map<string,string>): string {
  const counts: Record<string, number> = Object.create(null);
  for (let i = 0; i < items.length; i++) {
    const t = items[i]!.topic;
    counts[t] = (counts[t] ?? 0) + 1;
  }

  let html = `<nav class="topic-bar" aria-label="Topics"><ul class="topics">`;
  const allCur = active === null;
  html +=
    `<li><a href="${esc(base)}"${allCur ? ' aria-current="page"' : ""}>` +
    `All` +
    (items.length ? `<span class="topic-count" aria-hidden="true">${items.length}</span>` : "") +
    (allCur ? `<span class="sr-only"> selected</span>` : "") +
    `</a></li>`;

  for (const [topic, label] of labels) {
    if (!counts[topic]) continue;
    const count = counts[topic] ?? 0;
    const isCur = active === topic;
    html +=
      `<li><a href="${esc(base)}?topic=${encodeURIComponent(topic)}"${isCur ? ' aria-current="page"' : ""}${count === 0 ? ' data-empty="1"' : ""}>` +
      esc(label) +
      (count > 0 ? `<span class="topic-count" aria-hidden="true">${count}</span>` : "") +
      (isCur ? `<span class="sr-only"> selected</span>` : "") +
      `</a></li>`;
  }
  html += `</ul></nav>`;
  return html;
}

function renderItemCard(
  item: ViewItem,
  index: number,
  base: string,
  next: string,
  thumbs: boolean,
  labels: Map<string,string>,
  validThumb: string | null,
  isPrimaryThumb: boolean,
  date?: string,
): string {
  const num = index < 9 ? `0${index + 1}` : String(index + 1);
  const urlEsc = esc(item.url);
  const nextEsc = esc(next);
  const authorEsc = esc(item.author);
  const onX = isXPostUrl(item.url);

  let caveatsHtml = "";
  if (item.caveats.length || item.caveatNote) {
    caveatsHtml += `<div class="caveats">`;
    if (item.caveats.length) {
      caveatsHtml += `<ul class="badges">`;
      for (let i = 0; i < item.caveats.length; i++) {
        caveatsHtml += `<li>${CAVEAT_LABELS[item.caveats[i]!]}</li>`;
      }
      caveatsHtml += `</ul>`;
    }
    if (item.caveatNote) {
      caveatsHtml += `<p class="caveat-note">${esc(item.caveatNote)}</p>`;
    }
    caveatsHtml += `</div>`;
  }

  let thumbHtml = "";
  if (validThumb) {
    const resolved = resolveThumb(validThumb);
    const srcEsc = esc(resolved.src);
    const srcsetAttr = resolved.srcset ? ` srcset="${esc(resolved.srcset)}" sizes="${THUMB_SIZES}"` : "";
    const dataSrcsetAttr = resolved.srcset ? ` data-srcset="${esc(resolved.srcset)}"` : "";
    const loadAttr = isPrimaryThumb ? ` fetchpriority="high"` : ` loading="lazy" decoding="async"`;
    thumbHtml = thumbs
      ? `<div class="thumb-slot" data-thumb="${srcEsc}"${dataSrcsetAttr}><img class="thumb" src="${srcEsc}"${srcsetAttr} alt="" width="448" height="252"${loadAttr}></div>`
      : `<div class="thumb-slot" data-thumb="${srcEsc}"${dataSrcsetAttr}></div>`;
  }

  return (
    `<article class="card" data-url="${urlEsc}" data-topic="${esc(item.topic)}" data-read="${item.read ? "1" : "0"}" data-saved="${item.saved ? "1" : "0"}">` +
    `<div class="card-top">` +
    `<div class="card-id">` +
    `<span class="card-num">${num}</span>` +
    `<a class="topic-tag" href="${esc(base)}?topic=${esc(item.topic)}">${esc(labels.get(item.topic)!)}</a>` +
    `</div>` +
    `<p class="state"><span class="read-state">${item.read ? "Read" : "Unread"}</span><span aria-hidden="true">·</span><span class="save-state">${item.saved ? "Saved" : "Not saved"}</span></p>` +
    `</div>` +
    `<div class="why-box">` +
    `<p class="kicker">Why it matters</p>` +
    `<p class="why">${esc(item.whyItMatters)}</p>` +
    `</div>` +
    `<h2 class="card-title"><a href="${urlEsc}" target="_blank" rel="noopener noreferrer">${esc(item.title)}</a></h2>` +
    `<p class="summary">${esc(item.summary)}</p>` +
    caveatsHtml +
    thumbHtml +
    `<div class="card-foot">` +
    `<div class="meta-stack">` +
    `<p class="meta">` +
    (onX ? `<a href="https://x.com/${authorEsc}" target="_blank" rel="noopener noreferrer">@${authorEsc}</a>` : authorEsc) +
    `<span aria-hidden="true">·</span>` +
    `<a class="ext-link" href="${urlEsc}" target="_blank" rel="noopener noreferrer">${onX ? "Open on x.com" : "Read at " + esc(displayHostOf(item.url))} ↗</a>` +
    (date ? `<span aria-hidden="true">·</span><span>${esc(formatLocalDay(date))}</span>` : "") +
    `</p>` +
    `</div>` +
    `<div class="actions">` +
    `<form method="post" action="${item.read ? "/items/unread" : "/items/read"}" data-kind="read">` +
    `<input type="hidden" name="url" value="${urlEsc}">` +
    `<input type="hidden" name="next" value="${nextEsc}">` +
    `<button type="submit" class="act-btn act-read">${item.read ? "Mark unread" : "Mark read"}</button>` +
    `</form>` +
    `<form method="post" action="${item.saved ? "/items/unsave" : "/items/save"}" data-kind="save">` +
    `<input type="hidden" name="url" value="${urlEsc}">` +
    `<input type="hidden" name="next" value="${nextEsc}">` +
    `<button type="submit" class="act-btn act-save">${item.saved ? "Unsave" : "Save"}</button>` +
    `</form>` +
    `</div>` +
    `</div>` +
    `</article>`
  );
}

export function renderDigestBody(props: {
  date: string;
  generatedAt: string | null;
  note: string | null;
  shortDay: boolean;
  alsoNotable: string[];
  items: ViewItem[];
  topic: Topic | null;
  topics: TopicLabel[];
  config: Config;
  next: string;
  thumbs: boolean;
  heading: string;
  isToday: boolean;
  notice?: string;
}): string {
  const base = props.next.split("?")[0] || "/";
  const visible = props.topic
    ? props.items.filter((item) => item.topic === props.topic)
    : props.items;
  let readCount = 0;
  for (let i = 0; i < props.items.length; i++) {
    if (props.items[i]!.read) readCount++;
  }
  const totalCount = props.items.length;
  const pct = totalCount ? Math.round((readCount / totalCount) * 100) : 0;
  const progressLabel =
    totalCount > 0 && readCount === totalCount
      ? `All ${totalCount} read`
      : `${readCount} of ${totalCount} read`;

  let html =
    `<section class="edition-head">` +
    `<p class="edition-eyebrow"><time datetime="${esc(props.date)}">${esc(formatLocalDay(props.date))}</time>` +
    (props.shortDay ? `<span class="short-pill">Short day</span>` : "") +
    `</p>` +
    `<div class="title-row">` +
    `<h1>${esc(props.heading)}</h1>` +
    `<div class="progress">` +
    `<span class="sr-only">Reading progress: </span>` +
    `<span data-progress-text>${progressLabel}</span>` +
    `<span class="progress-track" aria-hidden="true"><span class="progress-fill" data-progress-fill style="width:${pct}%"></span></span>` +
    `</div>` +
    `</div>` +
    (props.generatedAt
      ? `<p class="assembled">Assembled ${esc(formatLocalDateTime(props.generatedAt, props.config.timeZone))}</p>`
      : "") +
    (props.notice ? `<p class="notice">${esc(props.notice)}</p>` : "") +
    (props.note ? `<p class="note">${esc(props.note)}</p>` : "") +
    `</section>`;

  const labels = topicLabels(props.topics, props.items);
  html += renderTopicNav(base, props.topic, props.items, labels);

  html += `<div class="feed"${props.topic === null ? ' data-all="1"' : ""}>`;
  if (visible.length === 0) {
    html += `<p class="empty" data-empty-topic>No items in this topic.</p>`;
  } else {
    let primaryAssigned = false;
    for (let i = 0; i < visible.length; i++) {
      const item = visible[i]!;
      const thumb = allowedImage(item.thumbnailUrl, props.config.imageHosts) ? item.thumbnailUrl : null;
      const isPrimary = !primaryAssigned && !!thumb;
      if (isPrimary) primaryAssigned = true;
      html += renderItemCard(item, i, base, props.next, props.thumbs, labels, thumb, isPrimary);
    }
    if (props.topic === null) {
      html += `<p class="empty" data-empty-topic hidden>No items in this topic.</p>`;
    }
  }
  html += `</div>`;

  if (props.alsoNotable.length) {
    html += `<section class="also"><h2>Also notable</h2><ul>`;
    for (let i = 0; i < props.alsoNotable.length; i++) {
      html += `<li>${esc(props.alsoNotable[i]!)}</li>`;
    }
    html += `</ul></section>`;
  }

  if (props.items.length) html += `<p class="fin">That's everything for ${props.isToday ? "today" : "this day"}.</p>`;
  return html;
}

export function renderArchiveList(days: ArchiveDay[]): string {
  let html =
    `<section class="edition-head">` +
    `<p class="edition-eyebrow">Edition index</p>` +
    `<h1>Archive</h1>` +
    `<p class="lead">Every digest, newest first.</p>` +
    `</section>`;

  if (days.length === 0) {
    html += `<p class="empty">No digests yet.</p>`;
  } else {
    html += `<ul class="days">`;
    for (let i = 0; i < days.length; i++) {
      const day = days[i]!;
      const countText = `${day.itemCount} ${day.itemCount === 1 ? "item" : "items"}`;
      html +=
        `<li><a class="day-row" href="/d/${esc(day.date)}">` +
        `<span class="day-date"><time datetime="${esc(day.date)}">${esc(formatLocalDay(day.date))}</time></span>` +
        `<span class="day-meta">` +
        (day.shortDay ? `<span class="short-pill">Short day</span>` : "") +
        `<span>${countText}</span>` +
        `<span class="day-arrow" aria-hidden="true">→</span>` +
        `</span>` +
        `</a></li>`;
    }
    html += `</ul>`;
  }
  return html;
}

export function renderSavedList(props: {
  items: Array<ViewItem & { date: string }>;
  topic: Topic | null;
  topics: TopicLabel[];
  config: Config;
  next: string;
  thumbs: boolean;
}): string {
  const visible = props.topic
    ? props.items.filter((item) => item.topic === props.topic)
    : props.items;

  let html =
    `<section class="edition-head">` +
    `<p class="edition-eyebrow">Reading shelf</p>` +
    `<h1>Saved</h1>` +
    `<p class="lead">Items you kept.</p>` +
    `</section>`;

  const labels = topicLabels(props.topics, props.items);
  html += renderTopicNav("/saved", props.topic, props.items, labels);

  html += `<div class="feed"${props.topic === null ? ' data-all="1"' : ""}>`;
  if (props.items.length === 0) {
    html += `<p class="empty" data-empty-saved>Nothing saved yet.</p>`;
  } else if (visible.length === 0) {
    html += `<p class="empty" data-empty-topic>No saved items in this topic.</p>`;
  } else {
    let primaryAssigned = false;
    for (let i = 0; i < visible.length; i++) {
      const item = visible[i]!;
      const thumb = allowedImage(item.thumbnailUrl, props.config.imageHosts) ? item.thumbnailUrl : null;
      const isPrimary = !primaryAssigned && !!thumb;
      if (isPrimary) primaryAssigned = true;
      html += renderItemCard(item, i, "/saved", props.next, props.thumbs, labels, thumb, isPrimary, item.date);
    }
    html += `<p class="empty" data-empty-topic hidden>No saved items in this topic.</p>`;
    html += `<p class="empty" data-empty-saved hidden>Nothing saved yet.</p>`;
  }
  html += `</div>`;
  return html;
}

export function renderEmptyToday(today: string): string {
  return (
    `<section class="edition-head">` +
    `<p class="edition-eyebrow"><time datetime="${esc(today)}">${esc(formatLocalDay(today))}</time></p>` +
    `<h1>Today</h1>` +
    `</section>` +
    `<div class="empty">` +
    `<p>No digest yet. <a href="/prompt">Set up your prompt</a> to get started.</p>` +
    `<p><a href="/archive">Browse the archive →</a></p>` +
    `</div>`
  );
}

export function renderMissing(message: string): string {
  return (
    `<section class="edition-head">` +
    `<p class="edition-eyebrow">404</p>` +
    `<h1>Not found</h1>` +
    `</section>` +
    `<div class="empty">` +
    `<p>${esc(message)}</p>` +
    `<p><a href="/">Back to today →</a></p>` +
    `</div>`
  );
}
