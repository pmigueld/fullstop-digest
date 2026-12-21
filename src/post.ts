import { HTTPS_RE, LIMITS } from "./contract.ts";

export function isPublicHost(host: string): boolean {
  return host.length <= 253 && host.includes(".") &&
    !/(?:^|\.)(?:localhost|local|internal|[0-9]+)$/i.test(host) &&
    host.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

export function publicUrl(value: string): URL | null {
  if (value.length > LIMITS.url * 2 || [...value].length > LIMITS.url ||
      !HTTPS_RE.test(value) || /^[a-z]+:\/\/[/?#]/i.test(value) || /[\x00-\x1f\x7f]/.test(value) ||
      /^https:\/\/[^/?#]*@/i.test(value)) return null;
  try {
    const url = new URL(value);
    return isPublicHost(url.hostname) && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

function status(url: URL | null) {
  if (!url || !/^(www\.)?(x|twitter)\.com$/.test(url.host)) return null;
  return /^\/([A-Za-z0-9_]{1,15})\/status\/(\d{1,25})(?:\/(?:photo|video)\/\d+)?\/?$/.exec(url.pathname);
}

export function postIdOf(url: string): string | null {
  return status(publicUrl(url))?.[2] ?? null;
}

export function isXPostUrl(url: string): boolean {
  return postIdOf(url) !== null;
}

export function linkHandleOf(url: string): string | null {
  const handle = status(publicUrl(url))?.[1];
  return !handle || handle === "i" ? null : handle;
}

export function displayHostOf(url: string): string {
  return new URL(url).hostname;
}

export function allowedImage(value: string | null, hosts: ReadonlySet<string>): boolean {
  if (!value) return false;
  const url = publicUrl(value);
  return !!url && hosts.has(url.host);
}

const TRACKING = /^(?:utm_.*|fbclid|gclid|mc_cid|mc_eid|igshid)$/i;

export function canonicalKey(value: string): string | null {
  // Already-normalized internal keys are stable. Ingest validates publicUrl separately.
  if (/^\d{1,25}$/.test(value)) return value;
  const url = publicUrl(value.startsWith("url:") ? value.slice(4) : value);
  if (!url) return null;
  const id = status(url)?.[2];
  if (id) return id;
  // Preserve the spelling, order and duplicates of non-tracking parameters.
  const query = url.search.slice(1).split("&").filter(part => {
    const key = part.split("=", 1)[0]!;
    try { return !TRACKING.test(decodeURIComponent(key)); } catch { return true; }
  }).join("&");
  return "url:" + url.origin + url.pathname + (query ? "?" + query : "");
}
