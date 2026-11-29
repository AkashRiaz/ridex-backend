import { describe, expect, it } from "vitest";
import {
  audienceForRole,
  evaluatePlanShape,
  monthlyEquivalent,
  planPrice,
  yearlySavingPercent,
} from "../src/app/module/plan/plan.utils";
import { CreatePlanZodSchema } from "../src/app/module/plan/plan.validation";
import {
  addMonths,
  evaluateListingQuota,
  evaluatePlanChange,
  nextCreditReset,
  periodEnd,
  prorationCredit,
  purchasedPeriod,
  shouldSendRenewalReminder,
} from "../src/app/module/subscription/subscription.utils";
import { GrantSubscriptionZodSchema } from "../src/app/module/subscription/subscription.validation";

const PRO = "11111111-1111-4111-8111-111111111111";
const DEALER = "22222222-2222-4222-8222-222222222222";
const DAY_MS = 24 * 60 * 60 * 1000;

// ============================================
// Dates
// ============================================

describe("addMonths", () => {
  it("clamps to the last day of shorter months", () => {
    expect(addMonths(new Date("2026-01-31T10:00:00Z"), 1).toISOString()).toBe(
      "2026-02-28T10:00:00.000Z",
    );
    expect(addMonths(new Date("2028-01-31T10:00:00Z"), 1).toISOString()).toBe(
      "2028-02-29T10:00:00.000Z",
    );
  });

  it("adds 1 or 12 months by billing cycle", () => {
    const start = new Date("2026-11-26T00:00:00Z");

    expect(periodEnd(start, "MONTHLY").toISOString()).toBe(
      "2026-12-26T00:00:00.000Z",
    );
    expect(periodEnd(start, "YEARLY").toISOString()).toBe(
      "2027-11-26T00:00:00.000Z",
    );
  });

  it("refills credits on the same day each month", () => {
    const start = new Date("2026-01-15T00:00:00Z");

    expect(
      nextCreditReset(start, new Date("2026-03-20T00:00:00Z")).toISOString(),
    ).toBe("2026-04-15T00:00:00.000Z");
    expect(
      nextCreditReset(start, new Date("2026-01-16T00:00:00Z")).toISOString(),
    ).toBe("2026-02-15T00:00:00.000Z");
  });
});

// ============================================
// Plan changes and proration
// ============================================

describe("evaluatePlanChange", () => {
  const pro = { planId: PRO, monthlyPrice: 499 };
  const dealer = { planId: DEALER, monthlyPrice: 2499 };

  it("starts a new plan when nothing is running", () => {
    expect(
      evaluatePlanChange({ current: null, scheduled: null, target: pro }),
    ).toEqual({ allowed: true, kind: "new" });
  });

  it("renews the same plan and upgrades to a pricier one", () => {
    expect(
      evaluatePlanChange({ current: pro, scheduled: null, target: pro }),
    ).toEqual({ allowed: true, kind: "renewal" });
    expect(
      evaluatePlanChange({ current: pro, scheduled: null, target: dealer }),
    ).toEqual({ allowed: true, kind: "upgrade" });
  });

  it("schedules a cheaper plan for later", () => {
    expect(
      evaluatePlanChange({ current: dealer, scheduled: null, target: pro }),
    ).toEqual({ allowed: true, kind: "downgrade" });
  });

  it("blocks purchases while a downgrade waits", () => {
    const result = evaluatePlanChange({
      current: dealer,
      scheduled: {
        planName: "Pro",
        startsAt: new Date("2027-01-01T00:00:00Z"),
      },
      target: dealer,
    });

    expect(result.allowed).toBe(false);
  });

  it("compares yearly prices month for month", () => {
    expect(monthlyEquivalent(4990, "YEARLY")).toBe(415.83);
    expect(planPrice({ priceMonthly: 499, priceYearly: 4990 }, "YEARLY")).toBe(
      4990,
    );
    expect(yearlySavingPercent({ priceMonthly: 499, priceYearly: 4990 })).toBe(
      17,
    );
  });
});

describe("prorationCredit", () => {
  const start = new Date("2026-11-01T00:00:00Z");
  const end = new Date("2026-12-01T00:00:00Z");

  it("credits the unused share of what was paid", () => {
    // 20 of 30 days left
    expect(
      prorationCredit({
        pricePaid: 450,
        periodStart: start,
        periodEnd: end,
        now: new Date(start.getTime() + 10 * DAY_MS),
      }),
    ).toBe(300);
  });

  it("is zero for free grants and ended periods", () => {
    expect(
      prorationCredit({
        pricePaid: 0,
        periodStart: start,
        periodEnd: end,
        now: start,
      }),
    ).toBe(0);
    expect(
      prorationCredit({
        pricePaid: 450,
        periodStart: start,
        periodEnd: end,
        now: new Date(end.getTime() + DAY_MS),
      }),
    ).toBe(0);
  });
});

