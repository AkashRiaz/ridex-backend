import httpStatus from "http-status";
import { Prisma } from "../../../generated/prisma/client";
import {
  AuditAction,
  BillingCycle,
  Role,
  SubscriptionSource,
  SubscriptionStatus,
} from "../../../generated/prisma/enums";
import { SubscriptionWhereInput } from "../../../generated/prisma/models";
import { config } from "../../config";
import { appEvents } from "../../events/appEvents";
import { getEffectivePlan } from "../../helper/billingContext";
import { resolveDealerContext } from "../../helper/dealerContext";
import { isUuid } from "../../helper/isUuid";
import { toNumber } from "../../helper/money";
import { queryBuilder } from "../../helper/queryBuilder";
import { IQuery } from "../../interfaces";
import { prisma } from "../../lib/prisma";
import { RequestUser } from "../../middleware/checkAuth";
import { AppError } from "../../utils/AppError";
import { TAuditActor, createAuditLog } from "../../utils/auditLogger";
import { TInvoiceFulfilment } from "../invoice/invoice.interface";
import { toPlan } from "../plan/plan.service";
import {
  audienceForRole,
  monthlyEquivalent,
  planPrice,
} from "../plan/plan.utils";
import {
  IActivateSubscriptionInput,
  ICancelSubscriptionByAdminPayload,
  IGrantSubscriptionPayload,
  ISubscriptionRef,
} from "./subscription.interface";
import {
  QUOTA_LISTING_STATUSES,
  TPlanChangeKind,
  addMonths,
  daysBetween,
  evaluatePlanChange,
  nextCreditReset,
  purchasedPeriod,
  shouldSendRenewalReminder,
} from "./subscription.utils";

type TDb = Prisma.TransactionClient | typeof prisma;

const DAY_MS = 24 * 60 * 60 * 1000;

// ============================================
// Shapes
// ============================================

const subscriptionInclude = {
  plan: true,
} satisfies Prisma.SubscriptionInclude;

type TSubscriptionRow = Prisma.SubscriptionGetPayload<{
  include: typeof subscriptionInclude;
}>;

const toSubscription = (subscription: TSubscriptionRow, now = new Date()) => ({
  id: subscription.id,
  status: subscription.status,
  source: subscription.source,
  billingCycle: subscription.billingCycle,
  pricePaid: toNumber(subscription.pricePaid),
  currentPeriodStart: subscription.currentPeriodStart,
  currentPeriodEnd: subscription.currentPeriodEnd,
  daysLeft:
    subscription.status === SubscriptionStatus.ACTIVE
      ? daysBetween(now, subscription.currentPeriodEnd)
      : 0,
  cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
  cancelledAt: subscription.cancelledAt,
  cancelReason: subscription.cancelReason,
  endedAt: subscription.endedAt,
  featuredCreditsLeft: subscription.featuredCreditsLeft,
  topSearchCreditsLeft: subscription.topSearchCreditsLeft,
  creditsResetAt: subscription.creditsResetAt,
  grantReason: subscription.grantReason,
  createdAt: subscription.createdAt,
  updatedAt: subscription.updatedAt,
  plan: toPlan(subscription.plan),
});

const toSubscriptionRef = (
  subscription: TSubscriptionRow,
): ISubscriptionRef => ({
  subscriptionId: subscription.id,
  userId: subscription.userId,
  planId: subscription.planId,
  planName: subscription.plan.name,
  periodStart: subscription.currentPeriodStart,
  periodEnd: subscription.currentPeriodEnd,
});

// ============================================
// Lookups
// ============================================

const findCurrentSubscription = (db: TDb, userId: string, now = new Date()) =>
  db.subscription.findFirst({
    where: {
      userId,
      status: SubscriptionStatus.ACTIVE,
      currentPeriodStart: { lte: now },
      currentPeriodEnd: { gt: now },
    },
    orderBy: { currentPeriodEnd: "desc" },
    include: subscriptionInclude,
  });

const findScheduledSubscription = (db: TDb, userId: string) =>
  db.subscription.findFirst({
    where: { userId, status: SubscriptionStatus.SCHEDULED },
    orderBy: { currentPeriodStart: "asc" },
    include: subscriptionInclude,
  });

