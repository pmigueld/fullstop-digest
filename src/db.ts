import type { Caveat, DigestInput, Engagement, Topic } from "./constants";
import { DEFAULT_TOPICS, type TopicLabel } from "./constants";
import { canonicalKey, publicUrl } from "./post";

export type ViewItem = {
  title: string;
  url: string;
  author: string;
  summary: string;
  whyItMatters: string;
  topic: Topic;
  caveats: Caveat[];
  caveatNote: string | null;
  engagement: Engagement | null;
  thumbnailUrl: string | null;
  read: boolean;
  saved: boolean;
};

export type ViewDigest = {
  topics: TopicLabel[];
  id: number;
  date: string;
  generatedAt: string | null;
  alsoNotable: string[];
  shortDay: boolean;
  note: string | null;
  items: ViewItem[];
};

export type ArchiveDay = {
  date: string;
  itemCount: number;
  shortDay: boolean;
};

type ItemRow = {
  title: string;
  url: string;
  author: string;
  summary: string;
  why_it_matters: string;
  topic: Topic;
  caveats: string | null;
  caveat_note: string | null;
  engagement: string | null;
  media_thumbnail_url: string | null;
  read_at: string | null;
  saved_at: string | null;
};

// The item columns as stored in post_state.saved_item. caveats and engagement are JSON text.
type SavedCopy = Omit<ItemRow, "read_at" | "saved_at">;

type SavedRow = {
  saved_item: string;
  read_at: string | null;
  saved_at: string;
  saved_date: string;
};

type StateRow = { read_at: string | null; saved_at: string | null };

type JoinedDigestRow = {
  d_id: number;
  d_date: string;
  generated_at: string | null;
  also_notable: string | null;
  short_day: number;
  note: string | null;
  title: string | null;
  url: string | null;
  author: string | null;
  summary: string | null;
  why_it_matters: string | null;
  topic: Topic | null;
  caveats: string | null;
  caveat_note: string | null;
  engagement: string | null;
  media_thumbnail_url: string | null;
  read_at: string | null;
  saved_at: string | null;
};

