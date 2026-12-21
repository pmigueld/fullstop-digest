import { env } from "cloudflare:test";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyAccessJwt } from "../src/auth";
import type { Env } from "../src/env";
import app from "../src/index";

const TEAM = "security-team.cloudflareaccess.com";
const AUD = "security-aud";
const TOKEN = "test-ingest-token";
const LOCAL = "http://localhost";
const POST_URL = "https://x.com/alice/status/1";

const encoder = new TextEncoder();
const RSA = {
  name: "RSASSA-PKCS1-v1_5",
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: "SHA-256",
};

function b64url(bytes: Uint8Array): string {
  let bin = "";
  for (const byte of bytes) bin += String.fromCharCode(byte);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function part(value: unknown): string {
  return b64url(encoder.encode(JSON.stringify(value)));
}

async function sign(key: CryptoKey, header: unknown, payload: unknown): Promise<string> {
  const input = `${part(header)}.${part(payload)}`;
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, encoder.encode(input));
  return `${input}.${b64url(new Uint8Array(sig))}`;
}

function bindings(overrides: Partial<Env> = {}): Env {
  return {
    DB: env.DB,
    ACCESS_EMAIL: "reader@example.org",
    INGEST_TOKEN: TOKEN,
    DEV_BYPASS_AUTH: "1",
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD: AUD,
    ...overrides,
  };
}

