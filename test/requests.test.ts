import { env } from "cloudflare:test";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import example from "../examples/digest.example.json";
import { isLocalDev, verifyAccessJwt } from "../src/auth";
import type { Env } from "../src/env";
import app from "../src/index";
import { canonicalKey } from "../src/post";

const TOKEN = "requests-ingest-token";
// A different team name from test/perf-and-auth.test.ts, so the module-level caches stay separate.
const TEAM = "reader-review";
const AUD = "requests-audience";
const EMAIL = "owner@reader.example";
const KID = "requests-key-1";
const ISSUER = `https://${TEAM}.cloudflareaccess.com`;
const PUBLIC = "https://reader.example.workers.dev";
const LOCAL = "http://localhost";
// 13:00 in Asia/Tokyo on 21 December 2026. Tests pin the clock to this so the date window is fixed.
const NOW = new Date("2026-12-21T04:00:00Z");
const TODAY = "2026-12-21";
const WINDOW_ISSUE = {
  code: "custom",
  message: "date must be within one day of today in Asia/Tokyo",
  path: ["date"],
};

const item0 = example.items[0]!;
const item1 = example.items[1]!;

let keyPair: CryptoKeyPair;
let jwksBody: string;

function b64url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlJson(obj: unknown): string {
  return b64url(new TextEncoder().encode(JSON.stringify(obj)));
}

// Claims override the defaults. Passing `email: undefined` leaves the claim out.
async function accessToken(claims: Record<string, unknown> = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = b64urlJson({ alg: "RS256", kid: KID, typ: "JWT" });
  const payload = b64urlJson({
    iss: ISSUER,
    aud: AUD,
    exp: now + 300,
    nbf: now - 10,
    email: EMAIL,
    ...claims,
  });
  const input = `${header}.${payload}`;
  const sig = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    keyPair.privateKey,
    new TextEncoder().encode(input),
  );
  return `${input}.${b64url(new Uint8Array(sig))}`;
}

// Production-like by default: DEV_BYPASS_AUTH is unset.
function bindings(overrides: Partial<Env> = {}): Env {
  return {
    DB: env.DB,
    TIME_ZONE: "Asia/Tokyo",
    IMAGE_HOSTS: "pbs.twimg.com",
    INGEST_TOKEN: TOKEN,
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD: AUD,
    ACCESS_EMAIL: EMAIL,
    ...overrides,
  };
}

function localBindings(overrides: Partial<Env> = {}): Env {
  return bindings({ DEV_BYPASS_AUTH: "1", ...overrides });
}

// A DB binding where every call fails, to simulate D1 being down.
const failingDb = {
  prepare() {
    throw new Error("database offline");
  },
  batch() {
    throw new Error("database offline");
  },
} as unknown as D1Database;

function digestOn(date: string) {
  return { ...example, date };
}

type IngestOptions = {
  token?: string | null;
  base?: string;
  bound?: Env;
  headers?: Record<string, string>;
  raw?: string;
};

function ingest(body: unknown, options: IngestOptions = {}): Promise<Response> {
  const token = options.token === undefined ? TOKEN : options.token;
  const headers = new Headers({ "content-type": "application/json", ...options.headers });
  if (token !== null) headers.set("authorization", `Bearer ${token}`);
  return app.request(
    `${options.base ?? PUBLIC}/api/digests`,
    { method: "POST", headers, body: options.raw ?? JSON.stringify(body) },
    options.bound ?? bindings(),
  );
}

async function signedHeaders(extra: Record<string, string> = {}): Promise<Headers> {
  return new Headers({ "cf-access-jwt-assertion": await accessToken(), ...extra });
}

async function signedGet(
  path: string,
  bound: Env = bindings(),
  extra: Record<string, string> = {},
): Promise<Response> {
  return app.request(
    `${PUBLIC}${path}`,
    { method: "GET", headers: await signedHeaders(extra) },
    bound,
  );
}

async function signedPost(
  path: string,
  fields: Record<string, string>,
  extra: Record<string, string> = {},
  bound: Env = bindings(),
): Promise<Response> {
  return app.request(
    `${PUBLIC}${path}`,
    {
      method: "POST",
      headers: await signedHeaders({
        "content-type": "application/x-www-form-urlencoded",
        ...extra,
      }),
      body: new URLSearchParams(fields),
    },
    bound,
  );
}

async function seedLocally(): Promise<void> {
  const res = await ingest(example, { base: LOCAL, bound: localBindings() });
  expect(res.status).toBe(201);
}

