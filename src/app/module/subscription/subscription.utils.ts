import {
  BillingCycle,
  ListingStatus,
  Role,
} from "../../../generated/prisma/enums";
import { roundMoney } from "../../helper/money";

// ============================================
// Constants
// ============================================

export const SUBSCRIPTION_ADMIN_ROLES: Role[] = [Role.SUPER_ADMIN, Role.ADMIN];

// accounts that buy plans (dealer staff use their dealer's plan)
export const SUBSCRIBER_ROLES: Role[] = [Role.SELLER, Role.DEALER];

// can see the plan and usage (staff read their dealer's)
export const SUBSCRIPTION_VIEW_ROLES: Role[] = [
  Role.SELLER,
  Role.DEALER,
  Role.DEALER_STAFF,
];

// listings that count against the plan's active-listing limit
export const QUOTA_LISTING_STATUSES: ListingStatus[] = [
  ListingStatus.PENDING,
  ListingStatus.APPROVED,
];

const DAY_MS = 24 * 60 * 60 * 1000;

// ============================================
// Dates (pure, unit-tested)
// ============================================

/*
 * Calendar months, clamped to the last day: Jan 31 + 1 month = Feb 28/29.
 */
export const addMonths = (date: Date, months: number) => {
  const result = new Date(date.getTime());
  const day = result.getUTCDate();

  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + months);

  const lastDay = new Date(
    Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0),
  ).getUTCDate();

  result.setUTCDate(Math.min(day, lastDay));

  return result;
};

export const cycleMonths = (cycle: BillingCycle) =>
  cycle === BillingCycle.YEARLY ? 12 : 1;

export const periodEnd = (start: Date, cycle: BillingCycle) =>
  addMonths(start, cycleMonths(cycle));

export const daysBetween = (from: Date, to: Date) =>
  Math.max(0, Math.round((to.getTime() - from.getTime()) / DAY_MS));

/*
 * Next monthly credit refill after `now`, counted from the period start
 * (so refills land on the same day every month).
 */
export const nextCreditReset = (periodStart: Date, now: Date) => {
  let months = 1;
  let next = addMonths(periodStart, months);

  while (next.getTime() <= now.getTime()) {
    months += 1;
    next = addMonths(periodStart, months);
  }

  return next;
};

// ============================================
// Plan changes (pure, unit-tested)
// ============================================

export type TPlanChangeKind = "new" | "renewal" | "upgrade" | "downgrade";

type TPlanChangeInput = {
  current: { planId: string; monthlyPrice: number } | null;
  scheduled: { planName: string; startsAt: Date } | null;
  target: { planId: string; monthlyPrice: number };
};

type TPlanChangeResult =
  | { allowed: true; kind: TPlanChangeKind }
  | { allowed: false; code: "SCHEDULED_EXISTS"; reason: string };

/*
 * - no paid plan → new (starts now)
 * - same plan → renewal (adds a period after the current end; the cycle may change)
 * - pricier plan (month for month) → upgrade (starts now, unused time is credited)
 * - cheaper or equal plan → downgrade (starts when the current plan ends)
 * Nothing can be bought while a downgrade is waiting to start.
 */
export const evaluatePlanChange = (
  input: TPlanChangeInput,
): TPlanChangeResult => {
  if (input.scheduled) {
    return {
      allowed: false,
      code: "SCHEDULED_EXISTS",
      reason: `You already switch to ${input.scheduled.planName} on ${input.scheduled.startsAt.toISOString().slice(0, 10)}. Buy again after it starts.`,
    };
  }

  if (!input.current) return { allowed: true, kind: "new" };

  if (input.current.planId === input.target.planId) {
    return { allowed: true, kind: "renewal" };
  }

  return {
    allowed: true,
    kind:
      input.target.monthlyPrice > input.current.monthlyPrice
        ? "upgrade"
        : "downgrade",
  };
};

/*
 * Unused part of what was paid for the current span, credited on an upgrade:
 * pricePaid × remaining / total (whole span start → end, renewals included).
 */
export const prorationCredit = (input: {
  pricePaid: number;
  periodStart: Date;
  periodEnd: Date;
  now: Date;
}) => {
  const total = input.periodEnd.getTime() - input.periodStart.getTime();
  const remaining = input.periodEnd.getTime() - input.now.getTime();

  if (input.pricePaid <= 0 || total <= 0 || remaining <= 0) return 0;

  return roundMoney((input.pricePaid * Math.min(remaining, total)) / total);
};

/*
 * When the purchased period runs: renewals and downgrades start at the
 * current end, new plans and upgrades start now.
 */
export const purchasedPeriod = (input: {
  kind: TPlanChangeKind;
  cycle: BillingCycle;
  now: Date;
  currentEnd: Date | null;
}) => {
  const startsLater =
    (input.kind === "renewal" || input.kind === "downgrade") &&
    input.currentEnd !== null &&
    input.currentEnd.getTime() > input.now.getTime();

  const start = startsLater ? (input.currentEnd as Date) : input.now;

  return { start, end: periodEnd(start, input.cycle) };
};

// ============================================
// Limits (pure, unit-tested)
// ============================================

export const evaluateListingQuota = (input: {
  activeCount: number;
  maxActiveListings: number;
  planName: string;
}): { allowed: true } | { allowed: false; reason: string } => {
  if (input.activeCount < input.maxActiveListings) return { allowed: true };

  return {
    allowed: false,
    reason: `Your ${input.planName} plan allows ${input.maxActiveListings} active listing${input.maxActiveListings === 1 ? "" : "s"}. Mark one as sold, delete one, or upgrade your plan.`,
  };
};

/*
 * Renewal reminder: once per period end, inside the reminder window,
 * never for subscriptions the user said they won't renew.
 */
export const shouldSendRenewalReminder = (input: {
  periodEnd: Date;
  now: Date;
  reminderDays: number;
  reminderSentAt: Date | null;
  cancelAtPeriodEnd: boolean;
  hasScheduledNext: boolean;
}) => {
  if (input.cancelAtPeriodEnd || input.hasScheduledNext) return false;

  const remaining = input.periodEnd.getTime() - input.now.getTime();

  if (remaining <= 0 || remaining > input.reminderDays * DAY_MS) return false;

  // sent for this period end already (a renewal moves the end and resets this)
  return (
    !input.reminderSentAt ||
    input.reminderSentAt.getTime() <
      input.periodEnd.getTime() - input.reminderDays * DAY_MS
  );
};
