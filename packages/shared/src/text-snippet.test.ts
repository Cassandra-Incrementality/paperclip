import { describe, expect, it } from "vitest";
import { truncateTextSnippet } from "./text-snippet.js";

const HIGH_SURROGATE_MIN = 0xd800;
const HIGH_SURROGATE_MAX = 0xdbff;

function endsWithLoneHighSurrogate(value: string) {
  if (value.length === 0) return false;
  const code = value.charCodeAt(value.length - 1);
  return code >= HIGH_SURROGATE_MIN && code <= HIGH_SURROGATE_MAX;
}

describe("truncateTextSnippet", () => {
  it("returns short text unchanged", () => {
    expect(truncateTextSnippet("hello", 120)).toBe("hello");
  });

  it("truncates plain text at the boundary", () => {
    const text = "x".repeat(200);
    expect(truncateTextSnippet(text, 120)).toBe("x".repeat(120));
  });

  it("backs off by one code unit instead of splitting a surrogate pair", () => {
    // PPC-8814: POST /issues/{id}/comments 500'd whenever the body's first 120
    // UTF-16 code units landed exactly between the two halves of the pointing-hand
    // emoji (U+1F449) the output contract mandates in the "Needs you" line.
    const text = `${"x".repeat(119)}\u{1F449}tail`;
    const snippet = truncateTextSnippet(text, 120);
    expect(snippet).toBe("x".repeat(119));
    expect(endsWithLoneHighSurrogate(snippet)).toBe(false);
  });

  it("keeps the full character when the pair lands just before the boundary", () => {
    const text = `${"x".repeat(118)}\u{1F449}tail`;
    const snippet = truncateTextSnippet(text, 120);
    expect(snippet).toBe(`${"x".repeat(118)}\u{1F449}`);
    expect(endsWithLoneHighSurrogate(snippet)).toBe(false);
  });

  it("cuts cleanly when the pair lands entirely after the boundary", () => {
    const text = `${"x".repeat(120)}\u{1F449}tail`;
    const snippet = truncateTextSnippet(text, 120);
    expect(snippet).toBe("x".repeat(120));
    expect(endsWithLoneHighSurrogate(snippet)).toBe(false);
  });
});
