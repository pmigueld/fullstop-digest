import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import exampleJson from "../examples/digest.example.json";
import {
  getDigestByDate,
  getTodayOrLatestDigest,
  listArchive,
  listSaved,
  setRead,
  setSaved,
  upsertDigest,
} from "../src/db";
import type { DigestInput, ItemInput } from "../src/constants";
import type { Env } from "../src/env";
import app from "../src/index";
import { postIdOf } from "../src/post";
import m0001 from "../migrations/0001_init.sql";
import m0002 from "../migrations/0002_perf_indexes.sql";
import m0003 from "../migrations/0003_post_state.sql";
import m0004 from "../migrations/0004_prompt.sql";
import m0005 from "../migrations/0005_canonical_id.sql";
import { runSql } from "./sql";

const TOKEN = "test-ingest-token";

function bindings(): Env {
  return {
    DB: env.DB,
    INGEST_TOKEN: TOKEN,
    DEV_BYPASS_AUTH: "1",
    ACCESS_TEAM_DOMAIN: "",
    ACCESS_AUD: "",
  };
}

// Test digests follow the ingest rules: the author is the account in the link, each status ID appears once
// per digest, and thumbnails are on pbs.twimg.com.
function post(handle: string, id: string, title: string, url = `https://x.com/${handle}/status/${id}`): ItemInput {
  return {
    title,
    url,
    author: handle,
    summary: `${title}: a summary long enough to read as a real post summary.`,
    why_it_matters: `${title} matters for the storage tests.`,
    topic: "other",
    media_thumbnail_url: `https://pbs.twimg.com/media/${id}.jpg`,
  };
}

function digest(date: string, items: ItemInput[], extra: Partial<DigestInput> = {}): DigestInput {
  return { date, generated_at: `${date}T08:00:00-05:00`, items, ...extra };
}

const ALPHA = post("alice", "1001", "Alpha post");
const BETA = post("bob", "1002", "Beta post");
const GAMMA = post("carol", "1003", "Gamma post");

function postDigest(body: unknown) {
  return app.request(
    "http://localhost/api/digests",
    {
      method: "POST",
      headers: new Headers({ "content-type": "application/json", authorization: `Bearer ${TOKEN}` }),
      body: JSON.stringify(body),
    },
    bindings(),
  );
}

async function scalar(sql: string, ...params: unknown[]): Promise<unknown> {
  const row = await env.DB.prepare(sql)
    .bind(...params)
    .first<Record<string, unknown>>();
  return row ? Object.values(row)[0] : null;
}

