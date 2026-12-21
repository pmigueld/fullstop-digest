import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import exampleJson from "../examples/digest.example.json";
import app from "../src/index";
import type { Env } from "../src/env";

const TOKEN = "test-ingest-token";
const example = exampleJson;

function bindings(overrides: Partial<Env> = {}): Env {
  return {
    DB: env.DB,
    ACCESS_EMAIL: "reader@example.org",
    INGEST_TOKEN: TOKEN,
    DEV_BYPASS_AUTH: "1",
    ACCESS_TEAM_DOMAIN: "example.cloudflareaccess.com",
    ACCESS_AUD: "test-audience",
    ...overrides,
  };
}

function postDigest(body: unknown, token: string | null, bound = bindings()) {
  const headers = new Headers({ "content-type": "application/json" });
  if (token !== null) headers.set("authorization", `Bearer ${token}`);
  return app.request(
    "http://localhost/api/digests",
    { method: "POST", headers, body: JSON.stringify(body) },
    bound,
  );
}

function get(path: string, bound = bindings()) {
  return app.request(`http://localhost${path}`, { method: "GET" }, bound);
}

function postForm(path: string, fields: Record<string, string>, bound = bindings()) {
  return app.request(
    `http://localhost${path}`,
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields),
    },
    bound,
  );
}

function article(html: string, url: string): string {
  const start = html.indexOf(`data-url="${url}"`);
  expect(start).toBeGreaterThan(-1);
  const end = html.indexOf("</article>", start);
  return html.slice(start, end);
}

