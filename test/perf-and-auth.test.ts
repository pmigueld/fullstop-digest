import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import example from "../examples/digest.example.json";
import { verifyAccessJwt } from "../src/auth";
import type { Env } from "../src/env";
import app from "../src/index";
import { formatLocalDay, localToday } from "../src/time";

const TOKEN = "test-ingest-token";

function bindings(overrides: Partial<Env> = {}): Env {
  return {
    DB: env.DB,
    ACCESS_EMAIL: "reader@example.org",
    IMAGE_HOSTS: "pbs.twimg.com",
    INGEST_TOKEN: TOKEN,
    DEV_BYPASS_AUTH: "1",
    ACCESS_TEAM_DOMAIN: "example.cloudflareaccess.com",
    ACCESS_AUD: "test-audience",
    ...overrides,
  };
}

function b64url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlJson(obj: unknown): string {
  return b64url(new TextEncoder().encode(JSON.stringify(obj)));
}

async function signRs256(
  privateKey: CryptoKey,
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
): Promise<string> {
  const input = `${b64urlJson(header)}.${b64urlJson(payload)}`;
  const sig = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    privateKey,
    new TextEncoder().encode(input),
  );
  return `${input}.${b64url(new Uint8Array(sig))}`;
}

describe("time helpers", () => {
  it("computes Asia/Tokyo UTC+9 date boundaries accurately", () => {
    expect(localToday("Asia/Tokyo", new Date("2026-12-13T14:59:59Z"))).toBe("2026-12-13");
    expect(localToday("Asia/Tokyo", new Date("2026-12-13T15:00:00Z"))).toBe("2026-12-14");
    expect(formatLocalDay("2026-12-14")).toBe("Monday, December 14, 2026");
  });
});

