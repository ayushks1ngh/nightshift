import { describe, expect, it } from "vitest";
import { assertNoUpstreamMention, mentionsOf, scrubUpstreamMentions, UPSTREAM_MENTIONS, upstreamIssueNumber } from "../src/github/mentions.js";

describe("assertNoUpstreamMention", () => {
  it.each([
    "Fixes psf/black#4177",
    "see https://github.com/psf/black/issues/4177",
    "see github.com/psf/black/pull/12 too",
    "PSF/Black#1",
    "GitHub.com/PSF/black/issues/9",
    "Fixes pypa/packaging#928",
    "see https://github.com/pypa/packaging/pull/931",
  ])("throws for %j", (text) => {
    expect(() => assertNoUpstreamMention(text, "a PR body")).toThrow(/refusing to send a PR body: it mentions the upstream project/);
  });

  it.each(["upstream issue 4177", "psf/black is the upstream project", "github.com/ayushks1ngh/black/pull/3", "github.com/ayushks1ngh/packaging/pull/1", ""])(
    "accepts %j",
    (text) => {
      expect(() => assertNoUpstreamMention(text)).not.toThrow();
    },
  );
});

describe("scrubUpstreamMentions", () => {
  it("turns upstream references into plain text that passes the check", () => {
    const text = scrubUpstreamMentions(
      "Like psf/black#12 and https://github.com/psf/black/issues/34 and github.com/psf/black/pull/56, thanks @ambv",
    );
    expect(text).toBe("Like upstream issue 12 and upstream issue 34 and upstream issue 56, thanks @\u200bambv");
    expect(() => assertNoUpstreamMention(text)).not.toThrow();
  });

  it("covers every known target's upstream, packaging's too", () => {
    expect(UPSTREAM_MENTIONS).toEqual([...mentionsOf("psf/black"), ...mentionsOf("pypa/packaging")]);
    const text = scrubUpstreamMentions("See pypa/packaging#928 and https://www.github.com/pypa/packaging/issues/931.");
    expect(text).toBe("See upstream issue 928 and upstream issue 931.");
    expect(() => assertNoUpstreamMention(text)).not.toThrow();
  });
});

describe("upstreamIssueNumber", () => {
  it("takes the number from the bug id", () => {
    expect(upstreamIssueNumber("black-5691")).toBe("5691");
  });
});
