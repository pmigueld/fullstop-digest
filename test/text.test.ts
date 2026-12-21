import { describe, expect, it } from "vitest";
import { cleanText } from "../src/text";

describe("cleanText", () => {
  it("returns the empty string unchanged", () => {
    expect(cleanText("")).toBe("");
  });

  it("deletes control characters, zero-width characters, BOM, bidi overrides and isolates", () => {
    const hidden = [
      "\u0000",
      "\u0001",
      "\u0008",
      "\u000E",
      "\u001F",
      "\u007F",
      "\u0080",
      "\u009F",
      "\u200B",
      "\u2060",
      "\uFEFF",
      "\u202A",
      "\u202E",
      "\u2066",
      "\u2069",
    ];
    for (const char of hidden) {
      expect(cleanText(`a${char}b`), JSON.stringify(char)).toBe("ab");
    }
  });

  it("replaces VT, FF, NEL, LS and PS with a space", () => {
    const spaces = ["\u000B", "\u000C", "\u0085", "\u2028", "\u2029"];
    for (const char of spaces) {
      expect(cleanText(`a${char}b`), JSON.stringify(char)).toBe("a b");
    }
  });

  it("keeps tab, newline and carriage return", () => {
    expect(cleanText("a\tb\nc\rd")).toBe("a\tb\nc\rd");
  });

  it("keeps U+200C to U+200F", () => {
    expect(cleanText("a\u200Cb\u200Dc\u200Ed\u200Fe")).toBe("a\u200Cb\u200Dc\u200Ed\u200Fe");
  });

  it("keeps a family emoji with ZWJ unchanged", () => {
    const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";
    expect(cleanText(family)).toBe(family);
  });

  it("keeps a Persian word with ZWNJ unchanged", () => {
    // Persian "mi-khaham" with a ZWNJ, written as escapes so the ZWNJ is visible in the source.
    const persian = "\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645";
    expect(cleanText(persian)).toBe(persian);
  });

  it("keeps normal Arabic unchanged", () => {
    expect(cleanText("مرحبا بالعالم")).toBe("مرحبا بالعالم");
  });

  it("keeps normal Japanese unchanged", () => {
    expect(cleanText("こんにちは、世界")).toBe("こんにちは、世界");
  });

  it("keeps ordinary ASCII and punctuation unchanged", () => {
    const plain = "Hello, world! (1 + 2 = 3) \"quoted\" 'single' — dash";
    expect(cleanText(plain)).toBe(plain);
  });

  it("does not trim; trimming is the caller's job", () => {
    expect(cleanText("  x  ")).toBe("  x  ");
  });
});
