import {
  BoostType,
  ListingStatus,
  Role,
} from "../../../generated/prisma/enums";

// ============================================
// Constants
// ============================================

export const BOOST_ADMIN_ROLES: Role[] = [Role.SUPER_ADMIN, Role.ADMIN];

// can see every boost (moderators look at what is promoted)
export const BOOST_VIEW_ADMIN_ROLES: Role[] = [
  Role.SUPER_ADMIN,
  Role.ADMIN,
  Role.MODERATOR,
];

// listing owners; DEALER_STAFF must be a manager (resolveActingSellerId)
export const BOOST_OWNER_ROLES: Role[] = [
  Role.SELLER,
  Role.DEALER,
  Role.DEALER_STAFF,
];

export const BOOST_TYPE_TEXT: Record<BoostType, string> = {
  FEATURED: "Featured",
  TOP_SEARCH: "Top of search",
};

// the Listing column that holds the end of each boost type's window
export const boostWindowField = (type: BoostType) =>
  type === BoostType.FEATURED ? "featuredUntil" : "topSearchUntil";

const DAY_MS = 24 * 60 * 60 * 1000;

export const isBoostedAt = (until: Date | null | undefined, now = new Date()) =>
  Boolean(until && until.getTime() > now.getTime());

// ============================================
// Rules (pure, unit-tested)
// ============================================

/*
 * A new boost starts now, or when the running/queued boosts of the
 * same type end (so paid time is never lost to an overlap).
 */
export const planBoostWindow = (input: {
  currentEnd: Date | null;
  now: Date;
  days: number;
}) => {
  const startsAt =
    input.currentEnd && input.currentEnd.getTime() > input.now.getTime()
      ? input.currentEnd
      : input.now;

  return {
    startsAt,
    endsAt: new Date(startsAt.getTime() + input.days * DAY_MS),
  };
};

export type TBoostRuleCode =
  | "LISTING_NOT_FOUND"
  | "NOT_OWNER"
  | "NOT_LIVE"
  | "TOO_FAR_AHEAD";

export type TBoostRuleResult =
  | { allowed: true }
  | { allowed: false; code: TBoostRuleCode; reason: string };

export const evaluateBoostRequest = (input: {
  listing: {
    sellerId: string;
    status: ListingStatus;
    isDeleted: boolean;
  } | null;
  actingSellerId: string;
  // end of the window the new boost would extend
  endsAt: Date;
  now: Date;
  maxDaysAhead: number;
}): TBoostRuleResult => {
  if (!input.listing || input.listing.isDeleted) {
    return {
      allowed: false,
      code: "LISTING_NOT_FOUND",
      reason: "Listing not found",
    };
  }

  if (input.listing.sellerId !== input.actingSellerId) {
    return {
      allowed: false,
      code: "NOT_OWNER",
      reason: "You can only boost your own listings",
    };
  }

  if (input.listing.status !== ListingStatus.APPROVED) {
    return {
      allowed: false,
      code: "NOT_LIVE",
      reason: "Only live listings can be boosted",
    };
  }

  if (
    input.endsAt.getTime() - input.now.getTime() >
    input.maxDaysAhead * DAY_MS
  ) {
    return {
      allowed: false,
      code: "TOO_FAR_AHEAD",
      reason: `Boosts can be queued at most ${input.maxDaysAhead} days ahead`,
    };
  }

  return { allowed: true };
};

/*
 * Cancelling a boost frees its unused time: later boosts of the same
 * type move up by that much, so the window stays one unbroken run.
 */
export const unusedBoostMs = (
  boost: { startsAt: Date; endsAt: Date },
  now: Date,
) =>
  Math.max(
    0,
    boost.endsAt.getTime() - Math.max(boost.startsAt.getTime(), now.getTime()),
  );

/*
 * Homepage featured row: paid FEATURED listings first (already shuffled
 * by the caller), then the organic ranking, without duplicates.
 */
export const mergeFeaturedIds = (
  boostedIds: string[],
  organicIds: string[],
  limit: number,
) => {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const id of [...boostedIds, ...organicIds]) {
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(id);
    if (result.length === limit) break;
  }

  return result;
};

// Fisher–Yates; random rotation among paid listings in each cache window
export const shuffle = <T>(items: T[], random: () => number = Math.random) => {
  const result = [...items];

  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }

  return result;
};