describe("morning reader", () => {
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM items"),
      env.DB.prepare("DELETE FROM digests"),
      env.DB.prepare("DELETE FROM post_state"),
    ]);
  });

  it("uses X bylines for status links and reserves today's ending for today's home page", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const item = {...example.items[0], url:"https://x.com/alice/status/123", author:"alice"};
    expect((await postDigest({date:yesterday, items:[item]}, TOKEN)).status).toBe(201);
    const fallback = await (await get("/")).text();
    expect(fallback).toContain("That's everything for this day.");
    expect(fallback).toContain("Open on x.com");
    expect(fallback).toContain("@alice");
    expect((await postDigest({date:today, items:[item]}, TOKEN)).status).toBe(201);
    expect(await (await get("/")).text()).toContain("That's everything for today.");
    expect(await (await get("/d/" + today)).text()).toContain("That's everything for this day.");
  });

  it("accepts a valid digest with 201", async () => {
    const response = await postDigest(example, TOKEN);
    expect(response.status).toBe(201);
    const body = await response.json<{ id: number; item_count: number }>();
    expect(body.item_count).toBe(3);
    expect(body.id).toBeGreaterThan(0);
  });

  it("replaces the same date with 200 and keeps read state", async () => {
    const created = await postDigest(example, TOKEN);
    expect(created.status).toBe(201);
    const first = await created.json<{ id: number }>();
    const marked = await postForm("/items/read", { url: example.items[0]!.url, next: "/" });
    expect(marked.status).toBe(303);

    const updated = {
      ...example,
      items: example.items.map((item, index) =>
        index === 0 ? { ...item, title: "Survey, updated" } : item,
      ),
    };
    const replaced = await postDigest(updated, TOKEN);
    expect(replaced.status).toBe(200);
    const second = await replaced.json<{ id: number; item_count: number }>();
    expect(second.id).toBe(first.id);
    expect(second.item_count).toBe(3);

    const html = await (await get("/")).text();
    expect(html).toContain("Survey, updated");
    expect(html).not.toContain("A tide-pool survey finds more species than expected");
    expect(article(html, example.items[0]!.url)).toContain('<span class="read-state">Read</span>');
  });

  it("returns 401 for a bad token", async () => {
    const response = await postDigest(example, "not-the-token");
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
  });

  it("returns 401 when the token is missing", async () => {
    const response = await postDigest(example, null);
    expect(response.status).toBe(401);
  });

  it("returns 401 when INGEST_TOKEN is unset", async () => {
    const response = await postDigest(example, TOKEN, bindings({ INGEST_TOKEN: undefined }));
    expect(response.status).toBe(401);
  });

  it("returns 400 with zod issues for a bad payload", async () => {
    const response = await postDigest(
      {
        date: "2026-12-14",
        items: [
          {
            title: "Nope",
            url: "http://x.com/demo/status/1",
            author: "@demo",
            summary: "Too short",
            why_it_matters: "Because.",
            topic: "nope",
          },
        ],
      },
      TOKEN,
    );
    expect(response.status).toBe(400);
    const body = await response.json<{ error: string; issues: unknown[] }>();
    expect(body.error).toBe("invalid_digest");
    expect(body.issues.length).toBeGreaterThan(0);
  });

  it("serves health without an Access JWT", async () => {
    const response = await get(
      "/api/health",
      bindings({
        DEV_BYPASS_AUTH: undefined,
        ACCESS_TEAM_DOMAIN: undefined,
        ACCESS_AUD: undefined,
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      version: "0.1.0",
      sha: "dev",
      deployed_at: "",
    });
  });

  it("shows the build footer and health version fields", async () => {
    const bound = bindings({
      BUILD_SHA: "abc1234deadbeef",
      BUILD_TIME: "2026-12-21T01:30:00Z",
    });
    const health = await get("/api/health", bound);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({
      ok: true,
      version: "0.1.0",
      sha: "abc1234",
      deployed_at: "2026-12-21T01:30:00Z",
    });

    expect((await postDigest(example, TOKEN)).status).toBe(201);
    const label = "v0.1.0 · abc1234 · Dec 21, 01:30 UTC";
    for (const path of ["/", "/archive", "/saved", "/d/2026-12-14"]) {
      const html = await (await get(path, bound)).text();
      expect(html).toContain(`<p class="build">${label}</p>`);
    }
  });


  it("returns 403 for UI routes without an Access JWT when auth is not bypassed", async () => {
    const response = await get(
      "/",
      bindings({
        DEV_BYPASS_AUTH: undefined,
        ACCESS_TEAM_DOMAIN: "example.cloudflareaccess.com",
        ACCESS_AUD: "test-audience",
      }),
    );
    expect(response.status).toBe(403);
  });

  it("returns 403 for UI routes when Access vars are unset", async () => {
    const response = await get(
      "/archive",
      bindings({
        DEV_BYPASS_AUTH: undefined,
        ACCESS_TEAM_DOMAIN: "",
        ACCESS_AUD: "",
      }),
    );
    expect(response.status).toBe(403);
  });

  it("renders why it matters before the title and summary", async () => {
    expect((await postDigest(example, TOKEN)).status).toBe(201);
    const html = await (await get("/")).text();
    const item = example.items[0]!;
    const why = html.indexOf(item.why_it_matters);
    const title = html.indexOf(item.title);
    const summary = html.indexOf(item.summary);
    expect(why).toBeGreaterThan(-1);
    expect(title).toBeGreaterThan(why);
    expect(summary).toBeGreaterThan(title);
    expect(html).toContain("Unconfirmed");
    expect(html).toContain("Submissions are still opening in small batches.");
  });

  it("filters Today by topic", async () => {
    expect((await postDigest(example, TOKEN)).status).toBe(201);
    const html = await (await get("/?topic=science")).text();
    for (const item of example.items) {
      if (item.topic === "science") expect(html).toContain(item.title);
      else expect(html).not.toContain(item.title);
    }
    expect(html).toContain("selected");
  });

  it("marks an item read", async () => {
    expect((await postDigest(example, TOKEN)).status).toBe(201);
    const response = await postForm("/items/read", { url: example.items[2]!.url, next: "/" });
    expect(response.status).toBe(303);
    const html = await (await get("/")).text();
    expect(article(html, example.items[2]!.url)).toContain('<span class="read-state">Read</span>');
    expect(article(html, example.items[0]!.url)).toContain('<span class="read-state">Unread</span>');
  });

  it("saves an item onto the Saved list", async () => {
    expect((await postDigest(example, TOKEN)).status).toBe(201);
    const response = await postForm("/items/save", {
      url: example.items[1]!.url,
      next: "/saved",
    });
    expect(response.status).toBe(303);
    const html = await (await get("/saved")).text();
    expect(html).toContain(example.items[1]!.title);
    const summary = example.items[1]!.summary;
    expect(html.indexOf(example.items[1]!.why_it_matters)).toBeLessThan(html.indexOf(summary));
    expect(article(html, example.items[1]!.url)).toContain('<span class="save-state">Saved</span>');
    expect(html).not.toContain(example.items[0]!.title);
  });

  it("lists the archive newest first", async () => {
    expect((await postDigest(example, TOKEN)).status).toBe(201);
    expect((await postDigest({ ...example, date: "2026-12-13" }, TOKEN)).status).toBe(201);
    const html = await (await get("/archive")).text();
    const newer = html.indexOf('href="/d/2026-12-14"');
    const older = html.indexOf('href="/d/2026-12-13"');
    expect(newer).toBeGreaterThan(-1);
    expect(older).toBeGreaterThan(newer);
  });

  it("shows a short day and also notable", async () => {
    const response = await postDigest(
      { ...example, short_day: true, also_notable: "A quiet mention beside the main posts." },
      TOKEN,
    );
    expect(response.status).toBe(201);
    const html = await (await get("/")).text();
    expect(html).toContain("Short day");
    expect(html).toContain("A quiet mention beside the main posts.");
    expect(html).toContain(example.note);
  });
});