async function itemStates(): Promise<unknown[]> {
  const { results } = await env.DB.prepare(
    "SELECT post_id, read_at, saved_at FROM post_state ORDER BY post_id",
  ).all();
  return results;
}

async function stateOf(url: string) {
  return env.DB.prepare("SELECT read_at, saved_at FROM post_state WHERE post_id = ?")
    .bind(canonicalKey(url))
    .first<{ read_at: string | null; saved_at: string | null }>();
}

function article(html: string, url: string): string {
  const start = html.indexOf(`data-url="${url}"`);
  expect(start).toBeGreaterThan(-1);
  const end = html.indexOf("</article>", start);
  return html.slice(start, end);
}

function spyLogs() {
  return {
    warn: vi.spyOn(console, "warn").mockImplementation(() => {}),
    log: vi.spyOn(console, "log").mockImplementation(() => {}),
    error: vi.spyOn(console, "error").mockImplementation(() => {}),
  };
}

function expectSecurityHeaders(res: Response): void {
  expect(res.headers.get("x-frame-options")).toBe("DENY");
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  expect(res.headers.get("referrer-policy")).toBe("no-referrer");
}

async function expectDateRefused(res: Response): Promise<void> {
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({ error: "invalid_digest", issues: [WINDOW_ISSUE] });
}

