import { handlePrompt } from "./prompt";
import { configFromEnv, type Config } from "./config";
import { allowedImage, displayHostOf } from "./post";
import { CLIENT_SCRIPT } from "./client";
import { ingestAuthorized, isLocalDev, requireUiAccess } from "./auth";
import { isTopic } from "./constants";
import {
  getDigestByDate,
  getTodayOrLatestDigest,
  listArchive,
  listSavedWithTopics,
  setRead,
  setSaved,
  upsertDigest,
} from "./db";
import type { Env } from "./env";
import {
  MINIFIED_CSS,
  firstThumbOrigin,
  renderArchiveList,
  renderDigestBody,
  renderEmptyToday,
  renderLayout,
  renderMissing,
  renderSavedList,
  type Appearance,
  type PagePrefs,
} from "./render";
import { formatLocalDay, isWithinOneDayOfLocalToday, localToday } from "./time";
import { validateDigest, type ValidationIssue } from "./validate";
import { buildInfo, formatBuildLabel } from "./version";

const SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "cross-origin-opener-policy": "same-origin",
};

let cachedScriptHash: string | null = null;

async function scriptHash(): Promise<string> {
  if (cachedScriptHash) return cachedScriptHash;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(CLIENT_SCRIPT));
  const bytes = new Uint8Array(digest);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return cachedScriptHash = btoa(bin);
}

async function htmlCsp(config: Config): Promise<string> {
  const hash = await scriptHash();
  const images = [...config.imageHosts].map(host => " https://" + host).join("");
  return `default-src 'self'; script-src 'sha256-${hash}'; style-src 'unsafe-inline' 'self'; ` +
    `img-src 'self' data:${images}; connect-src 'self'; form-action 'self'; ` +
    `base-uri 'none'; object-src 'none'; frame-ancestors 'none'`;
}

function withSecurity(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
    headers.set(key, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...SECURITY_HEADERS,
    },
  });
}

// Fast FNV-1a 32-bit hash for weak ETag generation (zero crypto overhead).
function weakEtag(body: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < body.length; i++) {
    hash ^= body.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `W/"${(hash >>> 0).toString(36)}-${body.length.toString(36)}"`;
}

const CSS_ETAG = weakEtag(MINIFIED_CSS);

async function htmlResponse(request: Request, config: Config, status: 200 | 404, html: string): Promise<Response> {
  const etag = weakEtag(html);
  const csp = await htmlCsp(config);
  if (status === 200 && request.headers.get("if-none-match") === etag) {
    return new Response(null, {
      status: 304,
      headers: {
        etag,
        "cache-control": "private, no-cache",
        vary: "Cookie",
        "content-security-policy": csp,
        ...SECURITY_HEADERS,
      },
    });
  }
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "private, no-cache",
      etag,
      vary: "Cookie",
      "content-security-policy": csp,
      ...SECURITY_HEADERS,
    },
  });
}

function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  const parts = header.split(";");
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

function prefsOf(request: Request, next: string): PagePrefs {
  const cookies = parseCookies(request.headers.get("cookie"));
  const rawTheme = cookies.theme;
  const theme: Appearance =
    rawTheme === "light" || rawTheme === "dark" || rawTheme === "system" ? rawTheme : "system";
  return {
    theme,
    eink: cookies.eink === "1",
    thumbs: cookies.thumbs === "1",
    next,
  };
}

function safeNext(value: string | null, fallback: string): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) {
    return fallback;
  }
  if (!/^\/[A-Za-z0-9\-._~/?=&%]*$/.test(value)) return fallback;
  return value;
}

