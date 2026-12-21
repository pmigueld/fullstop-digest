import { describe, expect, it } from "vitest";
import example from "../examples/digest.example.json";
import { digestSchema } from "../src/schema";
import { validateDigest } from "../src/validate";

const THUMB = "https://pbs.twimg.com/media/example.jpg";
const ZERO_WIDTH_SPACE = "\u200B";

function baseItem(overrides: Record<string, unknown> = {}) {
  return {
    title: "Test title",
    url: "https://x.com/alice/status/1234567890",
    author: "alice",
    summary: "First sentence. Second sentence.",
    why_it_matters: "It directly solves a daily bottleneck.",
    topic: "science",
    ...overrides,
  };
}

function baseDigest(overrides: Record<string, unknown> = {}) {
  return {
    date: "2026-12-14",
    items: [baseItem()],
    ...overrides,
  };
}

type IssuePath = Array<string | number>;

function samePath(a: IssuePath, b: IssuePath): boolean {
  return a.length === b.length && a.every((part, i) => part === b[i]);
}

function expectBothAccept(payload: unknown) {
  const zRes = digestSchema.safeParse(payload);
  const vRes = validateDigest(payload);
  expect(zRes.success).toBe(true);
  expect(vRes.success).toBe(true);
  if (zRes.success && vRes.success) {
    expect(vRes.data).toEqual(zRes.data);
  }
  return zRes.success && vRes.success ? { zod: zRes.data, hand: vRes.data } : null;
}

function expectBothReject(payload: unknown, path?: IssuePath) {
  const zRes = digestSchema.safeParse(payload);
  const vRes = validateDigest(payload);
  expect(zRes.success).toBe(false);
  expect(vRes.success).toBe(false);
  if (!vRes.success) {
    expect(vRes.issues.length).toBeGreaterThan(0);
  }
  if (path && !zRes.success && !vRes.success) {
    expect(zRes.error.issues.some((i) => samePath(i.path, path))).toBe(true);
    expect(vRes.issues.some((i) => samePath(i.path, path))).toBe(true);
  }
}

