import crypto from "node:crypto";
import {
  CouponDiscountType,
  CouponScope,
  InvoicePurpose,
  Role,
} from "../../../generated/prisma/enums";
import { roundMoney } from "../../helper/money";

// ============================================
// Constants
// ============================================

export const COUPON_ADMIN_ROLES: Role[] = [Role.SUPER_ADMIN, Role.ADMIN];

export const COUPON_CODE_REGEX = /^[A-Z0-9][A-Z0-9_-]{2,29}$/;

export const normalizeCouponCode = (code: string) => code.trim().toUpperCase();

// no 0/O or 1/I, so codes read back correctly from a screen or SMS
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export const generateCouponCode = (prefix: string, length = 8) => {
  const bytes = crypto.randomBytes(length);
  let code = "";

  for (const byte of bytes) {
    code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  }

  return `${prefix}-${code}`;
};

// ============================================
// Discount (pure, unit-tested)
// ============================================

export type TCouponDiscount = {
  discountType: CouponDiscountType;
  value: number;
  maxDiscount: number | null;
};

/*
 * PERCENT: amount × value%, capped by maxDiscount. FIXED: value.
 * Never more than the amount itself (an invoice can't go below 0).
 */
export const calculateCouponDiscount = (
  coupon: TCouponDiscount,
  amount: number,
) => {
  if (amount <= 0) return 0;

  const raw =
    coupon.discountType === CouponDiscountType.PERCENT
      ? (amount * coupon.value) / 100
      : coupon.value;

  const capped =
    coupon.discountType === CouponDiscountType.PERCENT &&
    coupon.maxDiscount !== null
      ? Math.min(raw, coupon.maxDiscount)
      : raw;

  return roundMoney(Math.max(0, Math.min(capped, amount)));
};

// ============================================
// Eligibility (pure, unit-tested)
// ============================================

export type TCouponRule = {
  isActive: boolean;
  startsAt: Date | null;
  endsAt: Date | null;
  maxRedemptions: number | null;
  redemptionsCount: number;
  perUserLimit: number;
  appliesTo: CouponScope;
  planIds: string[];
  minAmount: number | null;
  ownerUserId: string | null;
};

export type TCouponRuleCode =
  | "NOT_FOUND"
  | "INACTIVE"
  | "NOT_STARTED"
  | "EXPIRED"
  | "EXHAUSTED"
  | "USER_LIMIT"
  | "NOT_YOURS"
  | "WRONG_PURPOSE"
  | "WRONG_PLAN"
  | "MIN_AMOUNT";

export type TCouponRuleResult =
  | { allowed: true }
  | { allowed: false; code: TCouponRuleCode; reason: string };

const deny = (code: TCouponRuleCode, reason: string): TCouponRuleResult => ({
  allowed: false,
  code,
  reason,
});

export const evaluateCouponUse = (input: {
  coupon: TCouponRule | null;
  userId: string;
  purpose: InvoicePurpose;
  planId: string | null;
  // what the discount applies to (after any proration credit)
  amount: number;
  // this user's reserved + redeemed uses of the coupon
  userRedemptionCount: number;
  now: Date;
  formatAmount?: (value: number) => string;
}): TCouponRuleResult => {
  const { coupon } = input;
  const format = input.formatAmount ?? ((value: number) => String(value));

  if (!coupon) return deny("NOT_FOUND", "This coupon code does not exist");

  // personal coupons look like unknown codes to everyone else
  if (coupon.ownerUserId && coupon.ownerUserId !== input.userId) {
    return deny("NOT_YOURS", "This coupon code does not exist");
  }

  if (!coupon.isActive) {
    return deny("INACTIVE", "This coupon is no longer available");
  }

  if (coupon.startsAt && coupon.startsAt.getTime() > input.now.getTime()) {
    return deny("NOT_STARTED", "This coupon is not valid yet");
  }

  if (coupon.endsAt && coupon.endsAt.getTime() <= input.now.getTime()) {
    return deny("EXPIRED", "This coupon has expired");
  }

  if (
    coupon.maxRedemptions !== null &&
    coupon.redemptionsCount >= coupon.maxRedemptions
  ) {
    return deny("EXHAUSTED", "This coupon has been fully used");
  }

  if (input.userRedemptionCount >= coupon.perUserLimit) {
    return deny(
      "USER_LIMIT",
      coupon.perUserLimit === 1
        ? "You have already used this coupon"
        : `You can use this coupon ${coupon.perUserLimit} times`,
    );
  }

  if (
    coupon.appliesTo !== CouponScope.ALL &&
    (coupon.appliesTo as string) !== (input.purpose as string)
  ) {
    return deny(
      "WRONG_PURPOSE",
      coupon.appliesTo === CouponScope.SUBSCRIPTION
        ? "This coupon only works on plans"
        : "This coupon only works on boosts",
    );
  }

  if (
    coupon.planIds.length > 0 &&
    (!input.planId || !coupon.planIds.includes(input.planId))
  ) {
    return deny("WRONG_PLAN", "This coupon does not work on this plan");
  }

  if (coupon.minAmount !== null && input.amount < coupon.minAmount) {
    return deny(
      "MIN_AMOUNT",
      `This coupon needs a purchase of at least ${format(coupon.minAmount)}`,
    );
  }

  return { allowed: true };
};
