import { LIMITS, TOPIC_RE } from "./contract.ts";

export type Topic = string;
export type TopicLabel = { slug: string; label: string };
export const DEFAULT_TOPICS: TopicLabel[] = [
  { slug: "science", label: "Science" },
  { slug: "design", label: "Design" },
  { slug: "books", label: "Books" },
  { slug: "indie-web", label: "Indie web" },
  { slug: "other", label: "Other" },
];

export const CAVEATS = ["unconfirmed", "tiny-post", "non-english"] as const;

export type Caveat = (typeof CAVEATS)[number];

export type Engagement = {
  likes?: number;
  reposts?: number;
  replies?: number;
  views?: number;
};

export type ItemInput = {
  title: string;
  url: string;
  author: string;
  summary: string;
  why_it_matters: string;
  topic: Topic;
  caveats?: Caveat[];
  caveat_note?: string;
  engagement?: Engagement;
  media_thumbnail_url?: string;
};

export type DigestInput = {
  date: string;
  generated_at?: string;
  items: ItemInput[];
  also_notable?: string | string[];
  short_day?: boolean;
  note?: string;
};

export const CAVEAT_LABELS: Record<Caveat, string> = {
  unconfirmed: "Unconfirmed",
  "tiny-post": "Tiny post",
  "non-english": "Non-English",
};

const CAVEAT_SET = new Set<string>(CAVEATS);

export function isTopic(value: string): value is Topic {
  return value.length <= LIMITS.topic && TOPIC_RE.test(value);
}

export function isCaveat(value: string): value is Caveat {
  return CAVEAT_SET.has(value);
}