describe("zero-dep validator parity with zod digestSchema", () => {
  const validCases: Array<[string, unknown]> = [
    ["committed example", example],
    ["minimal digest", baseDigest()],
    [
      "full digest with all optional fields",
      baseDigest({
        generated_at: "2026-12-14T08:00:00-05:00",
        also_notable: ["Item A", "Item B"],
        short_day: true,
        note: "A quiet Monday.",
        items: [
          baseItem({
            url: "https://www.twitter.com/Bob_99/status/9999?s=20&t=abc",
            author: "Bob_99",
            summary: "One. Two! Three?",
            caveats: ["unconfirmed", "tiny-post", "non-english"],
            caveat_note: "Translated from Japanese.",
            engagement: { likes: 0, reposts: 12, replies: 3, views: 4500 },
            media_thumbnail_url: THUMB,
          }),
        ],
      }),
    ],
    ["generated_at with Z and fractional seconds", baseDigest({ generated_at: "2026-12-14T00:00:00.123Z" })],
    ["also_notable as single string", baseDigest({ also_notable: "One quick note." })],
    ["leap day 2024-02-29", baseDigest({ date: "2024-02-29" })],
    [
      "trims surrounding whitespace",
      baseDigest({
        note: "  Trimmed note  ",
        items: [baseItem({ title: "  Trimmed  ", why_it_matters: "  Why  " })],
      }),
    ],
    [
      "4-sentence summary (sentence count is no longer checked)",
      baseDigest({ items: [baseItem({ summary: "One. Two. Three. Four." })] }),
    ],
    [
      "abbreviations in summary (vs., e.g., U.S.)",
      baseDigest({ items: [baseItem({ summary: "A vs. B, e.g. speed, in the U.S. market." })] }),
    ],
    [
      "1000-character summary",
      baseDigest({ items: [baseItem({ summary: "a".repeat(1000) })] }),
    ],
    [
      "200 emoji title (400 UTF-16 units but 200 code points)",
      baseDigest({ items: [baseItem({ title: "😀".repeat(200) })] }),
    ],
    [
      "280 emoji why_it_matters",
      baseDigest({ items: [baseItem({ why_it_matters: "🎉".repeat(280) })] }),
    ],
    [
      "hidden characters removed before the length check",
      baseDigest({ items: [baseItem({ title: `${ZERO_WIDTH_SPACE}Hidden\u0007 title\u0000\uFEFF` })] }),
    ],
    [
      "U+2028 in why_it_matters becomes a space, so the line is still single",
      baseDigest({ items: [baseItem({ why_it_matters: "First\u2028second" })] }),
    ],
    [
      "vertical tab and form feed in note become spaces",
      baseDigest({ note: "one\u000Btwo\u000Cthree" }),
    ],
    [
      "Persian ZWNJ and family emoji kept in note",
      baseDigest({ note: "\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645 \u{1F468}\u200D\u{1F469}\u200D\u{1F467}" }),
    ],
    [
      "author matches link case-insensitively",
      baseDigest({ items: [baseItem({ url: "https://x.com/Alice/status/42", author: "alice" })] }),
    ],
    [
      "generic x.com/i/status link skips the author check",
      baseDigest({ items: [baseItem({ url: "https://x.com/i/status/42", author: "bob" })] }),
    ],
    [
      "thumbnail on pbs.twimg.com",
      baseDigest({ items: [baseItem({ media_thumbnail_url: "https://pbs.twimg.com/media/A1b2.jpg?name=small" })] }),
    ],
    [
      "two different post ids are both kept",
      baseDigest({
        items: [
          baseItem({ url: "https://x.com/alice/status/1" }),
          baseItem({ url: "https://x.com/alice/status/2" }),
        ],
      }),
    ],
    [
      "engagement at Number.MAX_SAFE_INTEGER",
      baseDigest({ items: [baseItem({ engagement: { views: Number.MAX_SAFE_INTEGER } })] }),
    ],
  ];

  for (const [name, payload] of validCases) {
    it(`accepts ${name} identically to zod`, () => {
      expectBothAccept(payload);
    });
  }

  it("returns the cleaned, trimmed text from both validators", () => {
    const payload = baseDigest({
      note: `  ${ZERO_WIDTH_SPACE}Keep\u0007this\u2029and\u000Bthat  `,
      items: [baseItem({ title: "\u202AHi\u202C", why_it_matters: "Ok\u2028Yes" })],
    });
    const both = expectBothAccept(payload);
    expect(both?.zod.note).toBe("Keepthis and that");
    expect(both?.hand.note).toBe("Keepthis and that");
    expect(both?.zod.items[0].title).toBe("Hi");
    expect(both?.hand.items[0].why_it_matters).toBe("Ok Yes");
  });

  const invalidCases: Array<[string, unknown]> = [
    ["null root", null],
    ["array root", []],
    ["unknown root key", baseDigest({ extra: 1 })],
    ["non-existent calendar date", baseDigest({ date: "2026-02-29" })],
    ["bad date format", baseDigest({ date: "2026/12/14" })],
    ["generated_at missing offset", baseDigest({ generated_at: "2026-12-14T08:00:00" })],
    ["empty items", baseDigest({ items: [] })],
    [
      "11 items",
      baseDigest({
        items: Array.from({ length: 11 }, (_, i) =>
          baseItem({ url: `https://x.com/alice/status/${100 + i}` }),
        ),
      }),
    ],
    ["duplicate item urls", baseDigest({ items: [baseItem(), baseItem()] })],
    ["unknown item key", baseDigest({ items: [baseItem({ nope: true })] })],
    ["http status url", baseDigest({ items: [baseItem({ url: "http://x.com/a/status/1" })] })],
    ["local URL", baseDigest({ items: [baseItem({ url: "https://localhost/a/status/1" })] })],
    ["handle with @", baseDigest({ items: [baseItem({ author: "@alice" })] })],
    ["1001-character summary", baseDigest({ items: [baseItem({ summary: "a".repeat(1001) })] })],
    ["whitespace-only summary", baseDigest({ items: [baseItem({ summary: "   " })] })],
    ["multiline why_it_matters", baseDigest({ items: [baseItem({ why_it_matters: "Line 1\nLine 2" })] })],
    ["invalid topic", baseDigest({ items: [baseItem({ topic: "Sports!" })] })],
    ["empty caveats array", baseDigest({ items: [baseItem({ caveats: [] })] })],
    ["invalid caveat value", baseDigest({ items: [baseItem({ caveats: ["rumor"] })] })],
    ["negative engagement", baseDigest({ items: [baseItem({ engagement: { likes: -1 } })] })],
    ["float engagement", baseDigest({ items: [baseItem({ engagement: { views: 1.5 } })] })],
    ["unknown engagement key", baseDigest({ items: [baseItem({ engagement: { bookmarks: 2 } })] })],
    ["http thumbnail", baseDigest({ items: [baseItem({ media_thumbnail_url: "http://img.test/a.png" })] })],
    ["empty also_notable array", baseDigest({ also_notable: [] })],
    ["non-boolean short_day", baseDigest({ short_day: "yes" })],
    ["whitespace-only title", baseDigest({ items: [baseItem({ title: "   " })] })],
    ["title made only of hidden characters", baseDigest({ items: [baseItem({ title: "\u200B\u2060\u0007" })] })],
    ["201 emoji title", baseDigest({ items: [baseItem({ title: "😀".repeat(201) })] })],
    ["281 emoji why_it_matters", baseDigest({ items: [baseItem({ why_it_matters: "🎉".repeat(281) })] })],
    [
      "author does not match the link",
      baseDigest({ items: [baseItem({ url: "https://x.com/alice/status/42", author: "bob" })] }),
    ],
    [
      "same post under two link spellings",
      baseDigest({
        items: [
          baseItem({ url: "https://x.com/alice/status/77" }),
          baseItem({ url: "https://www.twitter.com/alice/status/77/?s=20" }),
        ],
      }),
    ],
    [
      "thumbnail on an internal host",
      baseDigest({ items: [baseItem({ media_thumbnail_url: "https://example.internal/a.png" })] }),
    ],
    [
      "thumbnail with credentials",
      baseDigest({ items: [baseItem({ media_thumbnail_url: "https://user@evil.test/a.png" })] }),
    ],
    [
      "thumbnail with whitespace",
      baseDigest({ items: [baseItem({ media_thumbnail_url: "https://pbs.twimg.com/media/a b.jpg" })] }),
    ],
    [
      "thumbnail without host",
      baseDigest({ items: [baseItem({ media_thumbnail_url: "https://" })] }),
    ],
    [
      "thumbnail longer than 2000 characters",
      baseDigest({ items: [baseItem({ media_thumbnail_url: `https://pbs.twimg.com/${"a".repeat(2000)}` })] }),
    ],
    [
      "engagement above the safe integer range",
      baseDigest({ items: [baseItem({ engagement: { views: 2 ** 53 } })] }),
    ],
    [
      "engagement far above the safe integer range",
      baseDigest({ items: [baseItem({ engagement: { likes: 2 ** 60 } })] }),
    ],
  ];

  for (const [name, payload] of invalidCases) {
    it(`rejects ${name} identically to zod`, () => {
      expectBothReject(payload);
    });
  }

  const pathedRejections: Array<[string, unknown, IssuePath]> = [
    [
      "author mismatch reports items.0.author",
      baseDigest({ items: [baseItem({ url: "https://x.com/alice/status/42", author: "bob" })] }),
      ["items", 0, "author"],
    ],
    [
      "duplicate post reports items",
      baseDigest({
        items: [
          baseItem({ url: "https://x.com/alice/status/77" }),
          baseItem({ url: "https://twitter.com/alice/status/77" }),
        ],
      }),
      ["items"],
    ],
    [
      "summary too long reports items.0.summary",
      baseDigest({ items: [baseItem({ summary: "a".repeat(1001) })] }),
      ["items", 0, "summary"],
    ],
    [
      "thumbnail on an internal host reports items.0.media_thumbnail_url",
      baseDigest({ items: [baseItem({ media_thumbnail_url: "https://example.internal/a.png" })] }),
      ["items", 0, "media_thumbnail_url"],
    ],
    [
      "unsafe engagement reports items.0.engagement.views",
      baseDigest({ items: [baseItem({ engagement: { views: 2 ** 53 } })] }),
      ["items", 0, "engagement", "views"],
    ],
  ];

  for (const [name, payload, path] of pathedRejections) {
    it(`rejects ${name}`, () => {
      expectBothReject(payload, path);
    });
  }
});

