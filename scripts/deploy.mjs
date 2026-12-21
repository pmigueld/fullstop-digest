import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, rmSync } from "node:fs";
import { configFromEnv } from "../src/config.ts";

const env = process.env;
const config = "wrangler.deploy.toml";
const headerFile = ".deploy/auth-headers";
const ci = env.GITHUB_ACTIONS === "true";

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function value(key, pattern, fallback = "") {
  const v = env[key] || fallback;
  check(v && pattern.test(v), "Missing or invalid " + key);
  return v;
}

const token = value("CLOUDFLARE_API_TOKEN", /^\S+$/);
const account = value("CLOUDFLARE_ACCOUNT_ID", /^[a-zA-Z0-9_-]+$/);
const email = value("ACCESS_EMAIL", /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[a-zA-Z]{2,}$/);
const worker = value("WORKER_NAME", /^[a-z0-9][a-z0-9-]{0,62}$/, "fullstop-digest");
const database = value("D1_NAME", /^[a-zA-Z0-9_][a-zA-Z0-9_-]*$/, "fullstop-digest");
const appName = /^[a-zA-Z0-9][a-zA-Z0-9_. -]*$/;
const reader = value("ACCESS_APP_NAME", appName, worker);
const ingest = value("ACCESS_API_APP_NAME", appName, worker + "-api");
const health = worker + "-health";
check(new Set([reader, ingest, health]).size === 3, "Access app names must be distinct.");
const settings = configFromEnv({
  TIME_ZONE: env.TIME_ZONE || "UTC", IMAGE_HOSTS: env.IMAGE_HOSTS || "",
  INGEST_ACCESS: env.INGEST_ACCESS || "service-token",
});
const bypass = settings.ingestAccess === "bypass";
let client = env.CF_ACCESS_CLIENT_ID;
let secret = env.CF_ACCESS_CLIENT_SECRET;
check(!!client === !!secret, "Provide both service token headers or neither.");
let team = env.ACCESS_TEAM_DOMAIN;
let aud = env.ACCESS_AUD;
check(!!team === !!aud, "Set ACCESS_TEAM_DOMAIN and ACCESS_AUD together.");
const configured = !!team;
const domainPattern = /^[a-z0-9][a-z0-9.-]*\.cloudflareaccess\.com$/;
if (configured) {
  check(domainPattern.test(team) && /^[a-zA-Z0-9_-]+$/.test(aud), "Invalid Access team or audience.");
}
check(!ci || configured, "Configure Access locally first. CI requires ACCESS_TEAM_DOMAIN and ACCESS_AUD.");

function api(path, payload, method = "POST") {
  const args = ["-q", "-fsS", "-H", "@-", "-H", "Content-Type: application/json"];
  if (payload) args.push("-X", method, "--data", JSON.stringify(payload));
  args.push("https://api.cloudflare.com/client/v4/accounts/" + account + path);
  // Never print raw responses, which can include a one-time service credential.
  let body;
  try {
    body = JSON.parse(execFileSync("curl", args, {
      input: "Authorization: Bearer " + token + "\n", encoding: "utf8", maxBuffer: 8 * 1024 * 1024,
    }));
  } catch {
    throw new Error("Cloudflare request failed for " + path + ". Check account and API permissions.");
  }
  check(body.success && body.result, "Cloudflare refused " + path);
  return body;
}

function list(path) {
  const rows = [];
  for (let page = 1; ; page++) {
    const {result, result_info} = api(path + "?page=" + page + "&per_page=100");
    check(Array.isArray(result), "Unexpected list response for " + path);
    rows.push(...result);
    if (!result.length || (result_info?.total_pages != null ? page >= result_info.total_pages : result.length < 100)) return rows;
  }
}

function wrangler(...args) {
  execFileSync("npx", ["--no-install", "wrangler", ...args, "--config", config], {stdio: "inherit"});
}

