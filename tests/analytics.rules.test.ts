import { beforeAll, describe, expect, it, vi } from "vitest";
import { Role } from "../src/generated/prisma/enums";
import {
  BRAND_SORT_EXPRESSIONS,
  LISTING_SORT_EXPRESSIONS,
  buildFunnel,
  buildRates,
  canViewListingAnalytics,
  compareTotals,
  fillSeries,
  isStatField,
  listBucketKeys,
  parseAnalyticsRange,
  resolveSort,
  shiftMonthKey,
  sumStatRows,
} from "../src/app/module/analytics/analytics.utils";

// the handlers must only call recordListingStat; no database in these tests
const recordListingStat = vi.fn(async () => undefined);
vi.mock("../src/app/module/analytics/analytics.service", () => ({
  AnalyticsService: { recordListingStat },
}));

const { appEvents } = await import("../src/app/events/appEvents");
const { registerAnalyticsHandlers } = await import(
  "../src/app/events/analyticsHandlers"
);

const DHAKA = "Asia/Dhaka";

const totals = (
  values: Partial<{
    views: number;
    saves: number;
    chats: number;
    offers: number;
    testRides: number;
    sold: number;
  }>,
) => ({
  views: 0,
  saves: 0,
  chats: 0,
  offers: 0,
  testRides: 0,
  sold: 0,
  ...values,
});

// ============================================
// Ranges
// ============================================

describe("analytics ranges", () => {
  // 2026-11-30 20:30 UTC is already 2026-12-01 02:30 in Dhaka (UTC+6)
  const now = new Date("2026-11-30T20:30:00Z");

  it("uses daily buckets for 7d/30d/90d, ending on the local today", () => {
    const range = parseAnalyticsRange("7d", now, DHAKA);

    expect(range.bucket).toBe("day");
    expect(range.fromKey).toBe("2026-11-25");
    expect(range.toKey).toBe("2026-12-01");
    expect(range.from.toISOString()).toBe("2026-11-24T18:00:00.000Z");
    // previous period: the 7 days before
    expect(range.previousFromKey).toBe("2026-11-18");
    expect(range.previousFrom.toISOString()).toBe("2026-11-17T18:00:00.000Z");
    expect(listBucketKeys(range)).toHaveLength(7);
    expect(listBucketKeys(range).at(-1)).toBe("2026-12-01");
  });

  it("uses 12 monthly buckets for 12m, starting on the 1st", () => {
    const range = parseAnalyticsRange("12m", now, DHAKA);

    expect(range.bucket).toBe("month");
    expect(range.fromKey).toBe("2026-01-01");
    expect(range.previousFromKey).toBe("2025-01-01");
    expect(range.from.toISOString()).toBe("2025-12-31T18:00:00.000Z");

    const keys = listBucketKeys(range);
    expect(keys).toHaveLength(12);
    expect(keys[0]).toBe("2026-01");
    expect(keys.at(-1)).toBe("2026-12");
  });

  it("falls back to 30 days for unknown values", () => {
    for (const value of [undefined, "", "1y", ["12m"], 12, "constructor"]) {
      const range = parseAnalyticsRange(value, now, DHAKA);
      expect(range.key).toBe("30d");
      expect(listBucketKeys(range)).toHaveLength(30);
    }
  });

  it("shifts month keys across years", () => {
    expect(shiftMonthKey("2026-12", -11)).toBe("2026-01");
    expect(shiftMonthKey("2026-01", -1)).toBe("2025-12");
    expect(shiftMonthKey("2025-11", 2)).toBe("2026-01");
    expect(shiftMonthKey("2026-03", -27)).toBe("2023-12");
  });
});

// ============================================
// Series and totals
// ============================================

describe("analytics series", () => {
  const range = parseAnalyticsRange(
    "7d",
    new Date("2026-12-04T06:00:00Z"),
    DHAKA,
  );

  it("fills every bucket and merges several row sets", () => {
    const viewRows = [
      { day: "2026-11-28", views: 4 },
      { day: "2026-12-04", views: 9, ignored: 100 },
    ];
    const soldRows = [{ day: "2026-12-04", sold: 1 }];
    const series = fillSeries(
      range,
      ["views", "sold"] as const,
      viewRows,
      soldRows,
    );

    expect(series).toHaveLength(7);
    expect(series[0]).toEqual({ date: "2026-11-28", views: 4, sold: 0 });
    expect(series[1]).toEqual({ date: "2026-11-29", views: 0, sold: 0 });
    expect(series.at(-1)).toEqual({ date: "2026-12-04", views: 9, sold: 1 });
  });

  it("drops rows outside the range", () => {
    const rows = [{ day: "2026-10-01", views: 50 }];
    const series = fillSeries(range, ["views"] as const, rows);
    expect(series.every((point) => point.views === 0)).toBe(true);
  });

  it("sums stat rows, treating missing columns as 0", () => {
    expect(
      sumStatRows([
        { views: 3, saves: 1 },
        { views: 2, chats: 1, testRides: 1 },
      ]),
    ).toEqual({ views: 5, saves: 1, chats: 1, offers: 0, testRides: 1 });
  });

  it("compares with the previous period (null when it was 0)", () => {
    const changes = compareTotals(
      totals({ views: 150, chats: 3 }),
      totals({ views: 100, chats: 0 }),
    );
    expect(changes.views).toBe(50);
    expect(changes.chats).toBeNull();
  });
});

// ============================================
// Funnel and rates
// ============================================