describe("purchasedPeriod", () => {
  const now = new Date("2026-11-26T00:00:00Z");
  const currentEnd = new Date("2026-12-10T00:00:00Z");

  it("adds a renewal after the current end", () => {
    expect(
      purchasedPeriod({ kind: "renewal", cycle: "MONTHLY", now, currentEnd }),
    ).toEqual({ start: currentEnd, end: new Date("2027-01-10T00:00:00Z") });
  });

  it("starts upgrades and new plans now", () => {
    expect(
      purchasedPeriod({ kind: "upgrade", cycle: "MONTHLY", now, currentEnd })
        .start,
    ).toEqual(now);
    expect(
      purchasedPeriod({ kind: "new", cycle: "YEARLY", now, currentEnd: null })
        .end,
    ).toEqual(new Date("2027-11-26T00:00:00Z"));
  });
});

// ============================================
// Limits and reminders
// ============================================

describe("evaluateListingQuota", () => {
  it("allows up to the plan limit", () => {
    expect(
      evaluateListingQuota({
        activeCount: 2,
        maxActiveListings: 3,
        planName: "Free",
      }),
    ).toEqual({ allowed: true });

    const blocked = evaluateListingQuota({
      activeCount: 3,
      maxActiveListings: 3,
      planName: "Free",
    });

    expect(blocked.allowed).toBe(false);
    expect(!blocked.allowed && blocked.reason).toContain("Free plan allows 3");
  });

  it("blocks grandfathered sellers already over the limit", () => {
    expect(
      evaluateListingQuota({
        activeCount: 9,
        maxActiveListings: 3,
        planName: "Free",
      }).allowed,
    ).toBe(false);
  });
});

describe("shouldSendRenewalReminder", () => {
  const periodEndAt = new Date("2026-12-01T00:00:00Z");
  const base = {
    periodEnd: periodEndAt,
    now: new Date(periodEndAt.getTime() - 2 * DAY_MS),
    reminderDays: 3,
    reminderSentAt: null,
    cancelAtPeriodEnd: false,
    hasScheduledNext: false,
  };

  it("reminds once inside the window", () => {
    expect(shouldSendRenewalReminder(base)).toBe(true);
    expect(
      shouldSendRenewalReminder({
        ...base,
        reminderSentAt: new Date(periodEndAt.getTime() - 2.5 * DAY_MS),
      }),
    ).toBe(false);
  });

  it("reminds again after a renewal moved the end", () => {
    expect(
      shouldSendRenewalReminder({
        ...base,
        reminderSentAt: new Date(periodEndAt.getTime() - 40 * DAY_MS),
      }),
    ).toBe(true);
  });

  it("stays quiet when not renewing, already switching, or too early", () => {
    expect(
      shouldSendRenewalReminder({ ...base, cancelAtPeriodEnd: true }),
    ).toBe(false);
    expect(shouldSendRenewalReminder({ ...base, hasScheduledNext: true })).toBe(
      false,
    );
    expect(
      shouldSendRenewalReminder({
        ...base,
        now: new Date(periodEndAt.getTime() - 10 * DAY_MS),
      }),
    ).toBe(false);
  });
});

// ============================================
// Plans
// ============================================

describe("plans", () => {
  it("maps roles to audiences (staff use the dealer's plan)", () => {
    expect(audienceForRole("SELLER")).toBe("SELLER");
    expect(audienceForRole("DEALER")).toBe("DEALER");
    expect(audienceForRole("DEALER_STAFF")).toBe("DEALER");
    expect(audienceForRole("BUYER")).toBeNull();
    expect(audienceForRole("ADMIN")).toBeNull();
  });

  it("keeps the default plan free and other plans priced", () => {
    const free = {
      isDefault: true,
      priceMonthly: 0,
      priceYearly: 0,
      featuredCredits: 0,
      topSearchCredits: 0,
    };

    expect(evaluatePlanShape(free).allowed).toBe(true);
    expect(evaluatePlanShape({ ...free, priceMonthly: 99 }).allowed).toBe(
      false,
    );
    expect(evaluatePlanShape({ ...free, featuredCredits: 1 }).allowed).toBe(
      false,
    );
    expect(evaluatePlanShape({ ...free, isDefault: false }).allowed).toBe(
      false,
    );
    expect(
      evaluatePlanShape({ ...free, isDefault: false, priceYearly: 4990 })
        .allowed,
    ).toBe(true);
  });

  it("validates plan codes and grants", () => {
    expect(
      CreatePlanZodSchema.safeParse({
        code: "pro_plus",
        name: "Pro Plus",
        audience: "SELLER",
        priceMonthly: 799,
        priceYearly: 0,
        maxActiveListings: 30,
      }).data?.code,
    ).toBe("PRO_PLUS");

    expect(
      CreatePlanZodSchema.safeParse({
        code: "1BAD",
        name: "Bad",
        audience: "SELLER",
        priceMonthly: 1,
        priceYearly: 1,
        maxActiveListings: 1,
      }).success,
    ).toBe(false);

    expect(
      GrantSubscriptionZodSchema.safeParse({
        userId: PRO,
        planId: DEALER,
        days: 400,
        reason: "Partner",
      }).success,
    ).toBe(false);
  });
});
