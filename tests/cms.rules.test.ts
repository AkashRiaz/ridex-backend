import { describe, expect, it } from "vitest";
import { ContentStatus } from "../src/generated/prisma/enums";
import {
  buildExcerpt,
  computeReadingMinutes,
  isPostPublic,
  normalizeTags,
  resolvePublishedAt,
  stripMarkdown,
} from "../src/app/module/blog/blog.utils";
import { CreateBlogPostZodSchema } from "../src/app/module/blog/blog.validation";
import {
  isHttpsUrl,
  isInSchedule,
  isSafeLinkUrl,
  readSectionQuery,
  toSectionSearchParams,
} from "../src/app/module/cms/cms.utils";
import {
  CreateBannerZodSchema,
  CreateCmsPageZodSchema,
  CreateHomeSectionZodSchema,
  HomeSectionQueryZodSchema,
} from "../src/app/module/cms/cms.validation";
import {
  countSitemapPages,
  isSitemapType,
  parseSitemapPage,
} from "../src/app/module/seo/seo.utils";

const LISTING_ID = "6c2f7c3e-6a43-4a64-9a2b-5d7c1b6e9f01";

// ============================================
// Links
// ============================================

describe("CMS link safety", () => {
  it("accepts site paths and https URLs", () => {
    for (const url of [
      "/listings",
      "/listings?brand=yamaha&maxPrice=200000",
      "/blog/used-bike-inspection-checklist",
      "https://example.com/offer",
    ]) {
      expect(isSafeLinkUrl(url)).toBe(true);
    }
  });

  it("rejects scripts, data, http and protocol-relative links", () => {
    for (const url of [
      "javascript:alert(1)",
      " JavaScript:alert(1)",
      "data:text/html,<script>",
      "http://example.com",
      "//evil.example",
      "/\\evil.example",
      "listings",
      "",
    ]) {
      expect(isSafeLinkUrl(url)).toBe(false);
    }
  });

  it("only allows https for pasted image URLs", () => {
    expect(isHttpsUrl("https://res.cloudinary.com/x.png")).toBe(true);
    expect(isHttpsUrl("http://res.cloudinary.com/x.png")).toBe(false);
    expect(isHttpsUrl("/images/x.png")).toBe(false);
  });
});

// ============================================
// Schedule windows
// ============================================

describe("CMS schedule", () => {
  const now = new Date("2026-12-04T12:00:00Z");

  it("treats missing dates as open-ended", () => {
    expect(isInSchedule({ startsAt: null, endsAt: null }, now)).toBe(true);
  });

  it("starts inclusive and ends exclusive", () => {
    expect(isInSchedule({ startsAt: now, endsAt: null }, now)).toBe(true);
    expect(isInSchedule({ startsAt: null, endsAt: now }, now)).toBe(false);
    expect(
      isInSchedule(
        { startsAt: new Date("2026-12-05T00:00:00Z"), endsAt: null },
        now,
      ),
    ).toBe(false);
  });
});

// ============================================
// Validation
// ============================================

describe("banner validation", () => {
  const base = { title: "Find your next ride" };

  it("needs label and link together", () => {
    expect(
      CreateBannerZodSchema.safeParse({ ...base, ctaLabel: "Browse" }).success,
    ).toBe(false);
    expect(
      CreateBannerZodSchema.safeParse({ ...base, ctaUrl: "/listings" }).success,
    ).toBe(false);
    expect(
      CreateBannerZodSchema.safeParse({
        ...base,
        ctaLabel: "Browse",
        ctaUrl: "/listings",
      }).success,
    ).toBe(true);
  });

  it("refuses unsafe links and inverted schedules", () => {
    expect(
      CreateBannerZodSchema.safeParse({
        ...base,
        ctaLabel: "Win",
        ctaUrl: "javascript:alert(1)",
      }).success,
    ).toBe(false);
    expect(
      CreateBannerZodSchema.safeParse({
        ...base,
        startsAt: "2026-12-10",
        endsAt: "2026-12-01",
      }).success,
    ).toBe(false);
  });

  it("parses dates sent as strings in multipart JSON", () => {
    const result = CreateBannerZodSchema.parse({
      ...base,
      startsAt: "2026-12-10T00:00:00Z",
    });
    expect(result.startsAt).toBeInstanceOf(Date);
    expect(result.placement).toBe("HOME_TOP");
  });
});

describe("home section validation", () => {
  it("needs listings for MANUAL and a query for QUERY", () => {
    expect(
      CreateHomeSectionZodSchema.safeParse({ title: "Picks", type: "MANUAL" })
        .success,
    ).toBe(false);
    expect(
      CreateHomeSectionZodSchema.safeParse({
        title: "Picks",
        type: "MANUAL",
        listingIds: [LISTING_ID, LISTING_ID],
      }).data?.listingIds,
    ).toEqual([LISTING_ID]);
    expect(
      CreateHomeSectionZodSchema.safeParse({ title: "Cheap", type: "QUERY" })
        .success,
    ).toBe(false);
    expect(
      CreateHomeSectionZodSchema.safeParse({
        title: "Cheap",
        type: "QUERY",
        query: { maxPrice: 200000 },
      }).success,
    ).toBe(true);
  });

  it("keeps the item limit between 4 and 12", () => {
    for (const itemLimit of [3, 13]) {
      expect(
        CreateHomeSectionZodSchema.safeParse({
          title: "Cheap",
          type: "QUERY",
          query: { maxPrice: 1 },
          itemLimit,
        }).success,
      ).toBe(false);
    }
  });

  it("stores only known filters", () => {
    expect(
      HomeSectionQueryZodSchema.safeParse({ lat: 23.8, lng: 90.4 }).success,
    ).toBe(false);
    expect(
      HomeSectionQueryZodSchema.safeParse({ condition: "NEW,USED" }).success,
    ).toBe(true);
    expect(
      HomeSectionQueryZodSchema.safeParse({ condition: "MINT" }).success,
    ).toBe(false);
  });

  it("turns a saved query into search params", () => {
    expect(
      toSectionSearchParams(
        { maxPrice: 200000, brand: "", sortBy: "newest" },
        8,
      ),
    ).toEqual({ page: "1", limit: "8", maxPrice: "200000", sortBy: "newest" });
    expect(readSectionQuery(null)).toBeNull();
    expect(readSectionQuery([1, 2])).toBeNull();
    expect(readSectionQuery({ maxPrice: 1 })).toEqual({ maxPrice: 1 });
  });
});

