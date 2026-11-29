import {
  BillingCycle,
  PlanAudience,
  Role,
} from "../../../generated/prisma/enums";
import { roundMoney } from "../../helper/money";

// ============================================
// Constants
// ============================================

export const PLAN_ADMIN_ROLES: Role[] = [Role.SUPER_ADMIN, Role.ADMIN];

export const PLAN_CODE_REGEX = /^[A-Z][A-Z0-9_]{1,29}$/;

export const PLAN_PERKS_MAX = 12;

/*
 * Used only when no default plan exists for an audience (plans not seeded yet):
 * the same limits as the seeded Free / Dealer Starter plans.
 */
export const FALLBACK_PLAN_LIMITS: Record<
  PlanAudience,
  {
    code: string;
    name: string;
    maxActiveListings: number;
    maxDealerStaff: number | null;
  }
> = {
  SELLER: {
    code: "FREE",
    name: "Free",
    maxActiveListings: 3,
    maxDealerStaff: null,
  },
  DEALER: {
    code: "DEALER_STARTER",
    name: "Dealer Starter",
    maxActiveListings: 10,
    maxDealerStaff: 2,
  },
};

// ============================================
// Audience
// ============================================

/*
 * Which plans a role can hold. Dealer staff use their dealer's plan
 * (they never buy one); buyers, inspectors and staff have no plan.
 */
export const audienceForRole = (role: Role): PlanAudience | null => {
  if (role === Role.SELLER) return PlanAudience.SELLER;
  if (role === Role.DEALER || role === Role.DEALER_STAFF) {
    return PlanAudience.DEALER;
  }

  return null;
};

// ============================================
// Prices
// ============================================

export const planPrice = (
  plan: { priceMonthly: number; priceYearly: number },
  cycle: BillingCycle,
) => (cycle === BillingCycle.YEARLY ? plan.priceYearly : plan.priceMonthly);

// a yearly price compared month for month (upgrade vs downgrade)
export const monthlyEquivalent = (price: number, cycle: BillingCycle) =>
  roundMoney(cycle === BillingCycle.YEARLY ? price / 12 : price);

// percent saved by paying yearly, for the pricing page ("Save 17%")
export const yearlySavingPercent = (plan: {
  priceMonthly: number;
  priceYearly: number;
}) => {
  if (plan.priceMonthly <= 0 || plan.priceYearly <= 0) return 0;

  const fullYear = plan.priceMonthly * 12;

  return Math.max(
    0,
    Math.round(((fullYear - plan.priceYearly) / fullYear) * 100),
  );
};

// ============================================
// Rules (pure, unit-tested)
// ============================================

type TPlanShape = {
  isDefault: boolean;
  priceMonthly: number;
  priceYearly: number;
  featuredCredits: number;
  topSearchCredits: number;
};

/*
 * A default plan is the free fallback: no price and no credits
 * (credits live on a subscription, and the fallback has none).
 * Every other plan must be sold in at least one billing cycle.
 */
export const evaluatePlanShape = (
  plan: TPlanShape,
): { allowed: true } | { allowed: false; reason: string } => {
  if (plan.isDefault) {
    if (plan.priceMonthly > 0 || plan.priceYearly > 0) {
      return {
        allowed: false,
        reason: "The default plan is the free plan: set both prices to 0",
      };
    }

    if (plan.featuredCredits > 0 || plan.topSearchCredits > 0) {
      return {
        allowed: false,
        reason:
          "The default plan cannot include boost credits. Add them to a paid plan.",
      };
    }

    return { allowed: true };
  }

  if (plan.priceMonthly <= 0 && plan.priceYearly <= 0) {
    return {
      allowed: false,
      reason: "Set a monthly or yearly price (only the default plan is free)",
    };
  }

  return { allowed: true };
};

export const isCycleSold = (
  plan: { priceMonthly: number; priceYearly: number },
  cycle: BillingCycle,
) => planPrice(plan, cycle) > 0;
