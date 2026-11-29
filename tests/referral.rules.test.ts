import { describe, expect, it } from "vitest";
import { RegisterZodSchema } from "../src/app/module/auth/auth.validation";
import {
  REFERRAL_CODE_REGEX,
  decideReferralReward,
  evaluateReferralAttach,
  generateReferralCode,
  maskName,
  normalizeReferralCode,
  referralShareLink,
} from "../src/app/module/referral/referral.utils";

const REFERRER = "11111111-1111-4111-8111-111111111111";
const REFEREE = "22222222-2222-4222-8222-222222222222";

describe("referral codes", () => {
  it("generates codes that pass the format check", () => {
    for (let i = 0; i < 20; i += 1) {
      expect(REFERRAL_CODE_REGEX.test(generateReferralCode())).toBe(true);
    }
  });

  it("normalises codes and builds the share link", () => {
    expect(normalizeReferralCode(" seller01 ")).toBe("SELLER01");
    expect(referralShareLink("SELLER01")).toMatch(/\/register\?ref=SELLER01$/);
  });

  it("shortens names shown to the referrer", () => {
    expect(maskName("Rahim Uddin")).toBe("Rahim U.");
    expect(maskName("Karim Ahmed Chowdhury")).toBe("Karim C.");
    expect(maskName("Nadia")).toBe("Nadia");
  });
});

describe("evaluateReferralAttach", () => {
  const referrer = {
    id: REFERRER,
    isDeleted: false,
    status: "ACTIVE" as const,
  };

  it("links a new account to an active referrer", () => {
    expect(evaluateReferralAttach({ referrer, refereeId: REFEREE })).toEqual({
      allowed: true,
    });
  });

  it("ignores unknown, self and inactive referrers", () => {
    expect(
      evaluateReferralAttach({ referrer: null, refereeId: REFEREE }),
    ).toEqual({ allowed: false, code: "NOT_FOUND" });
    expect(
      evaluateReferralAttach({ referrer, refereeId: REFERRER }),
    ).toMatchObject({ code: "SELF" });
    expect(
      evaluateReferralAttach({
        referrer: { ...referrer, status: "BLOCKED" },
        refereeId: REFEREE,
      }),
    ).toMatchObject({ code: "INACTIVE" });
    expect(
      evaluateReferralAttach({
        referrer: { ...referrer, isDeleted: true },
        refereeId: REFEREE,
      }),
    ).toMatchObject({ code: "INACTIVE" });
  });
});

describe("decideReferralReward", () => {
  const base = {
    status: "PENDING" as const,
    paymentAmount: 499,
    referrerActive: true,
    rewardsLast30Days: 0,
    maxRewardsPer30Days: 10,
  };

  it("rewards the first real payment", () => {
    expect(decideReferralReward(base)).toEqual({ action: "reward" });
  });

  it("skips free checkouts and referrals already handled", () => {
    expect(decideReferralReward({ ...base, paymentAmount: 0 })).toEqual({
      action: "skip",
    });
    expect(decideReferralReward({ ...base, status: "REWARDED" })).toEqual({
      action: "skip",
    });
  });

  it("counts but does not pay out above the monthly cap", () => {
    expect(decideReferralReward({ ...base, rewardsLast30Days: 10 })).toEqual({
      action: "qualify",
    });
  });

  it("rejects when the referrer is gone", () => {
    expect(
      decideReferralReward({ ...base, referrerActive: false }),
    ).toMatchObject({
      action: "reject",
    });
  });
});

describe("registration with a referral code", () => {
  it("accepts and uppercases an optional code", () => {
    const parsed = RegisterZodSchema.parse({
      name: "New Rider",
      email: "new.rider@example.com",
      password: "Str0ng!Pass",
      role: "SELLER",
      referralCode: "seller01",
    });

    expect(parsed.referralCode).toBe("SELLER01");

    expect(
      RegisterZodSchema.safeParse({
        name: "New Rider",
        email: "new.rider@example.com",
        password: "Str0ng!Pass",
        role: "SELLER",
      }).success,
    ).toBe(true);
  });
});