describe("seeded fuzz: both validators agree", () => {
  // mulberry32: a small seeded generator, so every run sees the same inputs.
  function mulberry32(seed: number) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  type Rng = () => number;
  const pick = <T,>(rng: Rng, options: readonly T[]): T =>
    options[Math.floor(rng() * options.length)] as T;

  const ROOT_KEYS = ["date", "generated_at", "items", "also_notable", "short_day", "note", "extra"];
  const ITEM_KEYS = [
    "title",
    "url",
    "author",
    "summary",
    "why_it_matters",
    "topic",
    "caveats",
    "caveat_note",
    "engagement",
    "media_thumbnail_url",
    "extra",
  ];
  const ENGAGEMENT_KEYS = ["likes", "reposts", "replies", "views", "extra"];
  const TEXT_MAX: Record<string, number> = {
    title: 200,
    summary: 1000,
    why_it_matters: 280,
    caveat_note: 280,
    note: 2000,
    also_notable: 280,
  };

  const DATES = ["2026-12-14", "2024-02-29", "2026-02-29", "2026-13-01", "2026-12-32", "2026/12/14", "0000-01-01", "2026-1-4", ""];
  const DATETIMES = [
    "2026-12-14T08:00:00-05:00",
    "2026-12-14T08:00:00Z",
    "2024-02-29T00:00:00.5-05:30",
    "2026-02-29T10:00:00Z",
    "2026-12-14T24:00:00Z",
    "2026-12-14T08:00:60Z",
    "2026-12-14T08:00:00.Z",
    "2026-12-14T08:00:00+8:00",
    "2026-12-14T08:00:00.123456789Z",
    "2026-12-14 08:00:00Z",
    "2026-12-14",
    "9999-12-31T23:59:59Z",
  ];
  const URLS = [
    "https://x.com/alice/status/1",
    "https://www.x.com/Bob_99/status/42/?s=20",
    "https://twitter.com/alice/status/1?s=2",
    "https://x.com/i/status/5",
    "https://x.com/alice/status/1/",
    "https://x.com/alice/status/",
    "http://x.com/alice/status/1",
    "https://x.com/alice/status/123456789012345678901234567",
    "https://x.com/aaaaaaaaaaaaaaaaa/status/1",
    "https://example.com/alice/status/1",
  ];
  const HANDLES = ["alice", "Alice", "bob_99", "@alice", "", "a".repeat(15), "a".repeat(16), "a-b"];
  const TOPICS_FUZZ = ["science", "design", "science", "indie-web", "other", "sports", 3];
  const THUMBS = [
    THUMB,
    "https://pbs.twimg.com/",
    "https://pbs.twimg.com/a b.jpg",
    "https://user@evil.test/a.png",
    "http://pbs.twimg.com/a.png",
    `https://pbs.twimg.com/${"a".repeat(1980)}`,
    `https://pbs.twimg.com/${"a".repeat(1981)}`,
    "https://pbs.twimg.com/\u00A0x",
  ];
  const TEXT_SAMPLES = [
    "",
    "   ",
    "  padded  ",
    "\u200B\u2060",
    "a\u0007b",
    "line1\u2028line2",
    "line1\nline2",
    "tab\there",
    "\u200Cfull\u200Cstop\u200D",
    "\u202Abidi\u202C",
    "\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645",
    "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}",
    "\u{1F600}\u0301",
    "مرحبا بالعالم",
    "こんにちは、世界",
    "One. Two. Three. Four.",
    "vs. e.g. U.S.",
    "\u000B\u000C\u0085",
  ];

  function textValue(rng: Rng, max: number): string {
    if (rng() < 0.4) {
      const emojiCount = pick(rng, [max - 1, max, max + 1, 1, 0]);
      return "😀".repeat(Math.max(0, emojiCount));
    }
    if (rng() < 0.2) return "a".repeat(pick(rng, [max - 1, max, max + 1]));
    return pick(rng, TEXT_SAMPLES);
  }

  function valueFor(rng: Rng, key: string): unknown {
    switch (key) {
      case "date":
        return pick(rng, DATES);
      case "generated_at":
        return pick(rng, DATETIMES);
      case "url":
        return pick(rng, URLS);
      case "author":
        return pick(rng, HANDLES);
      case "topic":
        return pick(rng, TOPICS_FUZZ);
      case "caveats":
        return pick(rng, [["unconfirmed"], ["tiny-post", "non-english"], [], ["rumor"], "unconfirmed", ["unconfirmed", "tiny-post", "non-english", "unconfirmed"]]);
      case "short_day":
        return pick(rng, [true, false, "yes", null, 1]);
      case "also_notable":
        return pick(rng, [
          textValue(rng, 280),
          ["Item A", textValue(rng, 280)],
          [],
          Array.from({ length: 21 }, () => "x"),
          [textValue(rng, 280), 5],
        ]);
      case "likes":
      case "reposts":
      case "replies":
      case "views":
        return pick(rng, [0, 1, 1.5, -1, 2 ** 53, Number.MAX_SAFE_INTEGER, 2 ** 60, NaN, Infinity, "12", null, true]);
      case "engagement":
        return pick(rng, [{}, { likes: 1 }, null, [], "x"]);
      case "media_thumbnail_url":
        return pick(rng, THUMBS);
      case "extra":
        return pick(rng, [1, "x", null, true, {}]);
      default:
        return textValue(rng, TEXT_MAX[key] ?? 280);
    }
  }

  function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }

  function mutate(rng: Rng, digest: Record<string, unknown>) {
    const roll = rng();
    if (roll < 0.25 || !Array.isArray(digest.items)) {
      const key = pick(rng, ROOT_KEYS);
      if (key === "items") {
        const items = digest.items as unknown[];
        const first = items[0];
        digest.items = pick(rng, [[], [first, first], Array.from({ length: 11 }, () => first), items.slice(0, 1)]);
      } else if (rng() < 0.1) {
        delete digest[key];
      } else {
        digest[key] = valueFor(rng, key);
      }
      return;
    }
    const item = pick(rng, digest.items as unknown[]);
    if (!isObject(item)) {
      digest.items = [pick(rng, [null, "x", 1])];
      return;
    }
    if (roll < 0.85) {
      const key = pick(rng, ITEM_KEYS);
      if (rng() < 0.1) delete item[key];
      else item[key] = valueFor(rng, key);
      return;
    }
    if (!isObject(item.engagement)) item.engagement = {};
    const engagement = item.engagement as Record<string, unknown>;
    const key = pick(rng, ENGAGEMENT_KEYS);
    if (rng() < 0.1) delete engagement[key];
    else engagement[key] = valueFor(rng, key);
  }

  const BASE_ITEM = {
    title: "Fuzz base",
    url: "https://x.com/carol/status/900",
    author: "carol",
    summary: "A base summary. It has two sentences.",
    why_it_matters: "A base reason.",
    topic: "other",
    caveats: ["tiny-post"],
    caveat_note: "Short post.",
    engagement: { likes: 4, views: 1000 },
    media_thumbnail_url: THUMB,
  };

  it("agrees on accept or reject, and on the data when accepted", () => {
    const rng = mulberry32(20261221);
    const base = { ...example, items: [...example.items, BASE_ITEM] };
    let accepted = 0;
    let rejected = 0;
    for (let i = 0; i < 4000; i++) {
      const digest = structuredClone(base) as Record<string, unknown>;
      const mutations = 1 + Math.floor(rng() * 3);
      for (let m = 0; m < mutations; m++) mutate(rng, digest);

      const zRes = digestSchema.safeParse(digest);
      const vRes = validateDigest(digest);
      const label = `iteration ${i}: ${JSON.stringify(digest)}`;
      expect(vRes.success, label).toBe(zRes.success);
      if (zRes.success && vRes.success) {
        expect(vRes.data, label).toEqual(zRes.data);
        accepted++;
      } else {
        rejected++;
      }
    }
    // The generator must reach both branches, or the agreement check proves little.
    expect(accepted).toBeGreaterThan(100);
    expect(rejected).toBeGreaterThan(100);
  });
});