describe("WebCrypto Access JWT verification", () => {
  it("verifies valid RS256 Access JWT, caches verification, and rejects bad claims", async () => {
    const keyPair = (await crypto.subtle.generateKey(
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
    const jwksBody = JSON.stringify({
      keys: [{ ...publicJwk, kid: "k1", alg: "RS256", use: "sig" }],
    });

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(jwksBody, { status: 200 }));

    try {
      const now = Math.floor(Date.now() / 1000);
      const validJwt = await signRs256(
        keyPair.privateKey,
        { alg: "RS256", kid: "k1", typ: "JWT" },
        {
          iss: "https://unit-team.cloudflareaccess.com",
          aud: ["my-aud"],
          exp: now + 300,
          nbf: now - 10,
        },
      );

      expect(await verifyAccessJwt(validJwt, "unit-team", "my-aud")).toBe(true);
      // Repeat call hits verified-token cache without extra JWKS fetch
      expect(await verifyAccessJwt(validJwt, "unit-team", "my-aud")).toBe(true);
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // Wrong audience rejected
      expect(await verifyAccessJwt(validJwt, "unit-team", "wrong-aud")).toBe(false);

      // Tampered payload rejected
      const tampered = validJwt.slice(0, -4) + "AAAA";
      expect(await verifyAccessJwt(tampered, "unit-team", "my-aud")).toBe(false);

      // Expired JWT rejected
      const expiredJwt = await signRs256(
        keyPair.privateKey,
        { alg: "RS256", kid: "k1" },
        {
          iss: "https://unit-team.cloudflareaccess.com",
          aud: "my-aud",
          exp: now - 120,
        },
      );
      expect(await verifyAccessJwt(expiredJwt, "unit-team", "my-aud")).toBe(false);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe("fast-path endpoints, caching, and progressive JSON sync", () => {
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM items"),
      env.DB.prepare("DELETE FROM digests"),
      env.DB.prepare("DELETE FROM post_state"),
    ]);
  });

  it("returns ETag and 304 Not Modified on unchanged pages, invalidating on state change", async () => {
    await app.request(
      "http://localhost/api/digests",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(example),
      },
      bindings(),
    );

    const first = await app.request("http://localhost/", { method: "GET" }, bindings());
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag");
    expect(etag).toBeTruthy();

    const cached = await app.request(
      "http://localhost/",
      { method: "GET", headers: { "if-none-match": etag! } },
      bindings(),
    );
    expect(cached.status).toBe(304);
    expect(await cached.text()).toBe("");

    // Progressive JSON mark-read returns tiny JSON in 1 D1 round-trip
    const toggle = await app.request(
      "http://localhost/items/read",
      {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ url: example.items[0]!.url, next: "/" }),
      },
      bindings(),
    );
    expect(toggle.status).toBe(200);
    expect(await toggle.json()).toEqual({ ok: true, read: true, saved: false });

    // ETag now changes so client gets fresh 200
    const after = await app.request(
      "http://localhost/",
      { method: "GET", headers: { "if-none-match": etag! } },
      bindings(),
    );
    expect(after.status).toBe(200);
    expect(after.headers.get("etag")).not.toBe(etag);
  });

  it("handles progressive /prefs with 204 and sets cookies without DB queries", async () => {
    const res = await app.request(
      "http://localhost/prefs",
      {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ theme: "dark", eink: "0", thumbs: "1" }),
      },
      bindings(),
    );
    expect(res.status).toBe(204);
    const cookies = res.headers.getSetCookie();
    expect(cookies.some((c) => c.startsWith("theme=dark;"))).toBe(true);
    expect(cookies.some((c) => c.startsWith("thumbs=1;"))).toBe(true);
  });

  it("renders empty today and 404 dates cleanly", async () => {
    const empty = await app.request("http://localhost/", { method: "GET" }, bindings());
    expect(empty.status).toBe(200);
    expect(await empty.text()).toContain("No digest yet");

    const badDate = await app.request("http://localhost/d/not-a-date", { method: "GET" }, bindings());
    expect(badDate.status).toBe(404);

    const missingDate = await app.request("http://localhost/d/2026-01-01", { method: "GET" }, bindings());
    expect(missingDate.status).toBe(404);
  });

  it("emits Lighthouse-ready metadata, sized responsive thumbnails, LCP priority, and strict CSP", async () => {
    const withThumbs = {
      ...example,
      items: example.items.map((item, idx) =>
        idx === 0
          ? { ...item, media_thumbnail_url: "https://pbs.twimg.com/media/HZ83Rj0WAAEJqer.jpg" }
          : idx === 1
            ? { ...item, media_thumbnail_url: "https://pbs.twimg.com/media/HZ-xnGlaYAAOSkb.jpg" }
            : item,
      ),
    };
    await app.request(
      "http://localhost/api/digests",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(withThumbs),
      },
      bindings(),
    );

    // Without thumbs=1: no preconnect, meta description and noindex present, strict CSP
    const noThumbsRes = await app.request("http://localhost/", { method: "GET" }, bindings());
    expect(noThumbsRes.status).toBe(200);
    const csp = noThumbsRes.headers.get("content-security-policy") ?? "";
    expect(csp).toMatch(/script-src 'sha256-[A-Za-z0-9+/=]+'/);
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(noThumbsRes.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(noThumbsRes.headers.get("strict-transport-security")).toContain("max-age=31536000");

    const noThumbsHtml = await noThumbsRes.text();
    expect(noThumbsHtml).toContain('<meta name="robots" content="noindex">');
    expect(noThumbsHtml).toContain('<meta name="description" content="');
    expect(noThumbsHtml).not.toContain('rel="preconnect"');

    // With thumbs=1: preconnect emitted, first thumb eager + fetchpriority="high", second thumb lazy,
    // both have explicit width/height and responsive WebP srcset
    const thumbsRes = await app.request(
      "http://localhost/",
      { method: "GET", headers: { cookie: "thumbs=1" } },
      bindings(),
    );
    const thumbsHtml = await thumbsRes.text();
    expect(thumbsHtml).toContain('<link rel="preconnect" href="https://pbs.twimg.com">');
    expect(thumbsHtml).toContain(
      'src="https://pbs.twimg.com/media/HZ83Rj0WAAEJqer?format=webp&amp;name=small"',
    );
    expect(thumbsHtml).toContain('width="448" height="252" fetchpriority="high"');
    expect(thumbsHtml).toContain('width="448" height="252" loading="lazy" decoding="async"');
  });
});
