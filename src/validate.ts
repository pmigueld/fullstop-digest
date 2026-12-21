import {
  isCaveat,
  isTopic,
  type Caveat,
  type DigestInput,
  type Engagement,
  type ItemInput,
} from "./constants";
import { canonicalKey, isXPostUrl, linkHandleOf, publicUrl } from "./post";
import { DATE_RE, HANDLE_RE, LIMITS, SINGLE_LINE_RE } from "./contract";
import { cleanText } from "./text";

export type ValidationIssue = {
  code: string;
  message: string;
  path: Array<string | number>;
};

export type ValidationResult<T> =
  | { success: true; data: T }
  | { success: false; issues: ValidationIssue[] };

const ISO_DATETIME_OFFSET_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
const DIGEST_KEYS = new Set([
  "date",
  "generated_at",
  "items",
  "also_notable",
  "short_day",
  "note",
]);
const ITEM_KEYS = new Set([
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
]);
const ENGAGEMENT_KEYS = new Set(["likes", "reposts", "replies", "views"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Counts code points, as JSON Schema and zod do, so an emoji counts as one. A code point is one
// or two UTF-16 units, so most strings, and all huge ones, are settled without being split.
function isLongerThan(value: string, max: number): boolean {
  if (value.length <= max) return false;
  if (value.length > max * 2) return true;
  return [...value].length > max;
}

function isRealYmd(year: number, month: number, day: number): boolean {
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function isRealDate(value: string): boolean {
  const match = DATE_RE.exec(value);
  if (!match) return false;
  return isRealYmd(Number(match[1]), Number(match[2]), Number(match[3]));
}

function isValidIsoDateTime(value: string): boolean {
  const match = ISO_DATETIME_OFFSET_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  return isRealYmd(year, month, day) && hour <= 23 && minute <= 59 && second <= 59;
}

function checkUnknownKeys(
  obj: Record<string, unknown>,
  allowed: Set<string>,
  path: Array<string | number>,
  issues: ValidationIssue[],
) {
  const unknown: string[] = [];
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) unknown.push(key);
  }
  if (unknown.length > 0) {
    issues.push({
      code: "unrecognized_keys",
      message: `Unrecognized key(s): ${unknown.join(", ")}`,
      path,
    });
  }
}

// Free text: clean hidden characters first, then trim and check the length.
function checkNonEmptyString(
  value: unknown,
  max: number,
  path: Array<string | number>,
  issues: ValidationIssue[],
): string | null {
  if (typeof value !== "string") {
    issues.push({ code: "invalid_type", message: "Expected string", path });
    return null;
  }
  const trimmed = cleanText(value).trim();
  if (trimmed.length < 1) {
    issues.push({ code: "too_small", message: "String must contain at least 1 character", path });
    return null;
  }
  if (isLongerThan(trimmed, max)) {
    issues.push({
      code: "too_big",
      message: `String must contain at most ${max} characters`,
      path,
    });
    return null;
  }
  return trimmed;
}

function validateEngagement(
  value: unknown,
  path: Array<string | number>,
  issues: ValidationIssue[],
): Engagement | undefined {
  if (value === undefined) return undefined;
  if (!isPlainObject(value)) {
    issues.push({ code: "invalid_type", message: "Expected object", path });
    return undefined;
  }
  checkUnknownKeys(value, ENGAGEMENT_KEYS, path, issues);
  const out: Engagement = {};
  for (const key of ["likes", "reposts", "replies", "views"] as const) {
    const raw = value[key];
    if (raw === undefined) continue;
    if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 0) {
      issues.push({
        code: "invalid_type",
        message: "Expected non-negative integer",
        path: [...path, key],
      });
    } else {
      out[key] = raw;
    }
  }
  return out;
}