describe("forged sign-in tokens", () => {
  let owner: CryptoKeyPair;
  let attacker: CryptoKeyPair;
  let publicJwk: JsonWebKey;

  beforeAll(async () => {
    owner = (await crypto.subtle.generateKey(RSA, true, ["sign", "verify"])) as CryptoKeyPair;
    attacker = (await crypto.subtle.generateKey(RSA, true, ["sign", "verify"])) as CryptoKeyPair;
    publicJwk = (await crypto.subtle.exportKey("jwk", owner.publicKey)) as JsonWebKey;
  });

  beforeEach(() => {
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => new Response(JSON.stringify({ keys: [{ ...publicJwk, kid: "k1", alg: "RS256" }] })),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("accepts a genuine token and refuses every forged or altered one", async () => {
    const now = Math.floor(Date.now() / 1000);
    const header = { alg: "RS256", kid: "k1" };
    const claims = { iss: `https://${TEAM}`, aud: [AUD], exp: now + 600, nbf: now - 5 };
    const genuine = await sign(owner.privateKey, header, claims);
    const [head, body, sig] = genuine.split(".") as [string, string, string];
    const owned = (changes: object) => sign(owner.privateKey, header, { ...claims, ...changes });

    const hmacKey = await crypto.subtle.importKey(
      "raw",
      encoder.encode(JSON.stringify(publicJwk)),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const hsInput = `${part({ alg: "HS256", kid: "k1" })}.${body}`;
    const hsSig = await crypto.subtle.sign("HMAC", hmacKey, encoder.encode(hsInput));

    const forged: Record<string, string> = {
      "no algorithm, empty signature": `${part({ alg: "none", kid: "k1" })}.${body}.`,
      "no algorithm, junk signature": `${part({ alg: "none", kid: "k1" })}.${body}.AAAA`,
      "public key reused as an HMAC secret": `${hsInput}.${b64url(new Uint8Array(hsSig))}`,
      "signed with another key": await sign(attacker.privateKey, header, claims),
      "key supplied inside the token": await sign(
        attacker.privateKey,
        { ...header, jwk: await crypto.subtle.exportKey("jwk", attacker.publicKey) },
        claims,
      ),
      "key address supplied inside the token": await sign(
        attacker.privateKey,
        { ...header, jku: "https://evil.test/jwks" },
        claims,
      ),
      "changed payload, original signature": `${head}.${part({ ...claims, exp: now + 9999 })}.${sig}`,
      "other team": await owned({ iss: "https://evil.cloudflareaccess.com" }),
      "issuer with a trailing slash": await owned({ iss: `https://${TEAM}/` }),
      "other application": await owned({ aud: ["other-app"] }),
      "no application": await owned({ aud: undefined }),
      "application name with a suffix": await owned({ aud: `${AUD}x` }),
      expired: await owned({ exp: now - 600 }),
      "no expiry": await owned({ exp: undefined }),
      "expiry as text": await owned({ exp: String(now + 600) }),
      "not valid yet": await owned({ nbf: now + 600 }),
      "no key id": await sign(owner.privateKey, { alg: "RS256" }, claims),
      "four parts": `${genuine}.x`,
      empty: "",
    };

    expect(await verifyAccessJwt(genuine, TEAM, AUD)).toBe(true);
    for (const [name, token] of Object.entries(forged)) {
      expect(await verifyAccessJwt(token, TEAM, AUD), name).toBe(false);
    }
  });

  it("answers 403 on every route but the two API calls", async () => {
    const routes: Array<[string, string]> = [
      ["GET", "/"],
      ["GET", "/archive"],
      ["GET", "/saved"],
      ["GET", "/d/2026-12-14"],
      ["GET", "/style.css"],
      ["GET", "/api/digests"],
      ["GET", "/api/digests/"],
      ["GET", "/api/digests/..%2fsaved"],
      ["GET", "/api/health/../saved"],
      ["GET", "/API/HEALTH"],
      ["HEAD", "/"],
      ["PUT", "/api/digests"],
      ["DELETE", "/api/digests"],
      ["POST", "/items/read"],
      ["POST", "/items/save"],
      ["POST", "/prefs"],
    ];
    const bound = bindings({ DEV_BYPASS_AUTH: undefined });
    for (const [method, path] of routes) {
      const response = await app.request(`https://reader.example.workers.dev${path}`, { method }, bound);
      expect(response.status, `${method} ${path}`).toBe(403);
    }
  });
});

describe("hostile content", () => {
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM items"),
      env.DB.prepare("DELETE FROM digests"),
    ]);
  });

  it("escapes markup in every digest field and in the address", async () => {
    const markup = `"'><img src=x onerror=alert(1)><script>alert(1)</script></style></title><svg/onload=alert(1)>`;
    const stored = await app.request(
      `${LOCAL}/api/digests`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({
          date: "2026-12-14",
          note: markup,
          also_notable: [markup],
          items: [
            {
              title: markup,
              url: POST_URL,
              author: "alice",
              summary: markup,
              why_it_matters: markup,
              topic: "other",
              caveat_note: markup,
              media_thumbnail_url: `https://pbs.twimg.com/"onerror="alert(1)"x="<svg/onload=alert(1)>`,
            },
          ],
        }),
      },
      bindings(),
    );
    expect(stored.status).toBe(201);

    for (const path of [
      "/d/2026-12-14",
      `/d/2026-12-14?"><script>alert(1)</script>`,
      "/d/%22%3E%3Csvg/onload=alert(1)%3E",
      `/missing"><svg onload=alert(1)>?a="'<>`,
    ]) {
      const response = await app.request(
        `${LOCAL}${path}`,
        { headers: { cookie: 'thumbs=1; theme="><script>; eink=<b>' } },
        bindings(),
      );
      const html = await response.text();
      // The page's own inline script is the only one, and no markup from the content survives.
      expect(html.split("<script").length - 1, path).toBe(1);
      expect(html, path).not.toContain("<img src=x");
      expect(html, path).not.toContain("<svg/onload");
      expect(html, path).not.toContain("<svg onload");
      expect(html, path).not.toMatch(/<[^>]*\son(?:error|load)="/);
    }
  });

  it("never redirects to another site", async () => {
    const pieces = ["/", "//", "\\", ".", "..", "@", "evil.test", ":", "?", "#", "%2f", "%5c", "%0d%0a", "\t", "\n", "https:", " ", "&", "~", "/."];
    let seed = 7;
    const next = (max: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return seed % max;
    };
    for (let i = 0; i < 1500; i++) {
      let target = next(5) === 0 ? "" : "/";
      for (let n = 1 + next(5); n > 0; n--) target += pieces[next(pieces.length)]!;
      const response = await app.request(
        `${LOCAL}/prefs`,
        {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ theme: "dark", next: target }),
        },
        bindings(),
      );
      const location = response.headers.get("location")!;
      expect(new URL(location, "https://reader.test/x").origin, JSON.stringify(target)).toBe(
        "https://reader.test",
      );
    }
  });
});