function parseJson<T>(value: string | null): T | null {
  if (!value) return null;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

function toItem(row: ItemRow): ViewItem {
  return {
    title: row.title,
    url: row.url,
    author: row.author,
    summary: row.summary,
    whyItMatters: row.why_it_matters,
    topic: row.topic,
    caveats: parseJson<Caveat[]>(row.caveats) ?? [],
    caveatNote: row.caveat_note,
    engagement: parseJson<Engagement>(row.engagement),
    thumbnailUrl: row.media_thumbnail_url,
    read: row.read_at !== null,
    saved: row.saved_at !== null,
  };
}

async function readerRows<T>(db: D1Database, query: D1PreparedStatement) {
  const [data, config] = await db.batch([query, db.prepare("SELECT topics_json FROM prompt_config WHERE id = 1")]);
  const json = (config!.results[0] as {topics_json:string} | undefined)?.topics_json;
  return { rows: data!.results as T[], topics: parseJson<TopicLabel[]>(json ?? null) ?? DEFAULT_TOPICS };
}

async function hydrateJoined(db: D1Database, query: D1PreparedStatement): Promise<ViewDigest | null> {
  const { rows, topics } = await readerRows<JoinedDigestRow>(db, query);
  const first = rows[0];
  if (!first) return null;
  const items: ViewItem[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (row.url === null) continue;
    items.push(
      toItem({
        title: row.title!,
        url: row.url,
        author: row.author!,
        summary: row.summary!,
        why_it_matters: row.why_it_matters!,
        topic: row.topic!,
        caveats: row.caveats,
        caveat_note: row.caveat_note,
        engagement: row.engagement,
        media_thumbnail_url: row.media_thumbnail_url,
        read_at: row.read_at,
        saved_at: row.saved_at,
      }),
    );
  }
  return {
    topics,
    id: first.d_id,
    date: first.d_date,
    generatedAt: first.generated_at,
    alsoNotable: parseJson<string[]>(first.also_notable) ?? [],
    shortDay: first.short_day === 1,
    note: first.note,
    items,
  };
}

// State is keyed by post ID, so a post keeps its read and saved flags whatever its link spelling.
const JOINED_SELECT = `
  SELECT d.id AS d_id, d.date AS d_date, d.generated_at, d.also_notable, d.short_day, d.note,
         i.title, i.url, i.author, i.summary, i.why_it_matters, i.topic,
         i.caveats, i.caveat_note, i.engagement, i.media_thumbnail_url,
         s.read_at, s.saved_at
  FROM digests d
  LEFT JOIN items i ON i.digest_id = d.id
  LEFT JOIN post_state s ON s.post_id = i.canonical_id
`;

// Single D1 round-trip for Today (exact date or latest fallback + all items + read/saved state).
export async function getTodayOrLatestDigest(
  db: D1Database,
  today: string,
): Promise<ViewDigest | null> {
  const query = db
    .prepare(
      `${JOINED_SELECT}
       WHERE d.id = COALESCE(
         (SELECT id FROM digests WHERE date = ?),
         (SELECT id FROM digests WHERE date <= ? ORDER BY date DESC LIMIT 1)
       )
       ORDER BY i.position ASC`,
    )
    .bind(today, today);
  return hydrateJoined(db, query);
}

// Single D1 round-trip for a specific date.
export async function getDigestByDate(db: D1Database, date: string): Promise<ViewDigest | null> {
  const query = db
    .prepare(`${JOINED_SELECT} WHERE d.date = ? ORDER BY i.position ASC`)
    .bind(date);
  return hydrateJoined(db, query);
}

// Single index-friendly scan on digests (no items JOIN).
export async function listArchive(db: D1Database): Promise<ArchiveDay[]> {
  const { results } = await db
    .prepare("SELECT date, short_day, item_count FROM digests ORDER BY date DESC")
    .all<{ date: string; short_day: number; item_count: number }>();
  return results.map((row) => ({
    date: row.date,
    itemCount: row.item_count,
    shortDay: row.short_day === 1,
  }));
}

// Reads only post_state, so each saved post is one card built from its stored copy.
// Uses partial index idx_post_state_saved.
export async function listSaved(db: D1Database) {
  return (await listSavedWithTopics(db)).items;
}

export async function listSavedWithTopics(db: D1Database) {
  const query = db
    .prepare(
      `SELECT saved_item, read_at, saved_at, saved_date
       FROM post_state
       WHERE saved_at IS NOT NULL
       ORDER BY saved_at DESC, post_id`,
    );
  const { rows: results, topics } = await readerRows<SavedRow>(db, query);
  const cards: Array<ViewItem & { date: string }> = [];
  for (const row of results) {
    const copy = parseJson<SavedCopy>(row.saved_item);
    if (!copy) continue;
    const item = toItem({ ...copy, read_at: row.read_at, saved_at: row.saved_at });
    cards.push({ ...item, date: row.saved_date });
  }
  return { items: cards, topics };
}

function notableJson(digest: DigestInput): string | null {
  if (digest.also_notable === undefined) return null;
  const list = Array.isArray(digest.also_notable) ? digest.also_notable : [digest.also_notable];
  return JSON.stringify(list);
}

// Stores the day's current version before it is replaced. An INSERT ... SELECT that finds no day stores nothing.
const REVISION_SQL = `
  INSERT INTO digest_revisions (date, replaced_at, body)
  SELECT d.date, ?, json_object(
    'date', d.date,
    'generated_at', d.generated_at,
    'also_notable', json(d.also_notable),
    'short_day', d.short_day,
    'note', d.note,
    'items', (
      SELECT json_group_array(json_object(
        'position', i.position, 'title', i.title, 'url', i.url, 'author', i.author,
        'summary', i.summary, 'why_it_matters', i.why_it_matters, 'topic', i.topic,
        'caveats', json(i.caveats), 'caveat_note', i.caveat_note,
        'engagement', json(i.engagement), 'media_thumbnail_url', i.media_thumbnail_url
      ))
      FROM (SELECT * FROM items WHERE digest_id = d.id ORDER BY position) i
    )
  )
  FROM digests d
  WHERE d.date = ?`;

// created_at is left alone on update.
const UPSERT_DIGEST_SQL = `
  INSERT INTO digests (date, generated_at, also_notable, short_day, note, item_count, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(date) DO UPDATE SET
    generated_at = excluded.generated_at,
    also_notable = excluded.also_notable,
    short_day = excluded.short_day,
    note = excluded.note,
    item_count = excluded.item_count,
    updated_at = excluded.updated_at
  RETURNING id`;

function itemInsert(db: D1Database, date: string, item: DigestInput["items"][number], position: number) {
  const key = publicUrl(item.url) && canonicalKey(item.url);
  if (!key) throw new Error("Invalid item URL");
  return db
    .prepare(
      `INSERT INTO items (
         digest_id, position, title, url, author, summary, why_it_matters, topic,
         caveats, caveat_note, engagement, media_thumbnail_url, input_key
       ) VALUES ((SELECT id FROM digests WHERE date = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      date,
      position,
      item.title,
      item.url,
      item.author,
      item.summary,
      item.why_it_matters,
      item.topic,
      item.caveats ? JSON.stringify(item.caveats) : null,
      item.caveat_note ?? null,
      item.engagement ? JSON.stringify(item.engagement) : null,
      item.media_thumbnail_url ?? null,
      key,
    );
}

// One batch is one transaction, so a failed item insert leaves the day as it was.
export async function upsertDigest(
  db: D1Database,
  digest: DigestInput,
): Promise<{ id: number; itemCount: number; created: boolean }> {
  const now = new Date().toISOString();
  const itemCount = digest.items.length;
  const results = await db.batch<{ id: number }>([
    db.prepare("SELECT id FROM digests WHERE date = ?").bind(digest.date),
    db.prepare(REVISION_SQL).bind(now, digest.date),
    db
      .prepare(UPSERT_DIGEST_SQL)
      .bind(
        digest.date,
        digest.generated_at ?? null,
        notableJson(digest),
        digest.short_day ? 1 : 0,
        digest.note ?? null,
        itemCount,
        now,
        now,
      ),
    db.prepare("DELETE FROM items WHERE digest_id = (SELECT id FROM digests WHERE date = ?)").bind(digest.date),
    ...digest.items.map((item, position) => itemInsert(db, digest.date, item, position)),
  ]);
  const created = results[0]!.results.length === 0;
  const id = results[2]?.results[0]?.id;
  if (id === undefined) throw new Error("Failed to store digest");
  return { id, itemCount, created };
}

export type StateToggleResult = {
  ok: boolean;
  read: boolean;
  saved: boolean;
};

const MISSING: StateToggleResult = { ok: false, read: false, saved: false };

function stateResult(row: StateRow | null | undefined): StateToggleResult {
  if (!row) return { ...MISSING };
  return { ok: true, read: row.read_at !== null, saved: row.saved_at !== null };
}

// A post is known if any digest has it, or if it already has a state row (saved posts can outlive their digests).
const KNOWN_POST_SQL =
  "SELECT 1 AS ok WHERE EXISTS (SELECT 1 FROM items WHERE canonical_id = ?) OR EXISTS (SELECT 1 FROM post_state WHERE post_id = ?)";

const UNREAD_SQL = "UPDATE post_state SET read_at = NULL WHERE post_id = ?";
const UNSAVE_SQL =
  "UPDATE post_state SET saved_at = NULL, saved_date = NULL, saved_item = NULL WHERE post_id = ?";

// Clears one flag with a batch. A row left with neither flag is deleted, as before.
async function clearFlag(db: D1Database, postId: string, update: string): Promise<StateToggleResult> {
  const [known, , , state] = await db.batch([
    db.prepare(KNOWN_POST_SQL).bind(postId, postId),
    db.prepare(update).bind(postId),
    db
      .prepare("DELETE FROM post_state WHERE post_id = ? AND read_at IS NULL AND saved_at IS NULL")
      .bind(postId),
    db.prepare("SELECT read_at, saved_at FROM post_state WHERE post_id = ?").bind(postId),
  ]);
  if (!known?.results.length) return { ...MISSING };
  // The row is gone when neither flag is left, which is still ok.
  const row = state?.results[0] as StateRow | undefined;
  return { ok: true, read: row?.read_at != null, saved: row?.saved_at != null };
}

// Single D1 round-trip for toggling read state.
export async function setRead(
  db: D1Database,
  url: string,
  read: boolean,
): Promise<StateToggleResult> {
  const postId = publicUrl(url) && canonicalKey(url);
  if (!postId) return { ...MISSING };
  if (!read) return clearFlag(db, postId, UNREAD_SQL);

  const row = await db
    .prepare(
      `INSERT INTO post_state (post_id, read_at)
       SELECT ?, ? WHERE EXISTS (SELECT 1 FROM items WHERE canonical_id = ?)
         OR EXISTS (SELECT 1 FROM post_state WHERE post_id = ?)
       ON CONFLICT(post_id) DO UPDATE SET read_at = excluded.read_at
       RETURNING read_at, saved_at`,
    )
    .bind(postId, new Date().toISOString(), postId, postId)
    .first<StateRow>();
  return stateResult(row);
}

// The copy comes from the most recent digest that has the post.
const SAVED_COPY_SQL = `json_object(
  'title', i.title, 'url', i.url, 'author', i.author, 'summary', i.summary,
  'why_it_matters', i.why_it_matters, 'topic', i.topic, 'caveats', i.caveats,
  'caveat_note', i.caveat_note, 'engagement', i.engagement,
  'media_thumbnail_url', i.media_thumbnail_url)`;

// Single D1 round-trip for toggling saved state.
export async function setSaved(
  db: D1Database,
  url: string,
  saved: boolean,
): Promise<StateToggleResult> {
  const postId = publicUrl(url) && canonicalKey(url);
  if (!postId) return { ...MISSING };
  if (!saved) return clearFlag(db, postId, UNSAVE_SQL);

  const row = await db
    .prepare(
      `INSERT INTO post_state (post_id, read_at, saved_at, saved_date, saved_item)
       SELECT ?, NULL, ?, d.date, ${SAVED_COPY_SQL}
       FROM items i JOIN digests d ON d.id = i.digest_id
       WHERE i.canonical_id = ?
       ORDER BY d.date DESC, i.position ASC
       LIMIT 1
       ON CONFLICT(post_id) DO UPDATE SET
         saved_at = excluded.saved_at,
         saved_date = excluded.saved_date,
         saved_item = excluded.saved_item
       RETURNING read_at, saved_at`,
    )
    .bind(postId, new Date().toISOString(), postId)
    .first<StateRow>();
  if (row) return stateResult(row);

  // No digest has the post now. An existing saved row keeps its old copy; otherwise there is nothing to save.
  const existing = await db
    .prepare("SELECT read_at, saved_at FROM post_state WHERE post_id = ?")
    .bind(postId)
    .first<StateRow>();
  if (existing?.saved_at) return stateResult(existing);
  return { ...MISSING };
}

export type PromptConfig = {
  instructions: string;
  topics: TopicLabel[];
  revision: number;
  hasPrevious: boolean;
};

export async function getPromptConfig(db: D1Database): Promise<PromptConfig | null> {
  const row = await db.prepare(`SELECT instructions, topics_json, revision,
    previous_instructions IS NOT NULL AS undo FROM prompt_config WHERE id = 1`)
    .first<{instructions: string; topics_json: string; revision: number; undo: number}>();
  return row && {
    instructions: row.instructions, topics: JSON.parse(row.topics_json),
    revision: row.revision, hasPrevious: !!row.undo,
  };
}

export async function savePromptConfig(db: D1Database, input: {
  instructions: string; topics: TopicLabel[]; expectedRevision: number;
}) {
  const values = [input.instructions, JSON.stringify(input.topics), new Date().toISOString()];
  // A stale editor must never recreate a cleared row.
  const query = input.expectedRevision === 0
    ? db.prepare(`INSERT INTO prompt_config (id, instructions, topics_json, updated_at)
        VALUES (1, ?, ?, ?) ON CONFLICT(id) DO NOTHING`).bind(...values)
    : db.prepare(`UPDATE prompt_config SET previous_instructions = instructions,
        previous_topics_json = topics_json, instructions = ?, topics_json = ?, updated_at = ?,
        revision = revision + 1 WHERE id = 1 AND revision = ?`).bind(...values, input.expectedRevision);
  return (await query.run()).meta.changes === 1;
}

export async function restorePromptConfig(db: D1Database, expectedRevision: number) {
  const result = await db.prepare(`UPDATE prompt_config SET instructions = previous_instructions,
    topics_json = previous_topics_json, previous_instructions = NULL, previous_topics_json = NULL,
    revision = revision + 1, updated_at = ?
    WHERE id = 1 AND revision = ? AND previous_instructions IS NOT NULL`)
    .bind(new Date().toISOString(), expectedRevision).run();
  return result.meta.changes === 1;
}

export async function clearPromptConfig(db: D1Database, expectedRevision: number) {
  return (await db.prepare("DELETE FROM prompt_config WHERE id = 1 AND revision = ?")
    .bind(expectedRevision).run()).meta.changes === 1;
}