function validateItem(
  raw: unknown,
  index: number,
  issues: ValidationIssue[],
): ItemInput | null {
  const basePath: Array<string | number> = ["items", index];
  if (!isPlainObject(raw)) {
    issues.push({ code: "invalid_type", message: "Expected object", path: basePath });
    return null;
  }
  checkUnknownKeys(raw, ITEM_KEYS, basePath, issues);

  const title = checkNonEmptyString(raw.title, LIMITS.title, [...basePath, "title"], issues);

  let url: string | null = null;
  if (typeof raw.url !== "string" || !publicUrl(raw.url)) {
    issues.push({
      code: "invalid_string",
      message: "Expected public HTTPS URL",
      path: [...basePath, "url"],
    });
  } else {
    url = raw.url;
  }

  const author = checkNonEmptyString(raw.author, LIMITS.author, [...basePath, "author"], issues);
  if (author && (!SINGLE_LINE_RE.test(author) || (url && isXPostUrl(url) && !HANDLE_RE.test(author)))) {
    issues.push({code: "invalid_string", message: "Invalid author", path: [...basePath, "author"]});
  }

  if (url !== null && author !== null) {
    // x.com/i/status/<id> names no account, so there is nothing to match.
    const handle = linkHandleOf(url);
    if (handle !== null && handle.toLowerCase() !== author.toLowerCase()) {
      issues.push({
        code: "custom",
        message: "author must match the account in url",
        path: [...basePath, "author"],
      });
    }
  }

  const summary = checkNonEmptyString(raw.summary, LIMITS.summary, [...basePath, "summary"], issues);

  const why = checkNonEmptyString(
    raw.why_it_matters,
    LIMITS.why,
    [...basePath, "why_it_matters"],
    issues,
  );
  if (why !== null && !SINGLE_LINE_RE.test(why)) {
    issues.push({
      code: "invalid_string",
      message: "why_it_matters must be a single line",
      path: [...basePath, "why_it_matters"],
    });
  }

  let topic: ItemInput["topic"] | null = null;
  if (typeof raw.topic !== "string" || !isTopic(raw.topic)) {
    issues.push({
      code: "invalid_value",
      message: "Invalid topic",
      path: [...basePath, "topic"],
    });
  } else {
    topic = raw.topic;
  }

  let caveats: Caveat[] | undefined;
  if (raw.caveats !== undefined) {
    if (!Array.isArray(raw.caveats)) {
      issues.push({
        code: "invalid_type",
        message: "Expected array",
        path: [...basePath, "caveats"],
      });
    } else if (raw.caveats.length < 1 || raw.caveats.length > LIMITS.caveats) {
      issues.push({
        code: raw.caveats.length < 1 ? "too_small" : "too_big",
        message: `caveats must contain 1-${LIMITS.caveats} items`,
        path: [...basePath, "caveats"],
      });
    } else {
      caveats = [];
      for (let i = 0; i < raw.caveats.length; i++) {
        const entry = raw.caveats[i];
        if (typeof entry !== "string" || !isCaveat(entry)) {
          issues.push({
            code: "invalid_value",
            message: "Invalid caveat",
            path: [...basePath, "caveats", i],
          });
        } else {
          caveats.push(entry);
        }
      }
    }
  }

  let caveatNote: string | undefined;
  if (raw.caveat_note !== undefined) {
    const parsed = checkNonEmptyString(raw.caveat_note, LIMITS.caveatNote, [...basePath, "caveat_note"], issues);
    if (parsed !== null) caveatNote = parsed;
  }

  const engagement = validateEngagement(raw.engagement, [...basePath, "engagement"], issues);

  let thumbnailUrl: string | undefined;
  if (raw.media_thumbnail_url !== undefined) {
    const thumb = raw.media_thumbnail_url;
    if (typeof thumb !== "string" || !publicUrl(thumb)) {
      issues.push({
        code: "invalid_string",
        message: "Expected public HTTPS thumbnail URL",
        path: [...basePath, "media_thumbnail_url"],
      });
    } else {
      thumbnailUrl = thumb;
    }
  }

  if (!title || !url || !author || !summary || !why || !topic) return null;
  const item: ItemInput = {
    title,
    url,
    author,
    summary,
    why_it_matters: why,
    topic,
  };
  if (caveats !== undefined) item.caveats = caveats;
  if (caveatNote !== undefined) item.caveat_note = caveatNote;
  if (engagement !== undefined) item.engagement = engagement;
  if (thumbnailUrl !== undefined) item.media_thumbnail_url = thumbnailUrl;
  return item;
}