function savePrivate(path, contents) {
  const tmp = path + ".bak";
  rmSync(tmp, {force: true});
  writeFileSync(tmp, contents, {mode: 0o600, flag: "wx"});
  renameSync(tmp, path);
}

function serviceToken(requiredId) {
  mkdirSync(".deploy", {recursive: true, mode: 0o700});
  const lines = existsSync(headerFile) ? readFileSync(headerFile, "utf8").split(/\r?\n/) : [];
  if (!client) {
    client = lines.find(s => /^CF-Access-Client-Id: /i.test(s))?.split(": ")[1];
    secret = lines.find(s => /^CF-Access-Client-Secret: /i.test(s))?.split(": ")[1];
  }
  check(!!client === !!secret, "Incomplete service token headers.");
  let item;
  if (client) {
    item = list("/access/service_tokens").find(t => t.client_id === client);
    check(item && !item.disabled, "Unknown or disabled service token. Check your header file.");
  } else {
    check(!requiredId, "Existing Access app requires its original service token headers. Restore the header file or provide both CF_ACCESS_CLIENT values.");
    item = api("/access/service_tokens", {name: ingest, duration: "8760h"}).result;
    client = item.client_id;
    secret = item.client_secret;
  }
  check(!requiredId || item.id === requiredId, "Service token does not match the existing Access rule.");
  check(item.id && client && secret && !/[\r\n]/.test(client + secret), "Invalid service token response.");
  check(!item.expires_at || Date.parse(item.expires_at) > Date.now(), "Service token expired. Rotate before deploying.");
  savePrivate(headerFile, [
    "CF-Access-Client-Id: " + client, "CF-Access-Client-Secret: " + secret,
    ...lines.filter(line => /^Authorization: Bearer \S+$/i.test(line)), "",
  ].join("\n"));
  const expiry = item.expires_at ? "Expires " + item.expires_at : "Service token never expires.";
  console.log("Service token headers saved to " + headerFile + ". " + expiry);
  return item.id;
}

function setupValue(path, key, pattern, hint) {
  try {
    const result = api(path).result[key];
    if (result && pattern.test(result)) return result;
  } catch {
    // A missing account feature and insufficient permissions can both produce an API error.
  }
  throw new Error(hint + " Or check the Cloudflare API token permissions.");
}

if (!configured) {
  team = setupValue("/access/organizations", "auth_domain", domainPattern, "Enable Zero Trust and create a team.");
}
const subdomain = setupValue("/workers/subdomain", "subdomain", /^[a-z0-9-]+$/, "Enable a workers.dev subdomain.");
const host = worker + "." + subdomain + ".workers.dev";
const url = "https://" + host;
if (ci) {
  for (const sensitive of [url, host]) console.log("::add-mask::" + sensitive);
}

