import { describe, expect, it } from "vitest";
import {
  canonicalUrlKey,
  cleanTrackingUrl,
  isAllowedBookmarkUrl,
} from "../../src/bookmarks/url-clean";

describe("URL tracking parameter cleanup and fuzzy matching", () => {
  it("strips tracking parameters while preserving content params and hash", () => {
    const res = cleanTrackingUrl(
      "https://example.com/watch?v=abc123&utm_source=twitter&utm_medium=social&fbclid=xyz#t=42",
    );
    expect(res.cleaned).toBe("https://example.com/watch?v=abc123#t=42");
    expect(res.removedParams).toEqual(["utm_source", "utm_medium", "fbclid"]);
  });

  it("strips Chinese platform tracking parameters such as spm and vd_source", () => {
    const res = cleanTrackingUrl(
      "https://www.bilibili.com/video/BV1xx411c7mD?spm_id_from=333.1007&vd_source=deadbeef&p=2",
    );
    expect(res.cleaned).toBe("https://www.bilibili.com/video/BV1xx411c7mD?p=2");
    expect(res.removedParams).toEqual(["spm_id_from", "vd_source"]);
  });

  it("leaves clean URLs and non-HTTP URLs untouched", () => {
    expect(cleanTrackingUrl("https://docs.example.com/guide?tab=api")).toEqual({
      cleaned: "https://docs.example.com/guide?tab=api",
      removedParams: [],
    });
    expect(cleanTrackingUrl("chrome://extensions/?utm_source=x")).toEqual({
      cleaned: "chrome://extensions/?utm_source=x",
      removedParams: [],
    });
  });

  it("normalizes canonical URL keys for fuzzy duplicate detection", () => {
    const a = canonicalUrlKey(
      "https://Example.COM:443/article/intro/?utm_source=hn&b=2&a=1#comments",
    );
    const b = canonicalUrlKey(
      "https://example.com/article/intro?a=1&b=2&fbclid=999",
    );
    expect(a).toBe("https://example.com/article/intro?a=1&b=2");
    expect(a).toBe(b);
    expect(canonicalUrlKey("chrome://settings")).toBe("");
  });

  it("allows only exact page URL or its cleaned tracking variant", () => {
    const pageUrl =
      "https://example.com/post?id=7&utm_source=mail&utm_campaign=launch";
    expect(isAllowedBookmarkUrl(pageUrl, pageUrl)).toBe(true);
    expect(isAllowedBookmarkUrl("https://example.com/post?id=7", pageUrl)).toBe(
      true,
    );
    expect(
      isAllowedBookmarkUrl("https://evil.example/post?id=7", pageUrl),
    ).toBe(false);
    expect(isAllowedBookmarkUrl("https://example.com/post?id=8", pageUrl)).toBe(
      false,
    );
  });
});
