// Line and paragraph separators, vertical tab, form feed and NEL become a plain space.
const AS_SPACE_RE = /[\u000B\u000C\u0085\u2028\u2029]/g;

// Control characters, zero-width characters, bidi overrides and isolates are removed.
// Tab, newline and carriage return stay. So do U+200C to U+200F: Persian and Arabic text
// needs the joiners and direction marks, and family emoji need ZWJ.
const DROP_RE =
  /[\u0000-\u0008\u000E-\u001F\u007F-\u0084\u0086-\u009F\u200B\u2060\uFEFF\u202A-\u202E\u2066-\u2069]/g;

export function cleanText(value: string): string {
  return value.replace(AS_SPACE_RE, " ").replace(DROP_RE, "");
}
