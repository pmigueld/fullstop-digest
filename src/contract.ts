// Runtime, schema generator and instructions all consume these constraints.
export const LIMITS = {
  items: 10, title: 200, summary: 1000, why: 280, author: 100, url: 2000,
  topic: 32, caveats: 3, caveatNote: 280, mentions: 20, mention: 280,
  note: 2000, instructions: 16000, topics: 12, topicLabel: 60,
} as const;
export const TOPIC_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;
export const SINGLE_LINE_RE = /^[^\r\n]+$/;
export const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export const HTTPS_RE = /^[Hh][Tt][Tt][Pp][Ss]:\/\/[^\s\\]+$/;