function buildCookie(name: string, value: string, secure: boolean): string {
  return `${name}=${value}; Path=/; Max-Age=34560000; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}

function wantsJson(request: Request): boolean {
  const accept = request.headers.get("accept");
  return accept !== null && accept.includes("application/json");
}

function badRequest(request: Request): Response {
  return wantsJson(request)
    ? jsonResponse({ ok: false, error: "bad_request" }, 400)
    : withSecurity(new Response("Bad request", { status: 400 }));
}

// Browsers say which site started a request. A missing header is allowed for old browsers.
// Origin is not checked: this app sends Referrer-Policy: no-referrer, so its own no-JS forms
// send Origin: null.
function isCrossSitePost(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  return site !== null && site !== "same-origin";
}

const FORM_DECODER = new TextDecoder();

// Returns null when the body cannot be read as a form.
async function readFormParams(request: Request): Promise<URLSearchParams | null> {
  try {
    const ct = request.headers.get("content-type") ?? "";
    if (ct.includes("application/x-www-form-urlencoded")) {
      return new URLSearchParams(FORM_DECODER.decode(await request.arrayBuffer()));
    }
    const fd = await request.formData();
    const params = new URLSearchParams();
    for (const [k, v] of fd.entries()) {
      if (typeof v === "string") params.set(k, v);
    }
    return params;
  } catch {
    return null;
  }
}

// Logs the reason and the caller's IP only. Issues are included for invalid_digest alone.
function logIngestRejected(request: Request, reason: string, issues?: ValidationIssue[]): void {
  const ip = request.headers.get("cf-connecting-ip") || null;
  if (issues === undefined) {
    console.warn({ event: "ingest_rejected", reason, ip });
    return;
  }
  const trimmed = issues.slice(0, 5).map(({ path, message }) => ({ path, message }));
  console.warn({ event: "ingest_rejected", reason, ip, issues: trimmed });
}

const dateWindowIssue = (zone: string) => ({
  code: "custom",
  message: `date must be within one day of today in ${zone}`,
  path: ["date"],
});

function redirect303(location: string, extraCookies?: string[]): Response {
  const headers = new Headers({
    location,
    ...SECURITY_HEADERS,
  });
  if (extraCookies) {
    for (const cookie of extraCookies) headers.append("set-cookie", cookie);
  }
  return new Response(null, { status: 303, headers });
}

async function handleFetch(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  const config = configFromEnv(env);

  // Public API routes (bypass Cloudflare Access UI JWT check)
  if (path === "/api/health" && method === "GET") {
    const info = buildInfo(env);
    return jsonResponse({
      ok: true,
      version: info.version,
      sha: info.sha,
      deployed_at: info.deployed_at,
    });
  }

  if (path === "/api/digests" && method === "POST") {
    const allowed = await ingestAuthorized(request.headers.get("authorization"), env.INGEST_TOKEN);
    if (!allowed) {
      logIngestRejected(request, "unauthorized");
      return jsonResponse({ error: "unauthorized" }, 401);
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      logIngestRejected(request, "invalid_json");
      return jsonResponse(
        {
          error: "invalid_digest",
          issues: [{ code: "custom", message: "Request body must be JSON", path: [] }],
        },
        400,
      );
    }

    const parsed = validateDigest(body);
    if (!parsed.success) {
      logIngestRejected(request, "invalid_digest", parsed.issues);
      return jsonResponse({ error: "invalid_digest", issues: parsed.issues }, 400);
    }

    if (!isLocalDev(request, env) && !isWithinOneDayOfLocalToday(parsed.data.date, config.timeZone)) {
      logIngestRejected(request, "date_out_of_range");
      return jsonResponse({ error: "invalid_digest", issues: [dateWindowIssue(config.timeZone)] }, 400);
    }

    for (const item of parsed.data.items) {
      const image = item.media_thumbnail_url;
      if (image && !allowedImage(image, config.imageHosts)) {
        console.log({ event: "ingest_image_dropped", host: displayHostOf(image) });
        delete item.media_thumbnail_url;
      }
    }
    const stored = await upsertDigest(env.DB, parsed.data);
    console.log({
      event: "ingest_stored",
      date: parsed.data.date,
      created: stored.created,
      item_count: stored.itemCount,
    });
    return jsonResponse(
      { id: stored.id, item_count: stored.itemCount },
      stored.created ? 201 : 200,
    );
  }

  // All non-API routes require Cloudflare Access JWT (unless DEV_BYPASS_AUTH=1)
  const denied = await requireUiAccess(request, env);
  if (denied) return withSecurity(denied);

  if (method === "POST" && isCrossSitePost(request)) {
    return withSecurity(new Response("Forbidden", { status: 403 }));
  }

  // Optional direct stylesheet route (HTML already inlines CSS for 0 extra RTTs)
  if (path === "/style.css" && method === "GET") {
    if (request.headers.get("if-none-match") === CSS_ETAG) {
      return new Response(null, {
        status: 304,
        headers: {
          etag: CSS_ETAG,
          "cache-control": "public, max-age=31536000, immutable",
          ...SECURITY_HEADERS,
        },
      });
    }
    return new Response(MINIFIED_CSS, {
      status: 200,
      headers: {
        "content-type": "text/css; charset=utf-8",
        "cache-control": "public, max-age=31536000, immutable",
        etag: CSS_ETAG,
        ...SECURITY_HEADERS,
      },
    });
  }

  const nextPath = path + url.search;
  const rawTopic = url.searchParams.get("topic") ?? "";
  const topic = isTopic(rawTopic) ? rawTopic : null;
  const buildLabel = formatBuildLabel(buildInfo(env), config.timeZone);
  if (path === "/prompt") {
    const response = await handlePrompt(request, env, config, prefsOf(request, "/prompt"), buildLabel);
    response.headers.set("content-security-policy", await htmlCsp(config));
    return withSecurity(response);
  }

  if (method === "GET") {
    if (path === "/") {
      const today = localToday(config.timeZone);
      const prefs = prefsOf(request, nextPath);
      const digest = await getTodayOrLatestDigest(env.DB, today);
      const body = digest
        ? renderDigestBody({
            config, topics: digest.topics,
            date: digest.date,
            generatedAt: digest.generatedAt,
            note: digest.note,
            shortDay: digest.shortDay,
            alsoNotable: digest.alsoNotable,
            items: digest.items,
            topic,
            next: prefs.next,
            thumbs: prefs.thumbs,
            heading: "Today",
            isToday: digest.date === today,
            notice:
              digest.date === today
                ? undefined
                : `No digest for ${formatLocalDay(today)} yet. Showing ${formatLocalDay(digest.date)}.`,
          })
        : renderEmptyToday(today);
      const preconnect = digest ? firstThumbOrigin(digest.items, topic, prefs.thumbs, config) : null;
      return htmlResponse(
        request, config,
        200,
        renderLayout(
          prefs,
          "Today · Fullstop Digest",
          "today",
          body,
          "Today's curated morning digest of selected stories with context on why each post matters.",
          preconnect,
          buildLabel,
        ),
      );
    }

    if (path === "/archive") {
      const prefs = prefsOf(request, nextPath);
      const days = await listArchive(env.DB);
      return htmlResponse(
        request, config,
        200,
        renderLayout(
          prefs,
          "Archive · Fullstop Digest",
          "archive",
          renderArchiveList(days),
          "Archive of past curated morning digests, ordered newest first.",
          null,
          buildLabel,
        ),
      );
    }

    if (path === "/saved") {
      const prefs = prefsOf(request, nextPath);
      const {items, topics} = await listSavedWithTopics(env.DB);
      const preconnect = firstThumbOrigin(items, topic, prefs.thumbs, config);
      return htmlResponse(
        request, config,
        200,
        renderLayout(
          prefs,
          "Saved · Fullstop Digest",
          "saved",
          renderSavedList({ config, topics, items, topic, next: prefs.next, thumbs: prefs.thumbs }),
          "Saved items from your morning digest reading shelf.",
          preconnect,
          buildLabel,
        ),
      );
    }

    if (path.startsWith("/d/")) {
      const date = path.slice(3);
      const prefs = prefsOf(request, nextPath);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return htmlResponse(
          request, config,
          404,
          renderLayout(
            prefs,
            "Not found · Fullstop Digest",
            "",
            renderMissing("That date is not a digest."),
            "Requested digest date was not found in Fullstop Digest.",
            null,
            buildLabel,
          ),
        );
      }
      const digest = await getDigestByDate(env.DB, date);
      if (!digest) {
        return htmlResponse(
          request, config,
          404,
          renderLayout(
            prefs,
            "Not found · Fullstop Digest",
            "",
            renderMissing("No digest for that day."),
            "No curated morning digest exists for that date.",
            null,
            buildLabel,
          ),
        );
      }
      const formattedDay = formatLocalDay(date);
      const preconnect = firstThumbOrigin(digest.items, topic, prefs.thumbs, config);
      return htmlResponse(
        request, config,
        200,
        renderLayout(
          prefs,
          `${formattedDay} · Fullstop Digest`,
          "",
          renderDigestBody({
            config, topics: digest.topics,
            date: digest.date,
            generatedAt: digest.generatedAt,
            note: digest.note,
            shortDay: digest.shortDay,
            alsoNotable: digest.alsoNotable,
            items: digest.items,
            topic,
            next: prefs.next,
            thumbs: prefs.thumbs,
            heading: formattedDay,
            isToday: false,
          }),
          `Curated morning digest for ${formattedDay}, featuring selected stories and why each matters.`,
          preconnect,
          buildLabel,
        ),
      );
    }

    const prefs = prefsOf(request, "/");
    return htmlResponse(
      request, config,
      404,
      renderLayout(
        prefs,
        "Not found · Fullstop Digest",
        "",
        renderMissing("Page not found."),
        "Page not found in Fullstop Digest.",
        null,
        buildLabel,
      ),
    );
  }

  if (method === "POST") {
    if (path === "/items/read" || path === "/items/unread") {
      const params = await readFormParams(request);
      if (!params) return badRequest(request);
      const itemUrl = params.get("url") ?? "";
      const next = safeNext(params.get("next"), "/");
      const result = await setRead(env.DB, itemUrl, path === "/items/read");
      if (!result.ok) {
        return wantsJson(request)
          ? jsonResponse({ ok: false, error: "not_found" }, 404)
          : withSecurity(new Response("Not found", { status: 404 }));
      }
      return wantsJson(request) ? jsonResponse(result, 200) : redirect303(next);
    }

    if (path === "/items/save" || path === "/items/unsave") {
      const params = await readFormParams(request);
      if (!params) return badRequest(request);
      const itemUrl = params.get("url") ?? "";
      const next = safeNext(params.get("next"), "/");
      const result = await setSaved(env.DB, itemUrl, path === "/items/save");
      if (!result.ok) {
        return wantsJson(request)
          ? jsonResponse({ ok: false, error: "not_found" }, 404)
          : withSecurity(new Response("Not found", { status: 404 }));
      }
      return wantsJson(request) ? jsonResponse(result, 200) : redirect303(next);
    }

    if (path === "/prefs") {
      const params = await readFormParams(request);
      if (!params) return badRequest(request);
      const next = safeNext(params.get("next"), "/");
      const secure = url.protocol === "https:";
      const cookies: string[] = [];
      const theme = params.get("theme");
      const eink = params.get("eink");
      const thumbs = params.get("thumbs");

      if (theme === "light" || theme === "dark" || theme === "system") {
        cookies.push(buildCookie("theme", theme, secure));
        // Choosing Light/Dark/System directly also exits e-ink unless eink=1 was explicitly sent.
        if (eink !== "1") cookies.push(buildCookie("eink", "0", secure));
      }
      if (eink === "0" || eink === "1") {
        cookies.push(buildCookie("eink", eink, secure));
      }
      if (thumbs === "0" || thumbs === "1") {
        cookies.push(buildCookie("thumbs", thumbs, secure));
      }

      if (wantsJson(request)) {
        const headers = new Headers(SECURITY_HEADERS);
        for (const cookie of cookies) headers.append("set-cookie", cookie);
        return new Response(null, { status: 204, headers });
      }
      return redirect303(next, cookies);
    }
  }

  return withSecurity(new Response("Not found", { status: 404 }));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// The one place that turns an unexpected error into a response. The log holds no headers or body.
async function serve(request: Request, env: Env): Promise<Response> {
  try {
    const response = await handleFetch(request, env);
    if (new URL(request.url).pathname === "/prompt") response.headers.set("cache-control", "private, no-store");
    return response;
  } catch (error) {
    const path = new URL(request.url).pathname;
    console.error({
      event: "unhandled_error",
      method: request.method,
      path,
      message: path === "/prompt" ? "Prompt request failed" : errorMessage(error),
    });
    if (path.startsWith("/api/")) return jsonResponse({ error: "internal_error" }, 500);
    return withSecurity(new Response("Something went wrong", {
      status: 500, headers: { "cache-control": "private, no-store" },
    }));
  }
}

const app = {
  fetch(request: Request, env: Env): Promise<Response> {
    return serve(request, env);
  },
  request(input: RequestInfo | URL, init: RequestInit | undefined, env: Env): Promise<Response> {
    return serve(new Request(input, init), env);
  },
};

export default app;