export function validateDigest(input: unknown): ValidationResult<DigestInput> {
  const issues: ValidationIssue[] = [];
  if (!isPlainObject(input)) {
    return {
      success: false,
      issues: [{ code: "invalid_type", message: "Expected object", path: [] }],
    };
  }

  checkUnknownKeys(input, DIGEST_KEYS, [], issues);

  let date = "";
  if (typeof input.date !== "string" || !DATE_RE.test(input.date)) {
    issues.push({ code: "invalid_string", message: "Expected YYYY-MM-DD", path: ["date"] });
  } else if (!isRealDate(input.date)) {
    issues.push({
      code: "custom",
      message: "date must be a real calendar day",
      path: ["date"],
    });
  } else {
    date = input.date;
  }

  let generatedAt: string | undefined;
  if (input.generated_at !== undefined) {
    if (typeof input.generated_at !== "string" || !isValidIsoDateTime(input.generated_at)) {
      issues.push({
        code: "invalid_string",
        message: "Expected ISO 8601 datetime with offset",
        path: ["generated_at"],
      });
    } else {
      generatedAt = input.generated_at;
    }
  }

  const items: ItemInput[] = [];
  if (!Array.isArray(input.items)) {
    issues.push({ code: "invalid_type", message: "Expected array", path: ["items"] });
  } else if (input.items.length < 1 || input.items.length > LIMITS.items) {
    issues.push({
      code: input.items.length < 1 ? "too_small" : "too_big",
      message: `items must contain 1-${LIMITS.items} items`,
      path: ["items"],
    });
  } else {
    const seenPosts = new Set<string>();
    let duplicatePost = false;
    for (let i = 0; i < input.items.length; i++) {
      const parsed = validateItem(input.items[i], i, issues);
      if (parsed) {
        const postId = canonicalKey(parsed.url);
        if (postId !== null) {
          if (seenPosts.has(postId)) duplicatePost = true;
          seenPosts.add(postId);
        }
        items.push(parsed);
      }
    }
    if (duplicatePost) {
      issues.push({
        code: "custom",
        message: "each post can appear only once in the digest",
        path: ["items"],
      });
    }
  }

  let alsoNotable: string | string[] | undefined;
  if (input.also_notable !== undefined) {
    if (typeof input.also_notable === "string") {
      const parsed = checkNonEmptyString(input.also_notable, LIMITS.mention, ["also_notable"], issues);
      if (parsed !== null) alsoNotable = parsed;
    } else if (Array.isArray(input.also_notable)) {
      if (input.also_notable.length < 1 || input.also_notable.length > LIMITS.mentions) {
        issues.push({
          code: input.also_notable.length < 1 ? "too_small" : "too_big",
          message: `also_notable must contain 1-${LIMITS.mentions} entries`,
          path: ["also_notable"],
        });
      } else {
        const list: string[] = [];
        for (let i = 0; i < input.also_notable.length; i++) {
          const entry = checkNonEmptyString(
            input.also_notable[i],
            LIMITS.mention,
            ["also_notable", i],
            issues,
          );
          if (entry !== null) list.push(entry);
        }
        alsoNotable = list;
      }
    } else {
      issues.push({
        code: "invalid_union",
        message: "Expected string or array of strings",
        path: ["also_notable"],
      });
    }
  }

  let shortDay: boolean | undefined;
  if (input.short_day !== undefined) {
    if (typeof input.short_day !== "boolean") {
      issues.push({ code: "invalid_type", message: "Expected boolean", path: ["short_day"] });
    } else {
      shortDay = input.short_day;
    }
  }

  let note: string | undefined;
  if (input.note !== undefined) {
    const parsed = checkNonEmptyString(input.note, LIMITS.note, ["note"], issues);
    if (parsed !== null) note = parsed;
  }

  if (issues.length > 0) return { success: false, issues };

  const data: DigestInput = { date, items };
  if (generatedAt !== undefined) data.generated_at = generatedAt;
  if (alsoNotable !== undefined) data.also_notable = alsoNotable;
  if (shortDay !== undefined) data.short_day = shortDay;
  if (note !== undefined) data.note = note;
  return { success: true, data };
}
