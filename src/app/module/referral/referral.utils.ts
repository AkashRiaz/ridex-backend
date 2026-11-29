import crypto from "node:crypto";
import {
  ReferralStatus,
  Role,
  UserStatus,
} from "../../../generated/prisma/enums";
import { config } from "../../config";

// ============================================
// Constants
// ============================================

export const REFERRAL_ADMIN_ROLES: Role[] = [Role.SUPER_ADMIN, Role.ADMIN];

export const REFERRAL_CODE_REGEX = /^[A-Z0-9]{6,12}$/;

// no 0/O or 1/I: codes are read out loud and typed from screenshots
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export const generateReferralCode = (length = 8) => {
  const bytes = crypto.randomBytes(length);
  let code = "";

  for (const byte of bytes) {
    code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  }

  return code;
};

export const normalizeReferralCode = (code: string) =>
  code.trim().toUpperCase();

export const referralShareLink = (code: string) =>
  `${config.frontend_url}/register?ref=${encodeURIComponent(code)}`;

// "Rahim Uddin" → "Rahim U." (referrers never see who signed up in full)
export const maskName = (name: string) => {
  const [first, ...rest] = name.trim().split(/\s+/);
  const last = rest.at(-1);

  return last ? `${first} ${last[0].toUpperCase()}.` : (first ?? "");
};

// ============================================
// Rules (pure, unit-tested)
// ============================================

export type TReferralAttachResult =
  | { allowed: true }
  | { allowed: false; code: "NOT_FOUND" | "SELF" | "INACTIVE" };

/*
 * At sign-up: the code must belong to a live account other than the new one.
 * A failed check never blocks registration; the code is just ignored.
 */
export const evaluateReferralAttach = (input: {
  referrer: { id: string; isDeleted: boolean; status: UserStatus } | null;
  refereeId: string;
}): TReferralAttachResult => {
  if (!input.referrer) return { allowed: false, code: "NOT_FOUND" };

  if (input.referrer.id === input.refereeId) {
    return { allowed: false, code: "SELF" };
  }

  if (input.referrer.isDeleted || input.referrer.status !== UserStatus.ACTIVE) {
    return { allowed: false, code: "INACTIVE" };
  }

  return { allowed: true };
};

export type TReferralRewardDecision =
  | { action: "skip" }
  | { action: "reward" }
  // counted, but the referrer reached the monthly cap
  | { action: "qualify" }
  | { action: "reject"; reason: string };

/*
 * On the new user's first completed (non-zero) payment.
 */
export const decideReferralReward = (input: {
  status: ReferralStatus;
  paymentAmount: number;
  referrerActive: boolean;
  rewardsLast30Days: number;
  maxRewardsPer30Days: number;
}): TReferralRewardDecision => {
  if (input.status !== ReferralStatus.PENDING || input.paymentAmount <= 0) {
    return { action: "skip" };
  }

  if (!input.referrerActive) {
    return {
      action: "reject",
      reason: "The referring account is no longer active",
    };
  }

  if (input.rewardsLast30Days >= input.maxRewardsPer30Days) {
    return { action: "qualify" };
  }

  return { action: "reward" };
};
