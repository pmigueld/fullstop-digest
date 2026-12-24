// Line and paragraph separators, vertical tab, form feed and NEL become a plain space.
const AS_SPACE_RE = /[\u000B\u000C\u0085\u2028\u2029]/g;

// The flags of England, Scotland and Wales are a black flag followed by invisible tag characters.
const FLAG = "\\u{1F3F4}\\u{E0067}\\u{E0062}(?:\\u{E0065}\\u{E006E}\\u{E0067}|\\u{E0073}\\u{E0063}\\u{E0074}|\\u{E0077}\\u{E006C}\\u{E0073})\\u{E007F}";

// Characters that a reader cannot see but an assistant can. Removed:
// - control characters, zero-width space, word joiner, BOM, bidi overrides and isolates
// - soft hyphen, combining grapheme joiner, invisible math operators, deprecated format characters
// - blank Hangul and Khmer letters, interlinear annotation, shorthand and music format characters
// - variation selectors other than U+FE0E and U+FE0F, and tag characters outside the flags above
// These stay because real text needs them: tab, newline and carriage return; U+200C to U+200F and
// U+061C (joiners and direction marks for Persian, Arabic and emoji); U+FE0E and U+FE0F (emoji);
// U+180B to U+180F (Mongolian).
const DROP =
  "[\\u0000-\\u0008\\u000E-\\u001F\\u007F-\\u0084\\u0086-\\u009F\\u00AD\\u034F\\u115F\\u1160\\u17B4\\u17B5" +
  "\\u200B\\u202A-\\u202E\\u2060-\\u206F\\u3164\\uFE00-\\uFE0D\\uFEFF\\uFFA0\\uFFF0-\\uFFFB" +
  "\\u{1BCA0}-\\u{1BCA3}\\u{1D173}-\\u{1D17A}\\u{E0000}-\\u{E0FFF}]";

const FLAG_OR_DROP_RE = new RegExp(`(${FLAG})|${DROP}`, "gu");

export function cleanText(value: string): string {
  return value.replace(AS_SPACE_RE, " ").replace(FLAG_OR_DROP_RE, "$1");
}
