import type { Env } from "./env";

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();

const JWKS_TTL_MS = 10 * 60 * 1000;
const JWKS_REFRESH_COOLDOWN_MS = 30 * 1000;
const VERIFIED_TOKEN_TTL_MS = 60 * 1000;
const CLOCK_TOLERANCE_SEC = 30;

type JwksCacheEntry = {
  keys: Map<string, CryptoKey>;
  fetchedAt: number;
};

type JwkItem = JsonWebKey & { kid?: string; alg?: string; kty?: string };

const jwksCache = new Map<string, JwksCacheEntry>();
const verifiedTokens = new Map<string, number>();

export function accessIssuer(teamDomain: string): string {
  let host = teamDomain.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (!host.endsWith(".cloudflareaccess.com")) {
    host = `${host}.cloudflareaccess.com`;
  }
  return `https://${host}`;
}

function base64UrlToBytes(input: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) return null;
  const pad = input.length % 4;
  const base64 = input.replace(/-/g, "+").replace(/_/g, "/") + (pad ? "=".repeat(4 - pad) : "");
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function fetchJwks(issuer: string): Promise<Map<string, CryptoKey>> {
  const response = await fetch(`${issuer}/cdn-cgi/access/certs`, {
    cf: { cacheTtl: 600, cacheEverything: true },
  } as RequestInit);
  if (!response.ok) throw new Error(`JWKS fetch failed: ${response.status}`);
  const data = (await response.json()) as { keys?: JwkItem[] };
  const keys = new Map<string, CryptoKey>();
  for (const jwk of data.keys ?? []) {
    if (jwk.kty !== "RSA" || !jwk.kid) continue;
    try {
      const cryptoKey = await crypto.subtle.importKey(
        "jwk",
        jwk,
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["verify"],
      );
      keys.set(jwk.kid, cryptoKey);
    } catch {
      // Skip unimportable keys
    }
  }
  return keys;
}

async function getKey(issuer: string, kid: string): Promise<CryptoKey | null> {
  const now = Date.now();
  let entry = jwksCache.get(issuer);
  if (!entry || now - entry.fetchedAt > JWKS_TTL_MS) {
    entry = { keys: await fetchJwks(issuer), fetchedAt: now };
    jwksCache.set(issuer, entry);
  }
  let key = entry.keys.get(kid);
  if (!key && now - entry.fetchedAt > JWKS_REFRESH_COOLDOWN_MS) {
    entry = { keys: await fetchJwks(issuer), fetchedAt: now };
    jwksCache.set(issuer, entry);
    key = entry.keys.get(kid);
  }
  return key ?? null;
}

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

// A blank expectedEmail skips the email check, so a valid token is accepted as before.
export async function verifyAccessJwt(
  token: string,
  teamDomain: string,
  aud: string,
  expectedEmail?: string,
): Promise<boolean> {
  try {
    const issuer = accessIssuer(teamDomain);
    const nowMs = Date.now();
    const expected = normalizeEmail(expectedEmail ?? "");
    const cacheKey = `${issuer}\0${aud}\0${expected}\0${token}`;
    const cachedUntil = verifiedTokens.get(cacheKey);
    if (cachedUntil !== undefined) {
      if (nowMs < cachedUntil) return true;
      verifiedTokens.delete(cacheKey);
    }

    const parts = token.split(".");
    if (parts.length !== 3) return false;
    const [headB64, bodyB64, sigB64] = parts as [string, string, string];

    const headBytes = base64UrlToBytes(headB64);
    const bodyBytes = base64UrlToBytes(bodyB64);
    const sigBytes = base64UrlToBytes(sigB64);
    if (!headBytes || !bodyBytes || !sigBytes) return false;

    const header = JSON.parse(DECODER.decode(headBytes)) as { alg?: string; kid?: string };
    if (header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid) {
      return false;
    }

    const payload = JSON.parse(DECODER.decode(bodyBytes)) as {
      iss?: string;
      aud?: string | string[];
      exp?: number;
      nbf?: number;
      email?: unknown;
    };

    if (payload.iss !== issuer) return false;
    const audOk = Array.isArray(payload.aud)
      ? payload.aud.includes(aud)
      : payload.aud === aud;
    if (!audOk) return false;
    if (expected) {
      const email = typeof payload.email === "string" ? normalizeEmail(payload.email) : null;
      if (email !== expected) return false;
    }

    const nowSec = nowMs / 1000;
    if (typeof payload.exp !== "number" || nowSec > payload.exp + CLOCK_TOLERANCE_SEC) {
      return false;
    }
    if (typeof payload.nbf === "number" && nowSec + CLOCK_TOLERANCE_SEC < payload.nbf) {
      return false;
    }

    const key = await getKey(issuer, header.kid);
    if (!key) return false;

    const signingInput = ENCODER.encode(`${headB64}.${bodyB64}`);
    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      sigBytes as BufferSource,
      signingInput,
    );
    if (!valid) return false;

    if (verifiedTokens.size >= 64) verifiedTokens.clear();
    const expMs = Math.min(payload.exp * 1000, nowMs + VERIFIED_TOKEN_TTL_MS);
    if (expMs > nowMs) verifiedTokens.set(cacheKey, expMs);
    return true;
  } catch {
    return false;
  }
}

async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  const [left, right] = await Promise.all([
    crypto.subtle.digest("SHA-256", ENCODER.encode(a)),
    crypto.subtle.digest("SHA-256", ENCODER.encode(b)),
  ]);
  const leftBytes = new Uint8Array(left);
  const rightBytes = new Uint8Array(right);
  let diff = 0;
  for (let i = 0; i < leftBytes.length; i++) {
    diff |= leftBytes[i]! ^ rightBytes[i]!;
  }
  return diff === 0;
}

export async function ingestAuthorized(
  authorization: string | null | undefined,
  secret: string | undefined,
): Promise<boolean> {
  if (!secret) return false;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(authorization ?? "");
  const presented = match?.[1] ?? "";
  return timingSafeEqual(presented, secret);
}

const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

// The sign-in bypass applies only when the app is reached on this machine.
export function isLocalDev(request: Request, env: Env): boolean {
  return env.DEV_BYPASS_AUTH === "1" && LOCAL_HOSTNAMES.has(new URL(request.url).hostname);
}

export async function requireUiAccess(request: Request, env: Env): Promise<Response | null> {
  if (isLocalDev(request, env)) return null;
  const team = env.ACCESS_TEAM_DOMAIN?.trim() ?? "";
  const aud = env.ACCESS_AUD?.trim() ?? "";
  const email = env.ACCESS_EMAIL?.trim() ?? "";
  if (!team || !aud || !email) return new Response("Forbidden", { status: 403 });
  const jwt = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!jwt || !(await verifyAccessJwt(jwt, team, aud, email))) {
    return new Response("Forbidden", { status: 403 });
  }
  return null;
}