describe("post state", () => {
  beforeEach(async () => {
    await env.DB.batch(
      ["items", "digests", "post_state", "digest_revisions"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
    );
  });

  it("keeps a saved post through a repost that drops it, then unsaves it", async () => {
    await upsertDigest(env.DB, digest("2026-12-14", [ALPHA, BETA, GAMMA]));
    expect(await setSaved(env.DB, BETA.url, true)).toEqual({ ok: true, read: false, saved: true });

    await upsertDigest(env.DB, digest("2026-12-14", [ALPHA, GAMMA]));
    const today = await getDigestByDate(env.DB, "2026-12-14");
    expect(today!.items.map((item) => item.title)).toEqual([ALPHA.title, GAMMA.title]);

    const saved = await listSaved(env.DB);
    expect(saved.map((item) => item.title)).toEqual([BETA.title]);
    expect(saved[0]!.date).toBe("2026-12-14");

    // The dropped post has no item row, but it can still be marked read and unread.
    expect(await setRead(env.DB, BETA.url, true)).toEqual({ ok: true, read: true, saved: true });
    expect(await setRead(env.DB, BETA.url, false)).toEqual({ ok: true, read: false, saved: true });

    expect(await setSaved(env.DB, BETA.url, false)).toEqual({ ok: true, read: false, saved: false });
    expect(await listSaved(env.DB)).toEqual([]);
    expect(await scalar("SELECT COUNT(*) FROM post_state")).toBe(0);
  });

  it("keeps read and saved state when the link is spelled another way", async () => {
    await upsertDigest(env.DB, digest("2026-12-14", [ALPHA]));
    expect(await setRead(env.DB, ALPHA.url, true)).toEqual({ ok: true, read: true, saved: false });

    // The same post, reposted with a different spelling of its link.
    const respelled = post("alice", "1001", ALPHA.title, "https://twitter.com/alice/status/1001?s=20");
    await upsertDigest(env.DB, digest("2026-12-14", [respelled]));
    const today = await getTodayOrLatestDigest(env.DB, "2026-12-14");
    expect(today!.items[0]!.url).toBe(respelled.url);
    expect(today!.items[0]!.read).toBe(true);

    // Marking the post through the first spelling still reaches the same state.
    expect(await setSaved(env.DB, "https://www.x.com/alice/status/1001/", true)).toEqual({
      ok: true,
      read: true,
      saved: true,
    });
    const after = await getTodayOrLatestDigest(env.DB, "2026-12-14");
    expect(after!.items[0]!.saved).toBe(true);
    expect(await setRead(env.DB, "https://twitter.com/alice/status/1001", false)).toEqual({
      ok: true,
      read: false,
      saved: true,
    });
    expect(await scalar("SELECT COUNT(*) FROM post_state")).toBe(1);
  });

  it("shows one Saved card for a post that ran on two days, copied from the newest day", async () => {
    const firstRun = post("alice", "1001", "Alpha, first run");
    await upsertDigest(env.DB, digest("2026-12-13", [firstRun, BETA]));
    const secondRun = post("alice", "1001", "Alpha, second run", "https://twitter.com/alice/status/1001?s=20");
    await upsertDigest(env.DB, digest("2026-12-14", [secondRun]));

    expect(await setSaved(env.DB, firstRun.url, true)).toEqual({ ok: true, read: false, saved: true });
    expect(await setSaved(env.DB, secondRun.url, true)).toEqual({ ok: true, read: false, saved: true });

    const saved = await listSaved(env.DB);
    expect(saved).toHaveLength(1);
    expect(saved[0]!.title).toBe("Alpha, second run");
    expect(saved[0]!.url).toBe(secondRun.url);
    expect(saved[0]!.date).toBe("2026-12-14");
    expect(await scalar("SELECT saved_date FROM post_state WHERE post_id = '1001'")).toBe("2026-12-14");
  });

  it("gives exactly one 201 when six first posts of a day arrive at once", async () => {
    const body = { ...exampleJson, date: "2026-12-15" };
    const responses = await Promise.all(Array.from({ length: 6 }, () => postDigest(body)));
    const statuses = responses.map((response) => response.status).sort();
    expect(statuses).toEqual([200, 200, 200, 200, 200, 201]);
    expect(await listArchive(env.DB)).toHaveLength(1);
    expect(await scalar("SELECT COUNT(*) FROM items")).toBe(exampleJson.items.length);
  });

  it("leaves no day behind when an item insert fails", async () => {
    const duplicate = digest("2026-12-16", [ALPHA, { ...BETA, url: ALPHA.url }]);
    await expect(upsertDigest(env.DB, duplicate)).rejects.toThrow();
    expect(await listArchive(env.DB)).toEqual([]);
    expect(await scalar("SELECT COUNT(*) FROM items")).toBe(0);
  });

  it("keeps the old version when a replacement fails", async () => {
    await upsertDigest(env.DB, digest("2026-12-14", [ALPHA, BETA]));
    const duplicate = digest("2026-12-14", [{ ...ALPHA, title: "Changed" }, { ...BETA, url: ALPHA.url }]);
    await expect(upsertDigest(env.DB, duplicate)).rejects.toThrow();
    const kept = await getDigestByDate(env.DB, "2026-12-14");
    expect(kept!.items.map((item) => item.title)).toEqual([ALPHA.title, BETA.title]);
    expect(await scalar("SELECT COUNT(*) FROM digest_revisions")).toBe(0);
  });

  it("keeps the old version of a replaced day in digest_revisions", async () => {
    const first = await upsertDigest(env.DB, digest("2026-12-14", [ALPHA, BETA]));
    const createdAt = await scalar("SELECT created_at FROM digests WHERE date = '2026-12-14'");
    expect(first.created).toBe(true);

    const second = await upsertDigest(
      env.DB,
      digest("2026-12-14", [{ ...ALPHA, title: "Alpha, edited" }, GAMMA], { note: "Edited." }),
    );
    expect(second).toEqual({ id: first.id, itemCount: 2, created: false });
    expect(await scalar("SELECT created_at FROM digests WHERE date = '2026-12-14'")).toBe(createdAt);

    const revisions = await env.DB.prepare("SELECT date, body FROM digest_revisions").all<{
      date: string;
      body: string;
    }>();
    expect(revisions.results).toHaveLength(1);
    const body = JSON.parse(revisions.results[0]!.body) as {
      date: string;
      note: string | null;
      items: Array<{ position: number; title: string; url: string }>;
    };
    expect(revisions.results[0]!.date).toBe("2026-12-14");
    expect(body.date).toBe("2026-12-14");
    expect(body.note).toBeNull();
    expect(body.items.map((item) => item.position)).toEqual([0, 1]);
    expect(body.items.map((item) => item.title)).toEqual([ALPHA.title, BETA.title]);
    expect(body.items[0]!.url).toBe(ALPHA.url);

    const current = await getDigestByDate(env.DB, "2026-12-14");
    expect(current!.items.map((item) => item.title)).toEqual(["Alpha, edited", GAMMA.title]);
  });

  it("falls back to the newest past day and ignores a future one", async () => {
    await upsertDigest(env.DB, digest("2026-12-14", [ALPHA]));
    await upsertDigest(env.DB, digest("9999-12-31", [BETA]));

    const fallback = await getTodayOrLatestDigest(env.DB, "2026-12-20");
    expect(fallback!.date).toBe("2026-12-14");
    expect(fallback!.items.map((item) => item.title)).toEqual([ALPHA.title]);

    expect(await getTodayOrLatestDigest(env.DB, "2026-12-13")).toBeNull();

    await upsertDigest(env.DB, digest("2026-12-20", [GAMMA]));
    const exact = await getTodayOrLatestDigest(env.DB, "2026-12-20");
    expect(exact!.date).toBe("2026-12-20");
  });

  it("gives ok false for a post that exists nowhere and writes no state", async () => {
    await upsertDigest(env.DB, digest("2026-12-14", [ALPHA]));
    const nowhere = "https://x.com/nobody/status/5";
    expect(await setRead(env.DB, nowhere, true)).toEqual({ ok: false, read: false, saved: false });
    expect(await setSaved(env.DB, nowhere, true)).toEqual({ ok: false, read: false, saved: false });
    expect(await setRead(env.DB, "https://example.com/status/1", true)).toEqual({
      ok: false,
      read: false,
      saved: false,
    });
    expect(await scalar("SELECT COUNT(*) FROM post_state")).toBe(0);
  });

  it("derives the same post ID in SQL and in postIdOf for many spellings", async () => {
    const hosts = ["https://x.com", "https://twitter.com", "https://www.x.com", "https://www.twitter.com"];
    const handles = ["alice", "Alice_1", "status", "i", "abcdefghijklmno", "X"];
    const suffixes = ["", "/", "?s=20", "/?s=20", "?", "?s=20&t=abc_DEF-1.2~3%4"];
    const items: ItemInput[] = [];
    const expected = new Map<string, string>();
    let k = 0;
    for (const host of hosts) {
      for (const handle of handles) {
        for (const suffix of suffixes) {
          k++;
          const ids = [String(k), "9".repeat(25 - String(k).length) + String(k), "2".repeat(13) + String(k)];
          for (const id of ids) {
            const url = `${host}/${handle}/status/${id}${suffix}`;
            const expectedId = postIdOf(url);
            expect(expectedId).toBe(id);
            items.push(post(handle, id, `Spelling ${items.length}`, url));
            expected.set(url, id);
          }
        }
      }
    }
    // Every status ID is distinct, so the items can be split across a few digests of 120.
    for (let start = 0; start < items.length; start += 120) {
      await upsertDigest(env.DB, digest(`2026-12-${String(17 + start / 120).padStart(2, "0")}`, items.slice(start, start + 120)));
    }
    const rows = await env.DB.prepare("SELECT url, post_id FROM items").all<{ url: string; post_id: string }>();
    expect(rows.results).toHaveLength(items.length);
    for (const row of rows.results) {
      expect(row.post_id).toBe(postIdOf(row.url));
      expect(row.post_id).toBe(expected.get(row.url));
    }
  });

  // Runs last: it rebuilds the old schema, applies 0003 and checks the copied state.
  it("upgrades old rows: copies state, leaves old tables alone and keeps Saved working", async () => {
    await runSql(
      env.DB,
      `DROP TABLE IF EXISTS post_state;
       DROP TABLE IF EXISTS digest_revisions;
       DROP TABLE IF EXISTS items;
       DROP TABLE IF EXISTS item_state;
       DROP TABLE IF EXISTS digests`,
    );
    await runSql(env.DB, m0001);
    await runSql(env.DB, m0002);

    const insertDigest = (id: number, date: string, count: number) =>
      env.DB.prepare(
        "INSERT INTO digests (id, date, generated_at, short_day, created_at, updated_at, item_count) VALUES (?, ?, ?, 0, ?, ?, ?)",
      ).bind(id, date, `${date}T08:00:00-05:00`, `${date}T08:00:00Z`, `${date}T08:00:00Z`, count);
    const insertItem = (
      digestId: number,
      position: number,
      title: string,
      url: string,
      author: string,
      extra: { caveats?: string; engagement?: string } = {},
    ) =>
      env.DB.prepare(
        `INSERT INTO items (digest_id, position, title, url, author, summary, why_it_matters, topic,
           caveats, caveat_note, engagement, media_thumbnail_url)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'other', ?, NULL, ?, ?)`,
      ).bind(
        digestId,
        position,
        title,
        url,
        author,
        `${title} summary, long enough to read.`,
        `${title} matters.`,
        extra.caveats ?? null,
        extra.engagement ?? null,
        `https://pbs.twimg.com/media/${position}.jpg`,
      );

    await env.DB.batch([
      insertDigest(1, "2026-12-13", 2),
      insertDigest(2, "2026-12-14", 4),
      insertItem(1, 0, "Alpha, first run", "https://x.com/alice/status/111", "alice"),
      insertItem(1, 1, "Carol, first run", "https://x.com/carol/status/333", "carol"),
      insertItem(2, 0, "Alpha, second run", "https://twitter.com/alice/status/111?s=20", "alice", {
        caveats: '["unconfirmed"]',
        engagement: '{"likes":5}',
      }),
      insertItem(2, 1, "Beta, read only", "https://x.com/bob/status/222/", "bob"),
      insertItem(2, 2, "Carol, second run", "https://x.com/carol/status/333", "carol"),
      insertItem(2, 3, "Status account post", "https://x.com/status/status/555", "status"),
      env.DB.prepare("INSERT INTO item_state (url, read_at, saved_at) VALUES (?, ?, NULL)").bind(
        "https://x.com/alice/status/111",
        "2026-12-14T09:00:00.000Z",
      ),
      env.DB.prepare("INSERT INTO item_state (url, read_at, saved_at) VALUES (?, NULL, ?)").bind(
        "https://twitter.com/alice/status/111?s=20",
        "2026-12-14T10:00:00.000Z",
      ),
      env.DB.prepare("INSERT INTO item_state (url, read_at, saved_at) VALUES (?, ?, NULL)").bind(
        "https://x.com/bob/status/222/",
        "2026-12-14T09:30:00.000Z",
      ),
      env.DB.prepare("INSERT INTO item_state (url, read_at, saved_at) VALUES (?, NULL, ?)").bind(
        "https://x.com/carol/status/333",
        "2026-12-14T11:00:00.000Z",
      ),
      env.DB.prepare("INSERT INTO item_state (url, read_at, saved_at) VALUES (?, NULL, ?)").bind(
        "https://x.com/dave/status/444",
        "2026-12-13T12:00:00.000Z",
      ),
      env.DB.prepare("INSERT INTO item_state (url, read_at, saved_at) VALUES (?, NULL, ?)").bind(
        "https://x.com/status/status/555",
        "2026-12-14T12:00:00.000Z",
      ),
    ]);

    const snapshot = async () => ({
      itemState: (await env.DB.prepare("SELECT url, read_at, saved_at FROM item_state ORDER BY url").all()).results,
      digests: (await env.DB.prepare("SELECT * FROM digests ORDER BY id").all()).results,
      items: (
        await env.DB.prepare(
          `SELECT id, digest_id, position, title, url, author, summary, why_it_matters, topic,
                  caveats, caveat_note, engagement, media_thumbnail_url
           FROM items ORDER BY id`,
        ).all()
      ).results,
      itemStateSql: await scalar("SELECT sql FROM sqlite_master WHERE name = 'item_state'"),
    });
    const before = await snapshot();

    await runSql(env.DB, m0003);
    await runSql(env.DB, m0004);
    await runSql(env.DB, m0005);

    expect(await snapshot()).toEqual(before);

    const rows = (
      await env.DB.prepare(
        "SELECT post_id, read_at, saved_at, saved_date, saved_item FROM post_state ORDER BY post_id",
      ).all<{ post_id: string; read_at: string | null; saved_at: string | null; saved_date: string | null; saved_item: string | null }>()
    ).results;
    expect(rows.map((row) => row.post_id)).toEqual(["111", "222", "333", "555"]);
    const byId = Object.fromEntries(rows.map((row) => [row.post_id, row]));

    // Two spellings of post 111 merge into one row that keeps both flags.
    expect(byId["111"]!.read_at).toBe("2026-12-14T09:00:00.000Z");
    expect(byId["111"]!.saved_at).toBe("2026-12-14T10:00:00.000Z");
    expect(byId["111"]!.saved_date).toBe("2026-12-14");
    expect(JSON.parse(byId["111"]!.saved_item!).title).toBe("Alpha, second run");
    expect(JSON.parse(byId["111"]!.saved_item!).caveats).toBe('["unconfirmed"]');

    expect(byId["222"]!.read_at).toBe("2026-12-14T09:30:00.000Z");
    expect(byId["222"]!.saved_at).toBeNull();
    expect(byId["222"]!.saved_item).toBeNull();

    expect(JSON.parse(byId["333"]!.saved_item!).title).toBe("Carol, second run");
    expect(byId["333"]!.saved_date).toBe("2026-12-14");

    // Post 444 was saved, but no digest has it any more, so there was nothing to copy.
    expect(byId["444"]).toBeUndefined();

    const status = JSON.parse(byId["555"]!.saved_item!) as { author: string };
    expect(status.author).toBe("status");
    expect(postIdOf("https://x.com/status/status/555")).toBe("555");
    expect(await scalar("SELECT post_id FROM items WHERE url = 'https://x.com/status/status/555'")).toBe("555");

    const saved = await listSaved(env.DB);
    expect(saved.map((item) => item.title)).toEqual(["Status account post", "Carol, second run", "Alpha, second run"]);
    expect(saved.map((item) => item.read)).toEqual([false, false, true]);

    const day = await getDigestByDate(env.DB, "2026-12-14");
    const alpha = day!.items.find((item) => item.title === "Alpha, second run")!;
    expect(alpha.read).toBe(true);
    expect(alpha.saved).toBe(true);
    expect(alpha.caveats).toEqual(["unconfirmed"]);
    expect(alpha.engagement).toEqual({ likes: 5 });
    expect(day!.items.find((item) => item.title === "Beta, read only")!.read).toBe(true);
    expect(day!.items.find((item) => item.title === "Carol, second run")!.saved).toBe(true);

    // The migrated database still takes a repost.
    const reposted = await upsertDigest(env.DB, digest("2026-12-14", [post("alice", "111", "Alpha, reposted")]));
    expect(reposted.created).toBe(false);
    expect(await scalar("SELECT COUNT(*) FROM digest_revisions")).toBe(1);
  });
});