describe("page validation", () => {
  it("normalises slugs and caps SEO fields", () => {
    expect(
      CreateCmsPageZodSchema.parse({ title: "About", slug: "About-Us" }).slug,
    ).toBe("about-us");
    expect(
      CreateCmsPageZodSchema.safeParse({ title: "About", slug: "about us" })
        .success,
    ).toBe(false);
    expect(
      CreateCmsPageZodSchema.safeParse({
        title: "About",
        metaDescription: "x".repeat(171),
      }).success,
    ).toBe(false);
    expect(
      CreateCmsPageZodSchema.safeParse({
        title: "About",
        ogImageUrl: "http://x.test/a.png",
      }).success,
    ).toBe(false);
  });
});

// ============================================
// Blog
// ============================================

describe("blog text helpers", () => {
  const markdown = `# Heading

Some **bold** and _italic_ text with a [link](https://example.com).

![photo](https://example.com/a.jpg)

\`\`\`
code block
\`\`\`

- item one
- item two`;

  it("strips markdown to plain text", () => {
    expect(stripMarkdown(markdown)).toBe(
      "Heading Some bold and italic text with a link. item one item two",
    );
  });

  it("computes reading time (200 wpm, at least 1)", () => {
    expect(computeReadingMinutes("")).toBe(1);
    expect(computeReadingMinutes("word ".repeat(1000))).toBe(5);
  });

  it("cuts excerpts at a word boundary", () => {
    const excerpt = buildExcerpt("word ".repeat(100), 50);
    expect(excerpt.endsWith("…")).toBe(true);
    expect(excerpt.length).toBeLessThanOrEqual(51);
    expect(buildExcerpt("Short text")).toBe("Short text");
  });

  it("normalises tags", () => {
    expect(
      normalizeTags(["  Riding Tips ", "riding-tips", "RIDING tips", "Safety"]),
    ).toEqual(["riding tips", "safety"]);
    expect(
      CreateBlogPostZodSchema.parse({ title: "T", tags: ["A", "a"] }).tags,
    ).toEqual(["a"]);
  });
});

describe("blog publishing", () => {
  const now = new Date("2026-12-04T12:00:00Z");
  const past = new Date("2026-12-01T00:00:00Z");
  const future = new Date("2026-12-07T00:00:00Z");

  it("is public only when published and due", () => {
    expect(
      isPostPublic({ status: ContentStatus.PUBLISHED, publishedAt: past }, now),
    ).toBe(true);
    expect(
      isPostPublic(
        { status: ContentStatus.PUBLISHED, publishedAt: future },
        now,
      ),
    ).toBe(false);
    expect(
      isPostPublic({ status: ContentStatus.DRAFT, publishedAt: past }, now),
    ).toBe(false);
    expect(
      isPostPublic({ status: ContentStatus.PUBLISHED, publishedAt: null }, now),
    ).toBe(false);
  });

  it("resolves the publish date", () => {
    // publishing without a date → now
    expect(
      resolvePublishedAt(ContentStatus.PUBLISHED, undefined, null, now),
    ).toEqual(now);
    // an explicit date wins (scheduling)
    expect(
      resolvePublishedAt(ContentStatus.PUBLISHED, future, null, now),
    ).toEqual(future);
    // re-saving a published post keeps its date
    expect(
      resolvePublishedAt(ContentStatus.PUBLISHED, undefined, past, now),
    ).toEqual(past);
    // drafts keep a planned date, or none
    expect(
      resolvePublishedAt(ContentStatus.DRAFT, undefined, null, now),
    ).toBeNull();
    expect(resolvePublishedAt(ContentStatus.DRAFT, future, null, now)).toEqual(
      future,
    );
    // clearing the date on a published post → now
    expect(
      resolvePublishedAt(ContentStatus.PUBLISHED, null, future, now),
    ).toEqual(now);
  });
});

// ============================================
// Sitemap
// ============================================

describe("sitemap helpers", () => {
  it("knows its types", () => {
    expect(isSitemapType("listings")).toBe(true);
    expect(isSitemapType("users")).toBe(false);
    expect(isSitemapType("constructor")).toBe(false);
  });

  it("parses pages and counts files", () => {
    expect(parseSitemapPage("3")).toBe(3);
    for (const value of [undefined, "0", "-1", "1.5", "abc"]) {
      expect(parseSitemapPage(value)).toBe(1);
    }
    expect(countSitemapPages(0)).toBe(0);
    expect(countSitemapPages(5000)).toBe(1);
    expect(countSitemapPages(5001)).toBe(2);
  });
});
