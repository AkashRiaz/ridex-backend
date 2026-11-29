import httpStatus from "http-status";
import { Prisma } from "../../generated/prisma/client";
import { SubscriptionStatus } from "../../generated/prisma/enums";
import { config } from "../config";
import { prisma } from "../lib/prisma";
import { AppError } from "../utils/AppError";
import {
  FALLBACK_PLAN_LIMITS,
  audienceForRole,
} from "../module/plan/plan.utils";
import {
  QUOTA_LISTING_STATUSES,
  evaluateListingQuota,
} from "../module/subscription/subscription.utils";

type TDb = Prisma.TransactionClient | typeof prisma;

/*
 * The plan that applies to a seller or dealer right now:
 * 1. their ACTIVE subscription inside its period,
 * 2. else the default (free) plan of their audience,
 * 3. else built-in fallback limits (plans not seeded yet).
 * Dealer staff are resolved to their dealer before calling this.
 */
export type TEffectivePlan = {
  planId: string | null;
  code: string;
  name: string;
  maxActiveListings: number;
  maxDealerStaff: number | null;
  isPaid: boolean;
  subscriptionId: string | null;
};

export const getEffectivePlan = async (
  userId: string,
  db: TDb = prisma,
  now = new Date(),
): Promise<TEffectivePlan | null> => {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { role: true },
  });

  const audience = user ? audienceForRole(user.role) : null;

  if (!audience) return null;

  const subscription = await db.subscription.findFirst({
    where: {
      userId,
      status: SubscriptionStatus.ACTIVE,
      currentPeriodStart: { lte: now },
      currentPeriodEnd: { gt: now },
    },
    orderBy: { currentPeriodEnd: "desc" },
    include: { plan: true },
  });

  if (subscription) {
    return {
      planId: subscription.plan.id,
      code: subscription.plan.code,
      name: subscription.plan.name,
      maxActiveListings: subscription.plan.maxActiveListings,
      maxDealerStaff: subscription.plan.maxDealerStaff,
      isPaid: true,
      subscriptionId: subscription.id,
    };
  }

  const defaultPlan = await db.plan.findFirst({
    where: { audience, isDefault: true, isActive: true },
  });

  if (defaultPlan) {
    return {
      planId: defaultPlan.id,
      code: defaultPlan.code,
      name: defaultPlan.name,
      maxActiveListings: defaultPlan.maxActiveListings,
      maxDealerStaff: defaultPlan.maxDealerStaff,
      isPaid: false,
      subscriptionId: null,
    };
  }

  return {
    planId: null,
    ...FALLBACK_PLAN_LIMITS[audience],
    isPaid: false,
    subscriptionId: null,
  };
};

/*
 * Run inside the transaction that makes a listing PENDING or APPROVED
 * (submit, renew). One seller at a time, so the count cannot be raced.
 * Listings already over the limit stay live (grandfathered); only new
 * submissions and renewals are blocked.
 */
export const assertListingQuota = async (
  tx: Prisma.TransactionClient,
  sellerId: string,
  listingId: string,
) => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`listing-quota:${sellerId}`}::text))`;

  const plan = await getEffectivePlan(sellerId, tx);

  // admins and other roles without a plan are not limited
  if (!plan) return;

  const activeCount = await tx.listing.count({
    where: {
      sellerId,
      isDeleted: false,
      status: { in: QUOTA_LISTING_STATUSES },
      id: { not: listingId },
    },
  });

  const result = evaluateListingQuota({
    activeCount,
    maxActiveListings: plan.maxActiveListings,
    planName: plan.name,
  });

  if (!result.allowed) {
    throw new AppError(httpStatus.CONFLICT, result.reason);
  }
};

// staff accounts the dealer's plan allows (DEALER_MAX_STAFF when the plan sets none)
export const getDealerStaffLimit = async (
  ownerId: string,
  db: TDb = prisma,
) => {
  const plan = await getEffectivePlan(ownerId, db);

  return plan?.maxDealerStaff ?? config.dealer_max_staff;
};