describe("analytics funnel", () => {
  it("builds the five steps with step and overall rates", () => {
    const funnel = buildFunnel(
      totals({
        views: 1000,
        saves: 100,
        chats: 40,
        offers: 6,
        testRides: 4,
        sold: 2,
      }),
    );

    expect(funnel.map((step) => step.key)).toEqual([
      "views",
      "saves",
      "chats",
      "intent",
      "sold",
    ]);
    expect(funnel[0]).toMatchObject({ fromPrevious: null, fromStart: 100 });
    expect(funnel[1]).toMatchObject({ count: 100, fromPrevious: 10 });
    expect(funnel[3]).toMatchObject({ count: 10, fromPrevious: 25 });
    expect(funnel[4]).toMatchObject({ fromPrevious: 20, fromStart: 0.2 });
  });

  it("never divides by zero and caps rates at 100%", () => {
    const empty = buildFunnel(totals({}));
    expect(empty.every((step) => step.fromStart <= 100)).toBe(true);
    expect(empty[1].fromPrevious).toBe(0);

    // event counts: more chats than saves is possible
    const funnel = buildFunnel(totals({ views: 10, saves: 1, chats: 5 }));
    expect(funnel[2].fromPrevious).toBe(100);
  });

  it("computes the conversion rates", () => {
    expect(
      buildRates(
        totals({
          views: 200,
          saves: 10,
          chats: 20,
          offers: 3,
          testRides: 2,
          sold: 1,
        }),
      ),
    ).toEqual({ saveRate: 5, chatRate: 10, intentRate: 25, closeRate: 5 });
    expect(buildRates(totals({}))).toEqual({
      saveRate: 0,
      chatRate: 0,
      intentRate: 0,
      closeRate: 0,
    });
  });
});

// ============================================
// Sorting and access
// ============================================

describe("analytics sorting", () => {
  it("uses only whitelisted ORDER BY expressions", () => {
    const sort = resolveSort(
      LISTING_SORT_EXPRESSIONS,
      'views"; DROP TABLE listings; --',
      "asc",
      "views",
    );

    expect(sort.key).toBe("views");
    expect(sort.sql).toBe("COALESCE(st.views, 0) ASC NULLS LAST");
  });

  it("defaults to DESC and accepts known keys", () => {
    const sort = resolveSort(
      BRAND_SORT_EXPRESSIONS,
      "medianPrice",
      undefined,
      "views",
    );
    expect(sort).toMatchObject({ key: "medianPrice", direction: "DESC" });
  });

  it("does not treat inherited properties as sort keys", () => {
    for (const key of ["toString", "constructor", "__proto__"]) {
      expect(
        resolveSort(LISTING_SORT_EXPRESSIONS, key, "asc", "views").key,
      ).toBe("views");
    }
  });

  it("knows the stat fields", () => {
    expect(isStatField("views")).toBe(true);
    expect(isStatField("testRides")).toBe(true);
    expect(isStatField("sold")).toBe(false);
    expect(isStatField("views; --")).toBe(false);
  });
});

describe("listing analytics access", () => {
  it("lets admins open any listing", () => {
    expect(canViewListingAnalytics(Role.SUPER_ADMIN, "seller-1", null)).toBe(
      true,
    );
    expect(canViewListingAnalytics(Role.ADMIN, "seller-1", null)).toBe(true);
  });

  it("lets sellers, dealers and managers open only their own listings", () => {
    expect(canViewListingAnalytics(Role.SELLER, "seller-1", "seller-1")).toBe(
      true,
    );
    // a manager acts for the dealer owner
    expect(
      canViewListingAnalytics(Role.DEALER_STAFF, "dealer-1", "dealer-1"),
    ).toBe(true);
    expect(canViewListingAnalytics(Role.SELLER, "seller-1", "seller-2")).toBe(
      false,
    );
    expect(canViewListingAnalytics(Role.DEALER, "seller-1", "dealer-1")).toBe(
      false,
    );
  });

  it("never lets a non-admin through without an acting seller", () => {
    expect(canViewListingAnalytics(Role.MODERATOR, "seller-1", null)).toBe(
      false,
    );
    expect(canViewListingAnalytics(Role.BUYER, "seller-1", null)).toBe(false);
  });
});

// ============================================
// Event handlers → daily stats
// ============================================

describe("analytics event handlers", () => {
  beforeAll(() => registerAnalyticsHandlers());

  const flush = () => new Promise((resolve) => setImmediate(resolve));

  it("counts one stat per engagement event", async () => {
    recordListingStat.mockClear();

    appEvents.emit("listing.viewed", { listingId: "l1", sellerId: "s1" });
    appEvents.emit("wishlist.added", {
      listingId: "l1",
      sellerId: "s1",
      userId: "u1",
    });
    appEvents.emit("conversation.started", {
      conversationId: "c1",
      listingId: "l2",
      buyerId: "u1",
      sellerId: "s1",
    });
    await flush();

    expect(recordListingStat.mock.calls).toEqual([
      ["l1", "views"],
      ["l1", "saves"],
      ["l2", "chats"],
    ]);
  });

  it("never throws into the emitter when recording fails", async () => {
    recordListingStat.mockClear();
    recordListingStat.mockRejectedValueOnce(new Error("db down"));
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    expect(() =>
      appEvents.emit("listing.viewed", { listingId: "l1", sellerId: "s1" }),
    ).not.toThrow();
    await flush();

    expect(recordListingStat).toHaveBeenCalledTimes(1);
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });
});
