import { describe, expect, it } from "vitest";
import { linkHandleOf, postIdOf } from "../src/post";

describe("post links", () => {
  it("finds the same ID in every spelling of a link", () => {
    for (const url of [
      "https://x.com/alice/status/55",
      "https://twitter.com/alice/status/55",
      "https://www.x.com/alice/status/55/",
      "https://x.com/ALICE/status/55?s=20",
      "https://x.com/alice/status/55/?s=20&t=abc",
      "https://x.com/i/status/55",
    ]) {
      expect(postIdOf(url)).toBe("55");
    }
  });

  it("returns null for anything that is not a post link", () => {
    for (const url of ["", "https://x.com/alice", "https://evil.test/a/status/55", "http://x.com/a/status/55"]) {
      expect(postIdOf(url)).toBeNull();
      expect(linkHandleOf(url)).toBeNull();
    }
  });

  it("names the account in the link, except for the generic form", () => {
    expect(linkHandleOf("https://x.com/Alice_1/status/55?s=20")).toBe("Alice_1");
    expect(linkHandleOf("https://x.com/i/status/55")).toBeNull();
  });
});