beforeAll(async () => {
  keyPair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const publicJwk = (await crypto.subtle.exportKey("jwk", keyPair.publicKey)) as JsonWebKey;
  jwksBody = JSON.stringify({ keys: [{ ...publicJwk, kid: KID, alg: "RS256", use: "sig" }] });
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.spyOn(globalThis, "fetch").mockImplementation(
    async () => new Response(jwksBody, { status: 200 }),
  );
  await env.DB.batch([
    env.DB.prepare("DELETE FROM items"),
    env.DB.prepare("DELETE FROM digests"),
    env.DB.prepare("DELETE FROM post_state"),
  ]);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("local sign-in bypass", () => {
  it.each(["http://localhost:8787", "http://127.0.0.1:8787", "http://[::1]:8787"])(
    "skips sign-in for DEV_BYPASS_AUTH=1 on %s",
    async (base) => {
      const res = await app.request(`${base}/archive`, { method: "GET" }, localBindings());
      expect(res.status).toBe(200);
    },
  );

  it("gives 403 on a public hostname even with DEV_BYPASS_AUTH=1", async () => {
    const res = await app.request(
      `${PUBLIC}/`,
      { method: "GET" },
      bindings({ DEV_BYPASS_AUTH: "1" }),
    );
    expect(res.status).toBe(403);
  });

  it("reports local only for the three loopback names, with the variable set to 1", () => {
    const on = localBindings();
    for (const url of ["http://localhost/", "http://127.0.0.1/", "http://[::1]/"]) {
      expect(isLocalDev(new Request(url), on)).toBe(true);
    }
    expect(isLocalDev(new Request(`${PUBLIC}/`), on)).toBe(false);
    expect(isLocalDev(new Request("http://localhost/"), bindings())).toBe(false);
    expect(
      isLocalDev(new Request("http://localhost/"), bindings({ DEV_BYPASS_AUTH: "true" })),
    ).toBe(false);
  });

  it("keeps GET /api/digests answering 403 without sign-in", async () => {
    const res = await app.request(`${PUBLIC}/api/digests`, { method: "GET" }, bindings());
    expect(res.status).toBe(403);
  });
});

describe("who signed in", () => {
  it("accepts the expected email", async () => {
    const res = await signedGet("/");
    expect(res.status).toBe(200);
  });

  it("accepts the expected email in a different case and with surrounding spaces", async () => {
    const jwt = await accessToken({ email: "  OWNER@Reader.Example " });
    const res = await app.request(
      `${PUBLIC}/`,
      { method: "GET", headers: { "cf-access-jwt-assertion": jwt } },
      bindings(),
    );
    expect(res.status).toBe(200);
  });

  it("refuses a token for a different email", async () => {
    const jwt = await accessToken({ email: "someone@else.example" });
    const res = await app.request(
      `${PUBLIC}/`,
      { method: "GET", headers: { "cf-access-jwt-assertion": jwt } },
      bindings(),
    );
    expect(res.status).toBe(403);
  });

  it("refuses a token with no email claim when ACCESS_EMAIL is set", async () => {
    const jwt = await accessToken({ email: undefined });
    const res = await app.request(
      `${PUBLIC}/`,
      { method: "GET", headers: { "cf-access-jwt-assertion": jwt } },
      bindings(),
    );
    expect(res.status).toBe(403);
  });

  it("refuses a token whose email claim is not a string", async () => {
    for (const email of [42, ["owner@reader.example"], { address: EMAIL }, null]) {
      const jwt = await accessToken({ email });
      const res = await app.request(
        `${PUBLIC}/`,
        { method: "GET", headers: { "cf-access-jwt-assertion": jwt } },
        bindings(),
      );
      expect(res.status).toBe(403);
    }
  });

  it("refuses valid tokens when ACCESS_EMAIL is unset or blank", async () => {
    const jwt = await accessToken({ email: "someone@else.example" });
    for (const value of [undefined, "", "   "]) {
      const res = await app.request(
        `${PUBLIC}/`,
        { method: "GET", headers: { "cf-access-jwt-assertion": jwt } },
        bindings({ ACCESS_EMAIL: value }),
      );
      expect(res.status).toBe(403);
    }
  });

  it("trims a padded ACCESS_EMAIL setting", async () => {
    const res = await signedGet("/", bindings({ ACCESS_EMAIL: `  ${EMAIL}  ` }));
    expect(res.status).toBe(200);
  });

  it("keeps the verified-token cache separate for each expected email", async () => {
    const jwt = await accessToken({ email: EMAIL });
    expect(await verifyAccessJwt(jwt, TEAM, AUD, EMAIL)).toBe(true);
    // Cached as valid for EMAIL, but must not be accepted for another expected email.
    expect(await verifyAccessJwt(jwt, TEAM, AUD, "other@reader.example")).toBe(false);

    // Same for a token cached with no expected email: it must not pass once one is set.
    const noEmail = await accessToken({ email: undefined });
    expect(await verifyAccessJwt(noEmail, TEAM, AUD)).toBe(true);
    expect(await verifyAccessJwt(noEmail, TEAM, AUD, EMAIL)).toBe(false);
  });
});

describe("refusing actions sent from other sites", () => {
  it.each(["cross-site", "same-site", "none"])(
    "refuses a POST with Sec-Fetch-Site: %s and changes nothing",
    async (site) => {
      await seedLocally();
      const before = await itemStates();

      const marked = await signedPost(
        "/items/read",
        { url: item0.url, next: "/" },
        { "sec-fetch-site": site },
      );
      expect(marked.status).toBe(403);
      expect(await itemStates()).toEqual(before);

      const prefs = await signedPost("/prefs", { theme: "dark" }, { "sec-fetch-site": site });
      expect(prefs.status).toBe(403);
      expect(prefs.headers.getSetCookie()).toEqual([]);
      expect(await itemStates()).toEqual(before);
    },
  );

  it("accepts same-origin and a missing Sec-Fetch-Site header", async () => {
    await seedLocally();
    const same = await signedPost(
      "/items/read",
      { url: item0.url, next: "/" },
      { "sec-fetch-site": "same-origin" },
    );
    expect(same.status).toBe(303);
    expect((await stateOf(item0.url))?.read_at).toBeTruthy();

    const missing = await signedPost("/items/read", { url: item1.url, next: "/" });
    expect(missing.status).toBe(303);
    expect((await stateOf(item1.url))?.read_at).toBeTruthy();
  });

  it("does not apply the check to /api/digests", async () => {
    const res = await ingest(digestOn(TODAY), {
      headers: { "sec-fetch-site": "cross-site" },
    });
    expect(res.status).toBe(201);
  });
});

describe("only digests for about today", () => {
  it("accepts yesterday, today and tomorrow in Asia/Tokyo", async () => {
    for (const date of ["2026-12-20", "2026-12-21", "2026-12-22"]) {
      const res = await ingest(digestOn(date));
      expect(res.status, date).toBe(201);
    }
  });

  it("refuses two days either side of today", async () => {
    await expectDateRefused(await ingest(digestOn("2026-12-19")));
    await expectDateRefused(await ingest(digestOn("2026-12-23")));
  });

  it("counts the day in Asia/Tokyo, not UTC", async () => {
    // 16:30 UTC is 01:30 on 22 December in Asia/Tokyo.
    vi.setSystemTime(new Date("2026-12-21T16:30:00Z"));
    await expectDateRefused(await ingest(digestOn("2026-12-20")));
    expect((await ingest(digestOn("2026-12-21"))).status).toBe(201);
    expect((await ingest(digestOn("2026-12-23"))).status).toBe(201);
    await expectDateRefused(await ingest(digestOn("2026-12-24")));
  });

  it("still loads the sample digest locally, and refuses it on a public host", async () => {
    const local = await ingest(example, { base: LOCAL, bound: localBindings() });
    expect(local.status).toBe(201);
    await expectDateRefused(await ingest(example));
  });
});

describe("images only from X", () => {
  it("sets img-src to self, data and the X image host", async () => {
    const res = await signedGet("/");
    const csp = res.headers.get("content-security-policy") ?? "";
    const imgSrc = csp
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith("img-src"));
    expect(imgSrc).toBe("img-src 'self' data: https://pbs.twimg.com");
  });

  it("renders no image, thumbnail slot or preconnect for an item from another host", async () => {
    await seedLocally();
    const otherHost = "https://images.example.net/photo.jpg";
    // Stored with SQL, since the other host is one the app no longer accepts.
    await env.DB.prepare("UPDATE items SET media_thumbnail_url = ? WHERE url = ?")
      .bind(otherHost, item0.url)
      .run();

    for (const path of ["/", "/d/2026-12-14"]) {
      const html = await (await signedGet(path, bindings(), { cookie: "thumbs=1" })).text();
      expect(article(html, item0.url)).not.toContain("<img");
      expect(article(html, item0.url)).not.toContain("thumb-slot");
      expect(html).not.toContain("<img");
      expect(html).not.toContain('rel="preconnect"');
    }

    // Control: an X-hosted image on the same item does show, with its preconnect.
    await env.DB.prepare("UPDATE items SET media_thumbnail_url = ? WHERE url = ?")
      .bind("https://pbs.twimg.com/media/HZ83Rj0WAAEJqer.jpg", item0.url)
      .run();
    const html = await (await signedGet("/", bindings(), { cookie: "thumbs=1" })).text();
    expect(article(html, item0.url)).toContain("<img");
    expect(html).toContain('<link rel="preconnect" href="https://pbs.twimg.com">');
  });
});

describe("no raw crashes", () => {
  it("answers a malformed multipart body on an item route with 400 text", async () => {
    const res = await app.request(
      `${LOCAL}/items/read`,
      {
        method: "POST",
        headers: { "content-type": "multipart/form-data; boundary=x" },
        body: "not a multipart body",
      },
      localBindings(),
    );
    expect(res.status).toBe(400);
    expect(await res.text()).toBe("Bad request");
    expectSecurityHeaders(res);
  });

  it("answers an unsupported JSON body on /prefs with 400 text", async () => {
    const res = await app.request(
      `${LOCAL}/prefs`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"theme":"dark"}',
      },
      localBindings(),
    );
    expect(res.status).toBe(400);
    expect(await res.text()).toBe("Bad request");
    expectSecurityHeaders(res);
  });

  it("answers a bad form body with JSON when the caller wants JSON", async () => {
    const res = await app.request(
      `${LOCAL}/items/save`,
      {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: "{}",
      },
      localBindings(),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: "bad_request" });
    expectSecurityHeaders(res);
  });

  it("answers a POST with no form body at all with 400", async () => {
    const res = await app.request(`${LOCAL}/prefs`, { method: "POST" }, localBindings());
    expect(res.status).toBe(400);
  });

  it("answers a database failure on the API with a clean 500", async () => {
    const spies = spyLogs();
    const res = await ingest(digestOn(TODAY), { bound: bindings({ DB: failingDb }) });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "internal_error" });
    expectSecurityHeaders(res);
    expect(spies.error).toHaveBeenCalledWith({
      event: "unhandled_error",
      method: "POST",
      path: "/api/digests",
      message: "database offline",
    });
  });

  it("answers a database failure on a page with a clean 500", async () => {
    const spies = spyLogs();
    const res = await signedGet("/", bindings({ DB: failingDb }));
    expect(res.status).toBe(500);
    expect(await res.text()).toBe("Something went wrong");
    expectSecurityHeaders(res);
    expect(res.headers.get("content-security-policy")).toBeNull();
    expect(spies.error).toHaveBeenCalledWith({
      event: "unhandled_error",
      method: "GET",
      path: "/",
      message: "database offline",
    });
  });
});