// Refuse ambiguous applications before changing anything. Never turn an existing
// protected endpoint into a bypass, even if its policies cannot be resolved.
if (!configured) {
  const apps = list("/access/apps");
  let requiredTokenId;
  const destinations = app => app.destinations?.length ? app.destinations.map(d => d.uri) : [app.domain];
  function plan(name, uri, decision) {
    const matches = apps.filter(a => a.name === name || destinations(a).includes(uri));
    const existing = matches[0];
    if (existing) {
      check(matches.length === 1 && existing.type === "self_hosted" && existing.name === name &&
        destinations(existing).length === 1 && destinations(existing)[0] === uri &&
        /^[a-zA-Z0-9_-]+$/.test(existing.id), "Conflicting Access name or destination for " + name);
      const policies = existing.policies?.length && existing.policies.every(p => p.decision && p.include)
        ? existing.policies : list("/access/apps/" + existing.id + "/policies");
      if (decision === "bypass") {
        check(policies.length && policies.every(p => p.decision === "bypass"),
          "Refusing to downgrade an existing Access policy to bypass.");
      }
      // Avoid replacing custom require/exclude rules or multiple policies with a simpler one.
      const current = policies[0];
      check(policies.length === 1 && current.include?.length === 1 &&
        !current.require?.length && !current.exclude?.length &&
        (current.decision === decision || (decision === "non_identity" && current.decision === "bypass")),
        "Existing Access app has custom policies. Supply ACCESS_TEAM_DOMAIN and ACCESS_AUD to preserve them.");
      if (current.decision === decision) {
        if (decision === "non_identity") {
          requiredTokenId = current.include[0].service_token?.token_id;
          check(requiredTokenId, "Existing API app has a custom service policy.");
        }
        return include => {
          const rule = current.include[0];
          check((include.email && rule.email?.email === email) ||
            (include.everyone && rule.everyone) ||
            (include.service_token && rule.service_token?.token_id === include.service_token.token_id),
            "Existing Access rule differs. Update it in Zero Trust before deploying.");
          return existing;
        };
      }
    }
    return (include, extra = {}) => {
      const payload = {
        name, type: "self_hosted", domain: uri, destinations: [{type: "public", uri}],
        app_launcher_visible: false, ...extra,
        policies: [{name, decision, precedence: 1, include: [include]}],
      };
      const result = existing ? api("/access/apps/" + existing.id, payload, "PUT").result
        : api("/access/apps", payload).result;
      check(destinations(result).includes(uri), "Unexpected Access app destination.");
      return result;
    };
  }
  const saveReader = plan(reader, host, "allow");
  const saveApi = plan(ingest, host + "/api/digests", bypass ? "bypass" : "non_identity");
  const saveHealth = plan(health, host + "/api/health", "bypass");
  const policy = bypass ? {everyone: {}} : {service_token: {token_id: serviceToken(requiredTokenId)}};
  aud = saveReader({email: {email}}, {
    session_duration: "168h", http_only_cookie_attribute: true, same_site_cookie_attribute: "lax",
  }).aud;
  check(aud && /^[a-zA-Z0-9_-]+$/.test(aud), "Missing Access audience.");
  saveApi(policy);
  saveHealth({everyone: {}});
}

const existingDb = list("/d1/database").find(d => d.name === database);
const db = existingDb ?? api("/d1/database", {name: database}).result;
console.log((existingDb ? "Using existing" : "Created") + " D1 database " + database + ".");
const id = db.uuid ?? db.database_id;
check(id && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id), "Invalid D1 identifier.");
let sha = env.GITHUB_SHA;
if (!sha) {
  try { sha = execFileSync("git", ["rev-parse", "HEAD"], {encoding: "utf8", stdio: ["ignore","pipe","ignore"]}); }
  catch { sha = "dev"; }
}
sha = sha.slice(0, 7);
check(/^(?:dev|[0-9a-f]{7})$/.test(sha), "Invalid build SHA.");
const vars = {
  name: worker, database_name: database, database_id: id, ACCESS_TEAM_DOMAIN: team, ACCESS_AUD: aud,
  ACCESS_EMAIL: email, BUILD_SHA: sha, BUILD_TIME: new Date().toISOString(), TIME_ZONE: settings.timeZone,
  IMAGE_HOSTS: [...settings.imageHosts].join(","), INGEST_ACCESS: settings.ingestAccess,
};
let toml = readFileSync("wrangler.toml", "utf8");
for (const [key, val] of Object.entries(vars)) {
  const pattern = new RegExp("^" + key + " = .*", "m");
  check(pattern.test(toml), "Missing wrangler.toml key " + key);
  toml = toml.replace(pattern, () => key + " = " + JSON.stringify(val));
}
savePrivate(config, toml);
wrangler("d1", "migrations", "apply", database, "--remote", "--force");
wrangler("deploy");
console.log("Worker URL: " + url);
console.log("Set your posting token once with npx wrangler secret put INGEST_TOKEN --config wrangler.deploy.toml");
