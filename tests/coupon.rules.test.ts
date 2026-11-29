import { describe, expect, it } from "vitest";
import {
  TCouponRule,
  calculateCouponDiscount,
  evaluateCouponUse,
  generateCouponCode,
  normalizeCouponCode,
} from "../src/app/module/coupon/coupon.utils";
import {
  CreateCouponZodSchema,
  ValidateCouponZodSchema,
} from "../src/app/module/coupon/coupon.validation";

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const PLAN = "33333333-3333-4333-8333-333333333333";
const now = new Date("2026-11-26T12:00:00Z");

const coupon: TCouponRule = {
  isActive: true,
  startsAt: null,
  endsAt: null,
  maxRedemptions: null,
  redemptionsCount: 0,
  perUserLimit: 1,
  appliesTo: "ALL",
  planIds: [],
  minAmount: null,
  ownerUserId: null,
};

const use = (overrides: Partial<TCouponRule> = {}, extra = {}) =>
  evaluateCouponUse({
    coupon: { ...coupon, ...overrides },
    userId: USER,
    purpose: "SUBSCRIPTION",
    planId: PLAN,
    amount: 499,
    userRedemptionCount: 0,
    now,
    ...extra,
  });

describe("calculateCouponDiscount", () => {
  it("takes a percent, capped by maxDiscount", () => {
    expect(
      calculateCouponDiscount(
        { discountType: "PERCENT", value: 10, maxDiscount: null },
        499,
      ),
    ).toBe(49.9);
    expect(
      calculateCouponDiscount(
        { discountType: "PERCENT", value: 50, maxDiscount: 500 },
        24990,
      ),
    ).toBe(500);
  });

  it("never discounts more than the amount", () => {
    expect(
      calculateCouponDiscount(
        { discountType: "FIXED", value: 200, maxDiscount: null },
        199,
      ),
    ).toBe(199);
    expect(
      calculateCouponDiscount(
        { discountType: "FIXED", value: 200, maxDiscount: null },
        0,
      ),
    ).toBe(0);
  });
});

describe("evaluateCouponUse", () => {
  it("allows a valid coupon", () => {
    expect(use()).toEqual({ allowed: true });
  });

  it("checks existence, activity and dates", () => {
    expect(
      evaluateCouponUse({
        coupon: null,
        userId: USER,
        purpose: "BOOST",
        planId: null,
        amount: 100,
        userRedemptionCount: 0,
        now,
      }),
    ).toMatchObject({ code: "NOT_FOUND" });
    expect(use({ isActive: false })).toMatchObject({ code: "INACTIVE" });
    expect(use({ startsAt: new Date(now.getTime() + 1000) })).toMatchObject({
      code: "NOT_STARTED",
    });
    expect(use({ endsAt: now })).toMatchObject({ code: "EXPIRED" });
  });

  it("enforces total and per-user limits", () => {
    expect(use({ maxRedemptions: 5, redemptionsCount: 5 })).toMatchObject({
      code: "EXHAUSTED",
    });
    expect(use({}, { userRedemptionCount: 1 })).toMatchObject({
      code: "USER_LIMIT",
    });
    expect(use({ perUserLimit: 3 }, { userRedemptionCount: 2 })).toEqual({
      allowed: true,
    });
  });

  it("hides personal coupons from other users", () => {
    const result = use({ ownerUserId: OTHER });

    expect(result).toMatchObject({ code: "NOT_YOURS" });
    // same message as an unknown code: personal codes cannot be probed
    expect(!result.allowed && result.reason).toBe(
      "This coupon code does not exist",
    );
    expect(use({ ownerUserId: USER })).toEqual({ allowed: true });
  });

  it("respects purpose, plans and minimum amount", () => {
    expect(use({ appliesTo: "BOOST" })).toMatchObject({
      code: "WRONG_PURPOSE",
    });
    expect(use({ planIds: [OTHER] })).toMatchObject({ code: "WRONG_PLAN" });
    expect(use({ planIds: [PLAN] })).toEqual({ allowed: true });
    expect(use({ minAmount: 1000 })).toMatchObject({ code: "MIN_AMOUNT" });
  });
});

describe("coupon codes and validation", () => {
  it("normalises and generates readable codes", () => {
    expect(normalizeCouponCode("  welcome10 ")).toBe("WELCOME10");
    expect(generateCouponCode("REWARD")).toMatch(/^REWARD-[A-HJ-NP-Z2-9]{8}$/);
  });

  it("caps percent coupons at 100 and orders dates", () => {
    expect(
      CreateCouponZodSchema.safeParse({
        code: "HALF",
        discountType: "PERCENT",
        value: 150,
      }).success,
    ).toBe(false);

    expect(
      CreateCouponZodSchema.safeParse({
        code: "WINTER",
        discountType: "FIXED",
        value: 100,
        startsAt: "2026-12-10",
        endsAt: "2026-12-01",
      }).success,
    ).toBe(false);

    expect(
      CreateCouponZodSchema.parse({
        code: "eid-2026",
        discountType: "FIXED",
        value: 100,
      }).code,
    ).toBe("EID-2026");
  });

  it("validates a coupon against a full purchase", () => {
    expect(
      ValidateCouponZodSchema.safeParse({
        purpose: "SUBSCRIPTION",
        planId: PLAN,
        billingCycle: "MONTHLY",
        couponCode: "WELCOME10",
      }).success,
    ).toBe(true);

    expect(
      ValidateCouponZodSchema.safeParse({
        purpose: "SUBSCRIPTION",
        planId: PLAN,
        billingCycle: "MONTHLY",
      }).success,
    ).toBe(false);
  });
});