describe("logs for operators", () => {
  it("logs an unauthorized ingest with the caller's IP and no issues", async () => {
    const spies = spyLogs();
    const res = await ingest(example, {
      token: "wrong-token-value",
      headers: { "cf-connecting-ip": "203.0.113.9" },
    });
    expect(res.status).toBe(401);
    expect(spies.warn).toHaveBeenCalledTimes(1);
    const logged = spies.warn.mock.calls[0]![0] as Record<string, unknown>;
    expect(logged).toEqual({ event: "ingest_rejected", reason: "unauthorized", ip: "203.0.113.9" });
    expect(Object.keys(logged)).not.toContain("issues");
  });

  it("logs invalid JSON with a null IP when the header is absent", async () => {
    const spies = spyLogs();
    const res = await ingest(undefined, { raw: "{not json" });
    expect(res.status).toBe(400);
    expect(spies.warn).toHaveBeenCalledWith({
      event: "ingest_rejected",
      reason: "invalid_json",
      ip: null,
    });
  });

  it("logs at most five issues, each with only path and message", async () => {
    const spies = spyLogs();
    const bad = {
      ...example,
      items: example.items.map((item) => ({ ...item, title: "", summary: "", topic: "nope!" })),
    };
    const res = await ingest(bad, { headers: { "cf-connecting-ip": "203.0.113.9" } });
    expect(res.status).toBe(400);
    const logged = spies.warn.mock.calls[0]![0] as {
      event: string;
      reason: string;
      ip: string | null;
      issues: Array<Record<string, unknown>>;
    };
    expect(logged.event).toBe("ingest_rejected");
    expect(logged.reason).toBe("invalid_digest");
    expect(logged.ip).toBe("203.0.113.9");
    expect(logged.issues).toHaveLength(5);
    for (const issue of logged.issues) {
      expect(Object.keys(issue).sort()).toEqual(["message", "path"]);
    }
    expect(logged.issues[0]).toEqual({
      path: ["items", 0, "title"],
      message: "String must contain at least 1 character",
    });
  });

  it("logs a date outside the window without issues", async () => {
    const spies = spyLogs();
    await expectDateRefused(
      await ingest(digestOn("2026-12-19"), { headers: { "cf-connecting-ip": "203.0.113.9" } }),
    );
    const logged = spies.warn.mock.calls[0]![0] as Record<string, unknown>;
    expect(logged).toEqual({
      event: "ingest_rejected",
      reason: "date_out_of_range",
      ip: "203.0.113.9",
    });
    expect(Object.keys(logged)).not.toContain("issues");
  });

  it("logs a stored digest with its date, whether it was created, and the item count", async () => {
    const spies = spyLogs();
    expect((await ingest(digestOn(TODAY))).status).toBe(201);
    expect(spies.log).toHaveBeenLastCalledWith({
      event: "ingest_stored",
      date: TODAY,
      created: true,
      item_count: 3,
    });
    expect((await ingest(digestOn(TODAY))).status).toBe(200);
    expect(spies.log).toHaveBeenLastCalledWith({
      event: "ingest_stored",
      date: TODAY,
      created: false,
      item_count: 3,
    });
  });

  it("never logs the token, the digest text, form fields, cookies or the email", async () => {
    const spies = spyLogs();
    const jwt = await accessToken();
    const wrongToken = "wrong-token-value";

    await ingest(example, { token: wrongToken, base: PUBLIC });
    await ingest(undefined, { raw: "{not json", base: PUBLIC });
    await ingest(
      { ...example, items: example.items.map((item) => ({ ...item, title: "", topic: "nope!" })) },
      { base: PUBLIC },
    );
    await ingest(digestOn("2026-12-01"), { base: PUBLIC });
    expect((await ingest(digestOn(TODAY), { base: PUBLIC })).status).toBe(201);
    await app.request(
      `${PUBLIC}/items/read`,
      {
        method: "POST",
        headers: {
          cookie: "session=COOKIE-SECRET",
          "cf-access-jwt-assertion": jwt,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ url: item0.url, next: "/" }),
      },
      bindings(),
    );
    await ingest(digestOn(TODAY), { base: PUBLIC, bound: bindings({ DB: failingDb }) });

    const logged = JSON.stringify([
      ...spies.warn.mock.calls,
      ...spies.log.mock.calls,
      ...spies.error.mock.calls,
    ]);
    expect(logged).toContain('"event":"ingest_stored"');
    expect(logged).toContain('"event":"unhandled_error"');
    for (const secret of [
      TOKEN,
      wrongToken,
      "Bearer",
      jwt,
      EMAIL,
      "COOKIE-SECRET",
      item0.title,
      item0.summary,
      item0.why_it_matters,
      item0.url,
    ]) {
      expect(logged).not.toContain(secret);
    }
  });
});
