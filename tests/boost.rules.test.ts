import { describe, expect, it } from "vitest";
import {
  boostWindowField,
  evaluateBoostRequest,
  isBoostedAt,
  mergeFeaturedIds,
  planBoostWindow,
  shuffle,
  unusedBoostMs,
} from "../src/app/module/boost/boost.utils";
import {
  ApplyBoostCreditZodSchema,
  CreateBoostPackageZodSchema,
} from "../src/app/module/boost/boost.validation";

const SELLER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const DAY_MS = 24 * 60 * 60 * 1000;
const now = new Date("2026-11-26T12:00:00Z");

describe("planBoostWindow", () => {
  it("starts now when nothing of the type is running", () => {
    expect(planBoostWindow({ currentEnd: null, now, days: 7 })).toEqual({
      startsAt: now,
      endsAt: new Date(now.getTime() + 7 * DAY_MS),
    });
  });

  it("queues after the running boost so no paid time overlaps", () => {
    const currentEnd = new Date(now.getTime() + 3 * DAY_MS);

    expect(planBoostWindow({ currentEnd, now, days: 7 })).toEqual({
      startsAt: currentEnd,
      endsAt: new Date(currentEnd.getTime() + 7 * DAY_MS),
    });
  });

  it("ignores a window that already ended", () => {
    const ended = new Date(now.getTime() - DAY_MS);

    expect(
      planBoostWindow({ currentEnd: ended, now, days: 1 }).startsAt,
    ).toEqual(now);
  });
});

describe("evaluateBoostRequest", () => {
  const live = {
    sellerId: SELLER,
    status: "APPROVED" as const,
    isDeleted: false,
  };
  const base = {
    listing: live,
    actingSellerId: SELLER,
    endsAt: new Date(now.getTime() + 7 * DAY_MS),
    now,
    maxDaysAhead: 90,
  };

  it("allows the owner to boost a live listing", () => {
    expect(evaluateBoostRequest(base)).toEqual({ allowed: true });
  });

  it("refuses other sellers, drafts and deleted listings", () => {
    expect(
      evaluateBoostRequest({ ...base, actingSellerId: OTHER }),
    ).toMatchObject({
      code: "NOT_OWNER",
    });
    expect(
      evaluateBoostRequest({
        ...base,
        listing: { ...live, status: "PENDING" },
      }),
    ).toMatchObject({ code: "NOT_LIVE" });
    expect(
      evaluateBoostRequest({ ...base, listing: { ...live, isDeleted: true } }),
    ).toMatchObject({ code: "LISTING_NOT_FOUND" });
    expect(evaluateBoostRequest({ ...base, listing: null })).toMatchObject({
      code: "LISTING_NOT_FOUND",
    });
  });

  it("caps how far ahead boosts can be queued", () => {
    expect(
      evaluateBoostRequest({
        ...base,
        endsAt: new Date(now.getTime() + 91 * DAY_MS),
      }),
    ).toMatchObject({ code: "TOO_FAR_AHEAD" });
  });
});

describe("cancelling a boost", () => {
  it("frees only the unused time", () => {
    const running = {
      startsAt: new Date(now.getTime() - 2 * DAY_MS),
      endsAt: new Date(now.getTime() + 5 * DAY_MS),
    };
    const queued = {
      startsAt: new Date(now.getTime() + 5 * DAY_MS),
      endsAt: new Date(now.getTime() + 12 * DAY_MS),
    };
    const ended = {
      startsAt: new Date(now.getTime() - 9 * DAY_MS),
      endsAt: new Date(now.getTime() - 2 * DAY_MS),
    };

    expect(unusedBoostMs(running, now)).toBe(5 * DAY_MS);
    expect(unusedBoostMs(queued, now)).toBe(7 * DAY_MS);
    expect(unusedBoostMs(ended, now)).toBe(0);
  });
});

describe("featured row and windows", () => {
  it("puts paid listings first without duplicates", () => {
    expect(mergeFeaturedIds(["b", "a"], ["a", "c", "d"], 3)).toEqual([
      "b",
      "a",
      "c",
    ]);
    expect(mergeFeaturedIds([], ["a", "b"], 5)).toEqual(["a", "b"]);
  });

  it("shuffles without losing or adding items", () => {
    const items = ["a", "b", "c", "d"];
    const result = shuffle(items, () => 0);

    expect([...result].sort()).toEqual(items);
    expect(items).toEqual(["a", "b", "c", "d"]);
  });

  it("is boosted only while the window is in the future", () => {
    expect(isBoostedAt(new Date(now.getTime() + 1000), now)).toBe(true);
    expect(isBoostedAt(new Date(now.getTime() - 1000), now)).toBe(false);
    expect(isBoostedAt(null, now)).toBe(false);
    expect(boostWindowField("FEATURED")).toBe("featuredUntil");
    expect(boostWindowField("TOP_SEARCH")).toBe("topSearchUntil");
  });
});

describe("boost validation", () => {
  it("checks packages and credit requests", () => {
    expect(
      CreateBoostPackageZodSchema.safeParse({
        name: "Featured, 7 days",
        type: "FEATURED",
        durationDays: 7,
        price: 299,
      }).success,
    ).toBe(true);

    expect(
      CreateBoostPackageZodSchema.safeParse({
        name: "Too long",
        type: "FEATURED",
        durationDays: 120,
        price: 299,
      }).success,
    ).toBe(false);

    expect(
      ApplyBoostCreditZodSchema.safeParse({ listingId: SELLER, type: "BUMP" })
        .success,
    ).toBe(false);
  });
});