// the account whose plan applies: dealer staff → their dealer
const resolvePlanOwnerId = async (user: RequestUser) => {
  if (user.role !== Role.DEALER_STAFF) return user.userId;

  const context = await resolveDealerContext(user);

  return context.ownerId;
};

export const lockBilling = (tx: Prisma.TransactionClient, userId: string) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`billing:${userId}`}::text))`;

// ============================================
// Plan changes (priced by the invoice service)
// ============================================

/*
 * How buying `plan` for `cycle` would change the user's subscription now.
 * Shared by invoice pricing (quote) and fulfilment (at payment time).
 */
const describePlanChange = async (
  db: TDb,
  input: {
    userId: string;
    plan: { id: string; priceMonthly: number; priceYearly: number };
    cycle: BillingCycle;
    now: Date;
  },
) => {
  const [current, scheduled] = await Promise.all([
    findCurrentSubscription(db, input.userId, input.now),
    findScheduledSubscription(db, input.userId),
  ]);

  const result = evaluatePlanChange({
    current: current
      ? {
          planId: current.planId,
          monthlyPrice: monthlyEquivalent(
            planPrice(
              {
                priceMonthly: toNumber(current.plan.priceMonthly),
                priceYearly: toNumber(current.plan.priceYearly),
              },
              current.billingCycle,
            ),
            current.billingCycle,
          ),
        }
      : null,
    scheduled: scheduled
      ? {
          planName: scheduled.plan.name,
          startsAt: scheduled.currentPeriodStart,
        }
      : null,
    target: {
      planId: input.plan.id,
      monthlyPrice: monthlyEquivalent(
        planPrice(input.plan, input.cycle),
        input.cycle,
      ),
    },
  });

  if (!result.allowed) return { result, current, period: null };

  const period = purchasedPeriod({
    kind: result.kind,
    cycle: input.cycle,
    now: input.now,
    currentEnd: current?.currentPeriodEnd ?? null,
  });

  return { result, current, period };
};

const creditsFor = (plan: {
  featuredCredits: number;
  topSearchCredits: number;
}) => ({
  featuredCreditsLeft: plan.featuredCredits,
  topSearchCreditsLeft: plan.topSearchCredits,
});

/*
 * The single place a subscription starts, renews, upgrades or is scheduled.
 * The caller holds the user's billing lock.
 */
const activateSubscriptionInTx = async (
  tx: Prisma.TransactionClient,
  input: IActivateSubscriptionInput,
  now = new Date(),
) => {
  const plan = await tx.plan.findUniqueOrThrow({ where: { id: input.planId } });
  const current = await findCurrentSubscription(tx, input.userId, now);
  const source =
    input.kind === "grant"
      ? SubscriptionSource.ADMIN_GRANT
      : SubscriptionSource.PAYMENT;

  // same plan: extend the running period (paid renewal or admin top-up)
  if (current && current.planId === input.planId && input.kind !== "upgrade") {
    const addedMs = input.endsAt.getTime() - input.startsAt.getTime();
    const newEnd = new Date(current.currentPeriodEnd.getTime() + addedMs);

    const subscription = await tx.subscription.update({
      where: { id: current.id },
      data: {
        currentPeriodEnd: newEnd,
        billingCycle: input.billingCycle,
        pricePaid: { increment: input.pricePaid },
        cancelAtPeriodEnd: false,
        reminderSentAt: null,
      },
      include: subscriptionInclude,
    });

    return {
      subscription,
      kind: (input.kind === "grant" ? "grant" : "renewal") as
        | TPlanChangeKind
        | "grant",
      fulfilment: {
        kind: input.kind === "grant" ? "grant" : "renewal",
        subscriptionId: subscription.id,
        replacedSubscriptionId: null,
        previousPeriodEnd: current.currentPeriodEnd.toISOString(),
        newPeriodEnd: newEnd.toISOString(),
      } satisfies TInvoiceFulfilment,
    };
  }

  // cheaper plan while one runs: starts when the current one ends
  if (current && input.kind === "downgrade") {
    const subscription = await tx.subscription.create({
      data: {
        userId: input.userId,
        planId: input.planId,
        status: SubscriptionStatus.SCHEDULED,
        source,
        billingCycle: input.billingCycle,
        pricePaid: input.pricePaid,
        currentPeriodStart: current.currentPeriodEnd,
        currentPeriodEnd: new Date(
          current.currentPeriodEnd.getTime() +
            (input.endsAt.getTime() - input.startsAt.getTime()),
        ),
        ...creditsFor(plan),
        creditsResetAt: addMonths(current.currentPeriodEnd, 1),
      },
      include: subscriptionInclude,
    });

    return {
      subscription,
      kind: "downgrade" as TPlanChangeKind | "grant",
      fulfilment: {
        kind: "downgrade",
        subscriptionId: subscription.id,
        replacedSubscriptionId: null,
        previousPeriodEnd: null,
        newPeriodEnd: subscription.currentPeriodEnd.toISOString(),
      } satisfies TInvoiceFulfilment,
    };
  }

  // new plan, upgrade or a grant of another plan: the current one ends now
  if (current) {
    await tx.subscription.update({
      where: { id: current.id },
      data: {
        status: SubscriptionStatus.CANCELLED,
        cancelledAt: now,
        endedAt: now,
        cancelReason:
          input.kind === "grant"
            ? `Replaced by ${plan.name} (granted by an admin)`
            : `Upgraded to ${plan.name}`,
      },
    });
  }

  const startsAt = now;
  const endsAt = new Date(
    now.getTime() + (input.endsAt.getTime() - input.startsAt.getTime()),
  );

  const subscription = await tx.subscription.create({
    data: {
      userId: input.userId,
      planId: input.planId,
      status: SubscriptionStatus.ACTIVE,
      source,
      billingCycle: input.billingCycle,
      pricePaid: input.pricePaid,
      currentPeriodStart: startsAt,
      currentPeriodEnd: endsAt,
      ...creditsFor(plan),
      creditsResetAt: addMonths(startsAt, 1),
      grantedById: input.grantedById ?? null,
      grantReason: input.grantReason ?? null,
    },
    include: subscriptionInclude,
  });

  const kind: TPlanChangeKind | "grant" =
    input.kind === "grant" ? "grant" : current ? "upgrade" : "new";

  return {
    subscription,
    kind,
    fulfilment: {
      kind,
      subscriptionId: subscription.id,
      replacedSubscriptionId: current?.id ?? null,
      previousPeriodEnd: null,
      newPeriodEnd: endsAt.toISOString(),
    } satisfies TInvoiceFulfilment,
  };
};

/*
 * Paid invoice → subscription. The change is worked out again at payment
 * time (the user's plan may have changed since the invoice was issued);
 * the price stays what the invoice said.
 */
const fulfilSubscriptionInvoice = async (
  tx: Prisma.TransactionClient,
  invoice: {
    userId: string;
    planId: string | null;
    billingCycle: BillingCycle | null;
    discount: Prisma.Decimal;
    items: { type: string; amount: Prisma.Decimal }[];
  },
  now = new Date(),
) => {
  if (!invoice.planId || !invoice.billingCycle) {
    throw new AppError(
      httpStatus.INTERNAL_SERVER_ERROR,
      "The invoice does not describe a plan",
    );
  }

  const plan = await tx.plan.findUniqueOrThrow({
    where: { id: invoice.planId },
  });

  const change = await describePlanChange(tx, {
    userId: invoice.userId,
    plan: {
      id: plan.id,
      priceMonthly: toNumber(plan.priceMonthly),
      priceYearly: toNumber(plan.priceYearly),
    },
    cycle: invoice.billingCycle,
    now,
  });

  // e.g. a downgrade was bought in another tab in the meantime
  if (!change.result.allowed || !change.period) {
    return {
      needsReview: change.result.allowed
        ? "The plan change could not be applied"
        : change.result.reason,
      subscription: null,
      ref: null,
      kind: null,
      fulfilment: null,
    };
  }

  const planLine = invoice.items.find((item) => item.type === "PLAN");
  const pricePaid = Math.max(
    0,
    toNumber(planLine?.amount) - toNumber(invoice.discount),
  );

  const activated = await activateSubscriptionInTx(
    tx,
    {
      userId: invoice.userId,
      planId: plan.id,
      billingCycle: invoice.billingCycle,
      kind: change.result.kind,
      pricePaid,
      startsAt: change.period.start,
      endsAt: change.period.end,
    },
    now,
  );

  return {
    needsReview: null,
    subscription: activated.subscription,
    ref: toSubscriptionRef(activated.subscription),
    kind: activated.kind,
    fulfilment: activated.fulfilment,
  };
};

/*
 * Refund with revokeBenefits: undo exactly what the invoice did.
 */
const revokeSubscriptionFulfilment = async (
  tx: Prisma.TransactionClient,
  fulfilment: Extract<TInvoiceFulfilment, { subscriptionId: string }>,
  reason: string,
  now = new Date(),
) => {
  const subscription = await tx.subscription.findUnique({
    where: { id: fulfilment.subscriptionId },
  });

  if (!subscription) return;

  // a renewal or top-up: take the bought time back off the end
  if (fulfilment.kind === "renewal" && fulfilment.previousPeriodEnd) {
    const boughtMs =
      new Date(fulfilment.newPeriodEnd).getTime() -
      new Date(fulfilment.previousPeriodEnd).getTime();
    const newEnd = new Date(subscription.currentPeriodEnd.getTime() - boughtMs);
    const ended = newEnd.getTime() <= now.getTime();

    await tx.subscription.update({
      where: { id: subscription.id },
      data: ended
        ? {
            currentPeriodEnd: now,
            status: SubscriptionStatus.EXPIRED,
            endedAt: now,
            cancelReason: reason,
          }
        : { currentPeriodEnd: newEnd },
    });

    return;
  }

  if (
    subscription.status === SubscriptionStatus.ACTIVE ||
    subscription.status === SubscriptionStatus.SCHEDULED
  ) {
    await tx.subscription.update({
      where: { id: subscription.id },
      data: {
        status: SubscriptionStatus.CANCELLED,
        cancelledAt: now,
        endedAt: now,
        cancelReason: reason,
      },
    });
  }

  // an upgrade was refunded: the plan it replaced runs again for its remaining time
  if (fulfilment.replacedSubscriptionId) {
    await tx.subscription.updateMany({
      where: {
        id: fulfilment.replacedSubscriptionId,
        status: SubscriptionStatus.CANCELLED,
        currentPeriodEnd: { gt: now },
      },
      data: {
        status: SubscriptionStatus.ACTIVE,
        cancelledAt: null,
        endedAt: null,
        cancelReason: null,
      },
    });
  }
};

// ============================================
// Sellers and dealers
// ============================================

/*
 * GET /subscriptions/me — the plan that applies now, what is used,
 * credits left and anything scheduled. Dealer staff see their dealer's.
 */
const getMySubscription = async (user: RequestUser) => {
  const ownerId = await resolvePlanOwnerId(user);
  const now = new Date();

  const [effective, current, scheduled, activeListings, owner] =
    await Promise.all([
      getEffectivePlan(ownerId),
      findCurrentSubscription(prisma, ownerId, now),
      findScheduledSubscription(prisma, ownerId),
      prisma.listing.count({
        where: {
          sellerId: ownerId,
          isDeleted: false,
          status: { in: QUOTA_LISTING_STATUSES },
        },
      }),
      prisma.user.findUnique({
        where: { id: ownerId },
        select: { role: true, dealer: { select: { id: true } } },
      }),
    ]);

  if (!effective || !owner) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "Plans are for sellers and dealers",
    );
  }

  const plan = effective.planId
    ? await prisma.plan.findUnique({ where: { id: effective.planId } })
    : null;

  const staffCount = owner.dealer
    ? await prisma.dealerStaff.count({ where: { dealerId: owner.dealer.id } })
    : null;

  return {
    audience: audienceForRole(owner.role),
    plan: plan
      ? toPlan(plan)
      : { code: effective.code, name: effective.name, isDefault: true },
    isPaid: effective.isPaid,
    subscription: current ? toSubscription(current, now) : null,
    scheduled: scheduled ? toSubscription(scheduled, now) : null,
    usage: {
      activeListings,
      maxActiveListings: effective.maxActiveListings,
      staff: staffCount,
      maxStaff:
        owner.role === Role.DEALER
          ? (effective.maxDealerStaff ?? config.dealer_max_staff)
          : null,
    },
    credits: current
      ? {
          featured: current.featuredCreditsLeft,
          topSearch: current.topSearchCreditsLeft,
          resetsAt: current.creditsResetAt,
          boostDays: config.boost_credit_days,
        }
      : {
          featured: 0,
          topSearch: 0,
          resetsAt: null,
          boostDays: config.boost_credit_days,
        },
    canManage: user.role !== Role.DEALER_STAFF,
  };
};

const getMySubscriptionHistory = async (user: RequestUser, query: IQuery) => {
  const ownerId = await resolvePlanOwnerId(user);
  const { page, limit, skip } = queryBuilder.buildPagination(query, 10);

  const where: SubscriptionWhereInput = { userId: ownerId };

  const [rows, total] = await Promise.all([
    prisma.subscription.findMany({
      where,
      orderBy: { currentPeriodStart: "desc" },
      take: limit,
      skip,
      include: subscriptionInclude,
    }),
    prisma.subscription.count({ where }),
  ]);

  const now = new Date();

  return {
    data: rows.map((row) => toSubscription(row, now)),
    meta: queryBuilder.buildMeta(page, limit, total),
  };
};

/*
 * Billing is prepaid with no auto-debit, so "cancel" means "I won't renew":
 * the plan keeps running to its end and no renewal reminder is sent.
 */
const setCancelAtPeriodEnd = async (user: RequestUser, value: boolean) => {
  const current = await findCurrentSubscription(prisma, user.userId);

  if (!current) {
    throw new AppError(httpStatus.NOT_FOUND, "You have no paid plan running");
  }

  if (current.cancelAtPeriodEnd === value) {
    return toSubscription(current);
  }

  const updated = await prisma.subscription.update({
    where: { id: current.id },
    data: {
      cancelAtPeriodEnd: value,
      cancelledAt: value ? new Date() : null,
    },
    include: subscriptionInclude,
  });

  return toSubscription(updated);
};

const cancelMySubscription = (user: RequestUser) =>
  setCancelAtPeriodEnd(user, true);

const resumeMySubscription = (user: RequestUser) =>
  setCancelAtPeriodEnd(user, false);

// ============================================
// Admin
// ============================================

const adminInclude = {
  plan: true,
  user: {
    select: { id: true, name: true, email: true, phone: true, role: true },
  },
} satisfies Prisma.SubscriptionInclude;

const getAllSubscriptions = async (query: IQuery) => {
  const { page, limit, skip } = queryBuilder.buildPagination(query, 20);
  const orderBy = queryBuilder.buildSort(
    query,
    ["currentPeriodStart", "currentPeriodEnd", "createdAt"],
    "createdAt",
  );

  const andConditions: SubscriptionWhereInput[] = [];

  if (Object.values(SubscriptionStatus).includes(query.status)) {
    andConditions.push({ status: query.status as SubscriptionStatus });
  }

  if (query.planId && isUuid(query.planId)) {
    andConditions.push({ planId: query.planId });
  }

  if (query.source === "PAYMENT" || query.source === "ADMIN_GRANT") {
    andConditions.push({ source: query.source });
  }

  if (query.userId && isUuid(query.userId)) {
    andConditions.push({ userId: query.userId });
  }

  if (query.searchTerm?.trim()) {
    const term = query.searchTerm.trim();
    andConditions.push({
      user: {
        OR: [
          { name: { contains: term, mode: "insensitive" } },
          { email: { contains: term, mode: "insensitive" } },
          { phone: { contains: term } },
        ],
      },
    });
  }

  const where = { AND: andConditions };

  const [rows, total] = await Promise.all([
    prisma.subscription.findMany({
      where,
      orderBy,
      take: limit,
      skip,
      include: adminInclude,
    }),
    prisma.subscription.count({ where }),
  ]);

  const now = new Date();

  return {
    data: rows.map((row) => ({ ...toSubscription(row, now), user: row.user })),
    meta: queryBuilder.buildMeta(page, limit, total),
  };
};

const getSubscriptionById = async (id: string) => {
  const subscription = isUuid(id)
    ? await prisma.subscription.findUnique({
        where: { id },
        include: {
          ...adminInclude,
          invoices: {
            orderBy: { createdAt: "desc" },
            select: {
              id: true,
              invoiceNumber: true,
              status: true,
              total: true,
              paidAt: true,
              createdAt: true,
            },
          },
        },
      })
    : null;

  if (!subscription) {
    throw new AppError(httpStatus.NOT_FOUND, "Subscription not found");
  }

  return {
    ...toSubscription(subscription),
    user: subscription.user,
    invoices: subscription.invoices.map((invoice) => ({
      ...invoice,
      total: toNumber(invoice.total),
    })),
  };
};

/*
 * A free period of any plan (support, partners, compensation).
 * The same plan extends the running period; another plan replaces it now.
 */
const grantSubscription = async (
  actor: TAuditActor,
  payload: IGrantSubscriptionPayload,
) => {
  const [user, plan] = await Promise.all([
    prisma.user.findUnique({
      where: { id: payload.userId },
      select: { id: true, role: true, isDeleted: true },
    }),
    prisma.plan.findUnique({ where: { id: payload.planId } }),
  ]);

  if (!user || user.isDeleted) {
    throw new AppError(httpStatus.NOT_FOUND, "User not found");
  }

  if (!plan) {
    throw new AppError(httpStatus.NOT_FOUND, "Plan not found");
  }

  if (plan.isDefault) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "The default plan is free for everyone already",
    );
  }

  if (
    audienceForRole(user.role) !== plan.audience ||
    user.role === Role.DEALER_STAFF
  ) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      plan.audience === "DEALER"
        ? "Dealer plans can only be given to dealer accounts"
        : "Seller plans can only be given to seller accounts",
    );
  }

  const now = new Date();

  const activated = await prisma.$transaction(async (tx) => {
    await lockBilling(tx, user.id);

    const scheduled = await findScheduledSubscription(tx, user.id);

    if (scheduled) {
      throw new AppError(
        httpStatus.CONFLICT,
        `This user switches to ${scheduled.plan.name} on ${scheduled.currentPeriodStart.toISOString().slice(0, 10)}. Cancel that first.`,
      );
    }

    const result = await activateSubscriptionInTx(
      tx,
      {
        userId: user.id,
        planId: plan.id,
        billingCycle: BillingCycle.MONTHLY,
        kind: "grant",
        pricePaid: 0,
        startsAt: now,
        endsAt: new Date(now.getTime() + payload.days * DAY_MS),
        grantedById: actor.userId,
        grantReason: payload.reason,
      },
      now,
    );

    await createAuditLog(
      {
        ...actor,
        action: AuditAction.CREATE,
        entity: "Subscription",
        entityId: result.subscription.id,
        newData: {
          kind: "grant",
          userId: user.id,
          plan: plan.code,
          days: payload.days,
          reason: payload.reason,
        },
      },
      tx,
    );

    return result;
  });

  // Side effects AFTER commit
  appEvents.emit("subscription.activated", {
    ...toSubscriptionRef(activated.subscription),
    kind: "grant",
  });

  return toSubscription(activated.subscription);
};

/*
 * Ends a running or scheduled subscription now. Money is not returned
 * here: refund the payment from the payments page.
 * A downgrade waiting behind a cancelled plan starts at once.
 */
const cancelSubscriptionByAdmin = async (
  actor: TAuditActor,
  id: string,
  payload: ICancelSubscriptionByAdminPayload,
) => {
  const subscription = isUuid(id)
    ? await prisma.subscription.findUnique({
        where: { id },
        include: subscriptionInclude,
      })
    : null;

  if (!subscription) {
    throw new AppError(httpStatus.NOT_FOUND, "Subscription not found");
  }

  const now = new Date();

  const result = await prisma.$transaction(async (tx) => {
    await lockBilling(tx, subscription.userId);

    const { count } = await tx.subscription.updateMany({
      where: {
        id,
        status: {
          in: [SubscriptionStatus.ACTIVE, SubscriptionStatus.SCHEDULED],
        },
      },
      data: {
        status: SubscriptionStatus.CANCELLED,
        cancelledAt: now,
        endedAt: now,
        cancelReason: payload.reason,
      },
    });

    if (count === 0) {
      throw new AppError(
        httpStatus.CONFLICT,
        "This subscription has already ended",
      );
    }

    let started: TSubscriptionRow | null = null;

    if (subscription.status === SubscriptionStatus.ACTIVE) {
      const scheduled = await findScheduledSubscription(
        tx,
        subscription.userId,
      );

      if (scheduled) {
        const length =
          scheduled.currentPeriodEnd.getTime() -
          scheduled.currentPeriodStart.getTime();

        started = await tx.subscription.update({
          where: { id: scheduled.id },
          data: {
            status: SubscriptionStatus.ACTIVE,
            currentPeriodStart: now,
            currentPeriodEnd: new Date(now.getTime() + length),
            creditsResetAt: addMonths(now, 1),
          },
          include: subscriptionInclude,
        });
      }
    }

    await createAuditLog(
      {
        ...actor,
        action: AuditAction.CANCEL,
        entity: "Subscription",
        entityId: id,
        oldData: { status: subscription.status },
        newData: {
          status: SubscriptionStatus.CANCELLED,
          reason: payload.reason,
        },
      },
      tx,
    );

    return {
      cancelled: await tx.subscription.findUniqueOrThrow({
        where: { id },
        include: subscriptionInclude,
      }),
      started,
    };
  });

  // Side effects AFTER commit
  appEvents.emit("subscription.cancelled", {
    ...toSubscriptionRef(result.cancelled),
    reason: payload.reason,
  });

  if (result.started) {
    appEvents.emit("subscription.activated", {
      ...toSubscriptionRef(result.started),
      kind: "downgrade",
    });
  }

  return toSubscription(result.cancelled);
};

// ============================================
// Sweeps (cron)
// ============================================

/*
 * Order matters: expire first, then start scheduled plans (a downgrade
 * begins exactly when the old plan ends), then refill credits and remind.
 */
const expireSubscriptions = async (now = new Date()) => {
  const due = await prisma.subscription.findMany({
    where: {
      status: SubscriptionStatus.ACTIVE,
      currentPeriodEnd: { lte: now },
    },
    take: 500,
    include: subscriptionInclude,
  });

  if (due.length === 0) return 0;

  await prisma.subscription.updateMany({
    where: {
      id: { in: due.map((item) => item.id) },
      status: SubscriptionStatus.ACTIVE,
    },
    data: { status: SubscriptionStatus.EXPIRED, endedAt: now },
  });

  const followedBy = await prisma.subscription.findMany({
    where: {
      userId: { in: due.map((item) => item.userId) },
      status: SubscriptionStatus.SCHEDULED,
    },
    select: { userId: true },
  });

  const continues = new Set(followedBy.map((item) => item.userId));

  for (const subscription of due) {
    // a downgrade starts right away: no "your plan ended" message
    if (continues.has(subscription.userId)) continue;

    appEvents.emit("subscription.expired", toSubscriptionRef(subscription));
  }

  return due.length;
};

const activateScheduledSubscriptions = async (now = new Date()) => {
  const due = await prisma.subscription.findMany({
    where: {
      status: SubscriptionStatus.SCHEDULED,
      currentPeriodStart: { lte: now },
    },
    take: 200,
  });

  let started = 0;

  for (const item of due) {
    const subscription = await prisma.$transaction(async (tx) => {
      await lockBilling(tx, item.userId);

      // anything still running ends where the scheduled plan begins
      await tx.subscription.updateMany({
        where: {
          userId: item.userId,
          status: SubscriptionStatus.ACTIVE,
          id: { not: item.id },
        },
        data: {
          status: SubscriptionStatus.EXPIRED,
          endedAt: now,
        },
      });

      const { count } = await tx.subscription.updateMany({
        where: { id: item.id, status: SubscriptionStatus.SCHEDULED },
        data: {
          status: SubscriptionStatus.ACTIVE,
          creditsResetAt: nextCreditReset(item.currentPeriodStart, now),
        },
      });

      return count > 0
        ? tx.subscription.findUniqueOrThrow({
            where: { id: item.id },
            include: subscriptionInclude,
          })
        : null;
    });

    if (!subscription) continue;

    started += 1;
    appEvents.emit("subscription.activated", {
      ...toSubscriptionRef(subscription),
      kind: "downgrade",
    });
  }

  return started;
};

// monthly credits: unused ones do not roll over
const refillSubscriptionCredits = async (now = new Date()) => {
  const due = await prisma.subscription.findMany({
    where: {
      status: SubscriptionStatus.ACTIVE,
      creditsResetAt: { lte: now },
      currentPeriodEnd: { gt: now },
    },
    take: 500,
    include: {
      plan: { select: { featuredCredits: true, topSearchCredits: true } },
    },
  });

  for (const item of due) {
    await prisma.subscription.updateMany({
      where: { id: item.id, creditsResetAt: item.creditsResetAt },
      data: {
        ...creditsFor(item.plan),
        creditsResetAt: nextCreditReset(item.currentPeriodStart, now),
      },
    });
  }

  return due.length;
};

const sendRenewalReminders = async (now = new Date()) => {
  const until = new Date(
    now.getTime() + config.subscription_reminder_days * DAY_MS,
  );

  const candidates = await prisma.subscription.findMany({
    where: {
      status: SubscriptionStatus.ACTIVE,
      cancelAtPeriodEnd: false,
      currentPeriodEnd: { gt: now, lte: until },
    },
    take: 500,
    include: subscriptionInclude,
  });

  if (candidates.length === 0) return 0;

  const scheduled = await prisma.subscription.findMany({
    where: {
      userId: { in: candidates.map((item) => item.userId) },
      status: SubscriptionStatus.SCHEDULED,
    },
    select: { userId: true },
  });

  const hasNext = new Set(scheduled.map((item) => item.userId));
  let sent = 0;

  for (const subscription of candidates) {
    const send = shouldSendRenewalReminder({
      periodEnd: subscription.currentPeriodEnd,
      now,
      reminderDays: config.subscription_reminder_days,
      reminderSentAt: subscription.reminderSentAt,
      cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
      hasScheduledNext: hasNext.has(subscription.userId),
    });

    if (!send) continue;

    const { count } = await prisma.subscription.updateMany({
      where: {
        id: subscription.id,
        reminderSentAt: subscription.reminderSentAt,
      },
      data: { reminderSentAt: now },
    });

    if (count === 0) continue;

    appEvents.emit("subscription.expiring", toSubscriptionRef(subscription));
    sent += 1;
  }

  return sent;
};

// ============================================
// Dashboard
// ============================================

// active paid subscriptions by plan (admin overview)
const countActiveByPlan = async () => {
  const rows = await prisma.subscription.groupBy({
    by: ["planId"],
    where: { status: SubscriptionStatus.ACTIVE },
    _count: { _all: true },
  });

  if (rows.length === 0) return [];

  const plans = await prisma.plan.findMany({
    where: { id: { in: rows.map((row) => row.planId) } },
    select: { id: true, code: true, name: true, audience: true },
  });

  const byId = new Map(plans.map((plan) => [plan.id, plan]));

  return rows
    .map((row) => ({ ...byId.get(row.planId), count: row._count._all }))
    .sort((a, b) => b.count - a.count);
};

export const SubscriptionService = {
  describePlanChange,
  activateSubscriptionInTx,
  fulfilSubscriptionInvoice,
  revokeSubscriptionFulfilment,
  getMySubscription,
  getMySubscriptionHistory,
  cancelMySubscription,
  resumeMySubscription,
  getAllSubscriptions,
  getSubscriptionById,
  grantSubscription,
  cancelSubscriptionByAdmin,
  expireSubscriptions,
  activateScheduledSubscriptions,
  refillSubscriptionCredits,
  sendRenewalReminders,
  countActiveByPlan,
};
