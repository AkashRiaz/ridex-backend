import httpStatus from "http-status";
import { Prisma } from "../../../generated/prisma/client";
import {
  AuditAction,
  BoostSource,
  BoostStatus,
  BoostType,
  ListingStatus,
  SubscriptionStatus,
} from "../../../generated/prisma/enums";
import {
  BoostPackageWhereInput,
  ListingBoostWhereInput,
} from "../../../generated/prisma/models";
import { config } from "../../config";
import { appEvents } from "../../events/appEvents";
import { resolveActingSellerId } from "../../helper/dealerContext";
import { isUuid } from "../../helper/isUuid";
import { toNumber } from "../../helper/money";
import { queryBuilder } from "../../helper/queryBuilder";
import { IQuery } from "../../interfaces";
import { prisma } from "../../lib/prisma";
import { RequestUser } from "../../middleware/checkAuth";
import { AppError } from "../../utils/AppError";
import {
  TAuditActor,
  buildAuditDiff,
  createAuditLog,
} from "../../utils/auditLogger";
import { invalidateHomeCache } from "../search/search.service";
import {
  IApplyBoostCreditPayload,
  IBoostRef,
  ICancelBoostPayload,
  ICreateBoostInput,
  ICreateBoostPackagePayload,
  IUpdateBoostPackagePayload,
} from "./boost.interface";
import {
  BOOST_TYPE_TEXT,
  TBoostRuleResult,
  boostWindowField,
  evaluateBoostRequest,
  isBoostedAt,
  planBoostWindow,
  unusedBoostMs,
} from "./boost.utils";

type TDb = Prisma.TransactionClient | typeof prisma;

const DAY_MS = 24 * 60 * 60 * 1000;

// ============================================
// Shapes
// ============================================

type TPackageRow = Prisma.BoostPackageGetPayload<object>;

export const toBoostPackage = (item: TPackageRow) => ({
  id: item.id,
  name: item.name,
  description: item.description,
  type: item.type,
  typeLabel: BOOST_TYPE_TEXT[item.type],
  durationDays: item.durationDays,
  price: toNumber(item.price),
  isActive: item.isActive,
  sortOrder: item.sortOrder,
  createdAt: item.createdAt,
  updatedAt: item.updatedAt,
});

const listingSummarySelect = {
  id: true,
  title: true,
  slug: true,
  status: true,
  sellerId: true,
  isDeleted: true,
  featuredUntil: true,
  topSearchUntil: true,
  images: {
    orderBy: [{ isCover: "desc" }, { sortOrder: "asc" }],
    take: 1,
    select: { url: true },
  },
} satisfies Prisma.ListingSelect;

const boostInclude = {
  listing: { select: listingSummarySelect },
  package: { select: { id: true, name: true, durationDays: true } },
  purchasedBy: { select: { id: true, name: true } },
} satisfies Prisma.ListingBoostInclude;

type TBoostRow = Prisma.ListingBoostGetPayload<{
  include: typeof boostInclude;
}>;

const toBoost = (boost: TBoostRow, now = new Date()) => ({
  id: boost.id,
  listingId: boost.listingId,
  type: boost.type,
  typeLabel: BOOST_TYPE_TEXT[boost.type],
  source: boost.source,
  status: boost.status,
  startsAt: boost.startsAt,
  endsAt: boost.endsAt,
  // running now (a queued boost is ACTIVE but starts later)
  isRunning:
    boost.status === BoostStatus.ACTIVE &&
    boost.startsAt.getTime() <= now.getTime() &&
    boost.endsAt.getTime() > now.getTime(),
  needsReview: boost.needsReview,
  invoiceId: boost.invoiceId,
  cancelledAt: boost.cancelledAt,
  cancelReason: boost.cancelReason,
  createdAt: boost.createdAt,
  package: boost.package,
  purchasedBy: boost.purchasedBy,
  listing: {
    id: boost.listing.id,
    title: boost.listing.title,
    slug: boost.listing.slug,
    status: boost.listing.status,
    coverImageUrl: boost.listing.images[0]?.url ?? null,
  },
});

const toBoostRef = (boost: {
  id: string;
  listingId: string;
  purchasedById: string;
  type: BoostType;
  startsAt: Date;
  endsAt: Date;
  listing: { title: string; slug: string; sellerId: string };
}): IBoostRef => ({
  boostId: boost.id,
  listingId: boost.listingId,
  listingTitle: boost.listing.title,
  listingSlug: boost.listing.slug,
  sellerId: boost.listing.sellerId,
  purchasedById: boost.purchasedById,
  type: boost.type,
  startsAt: boost.startsAt,
  endsAt: boost.endsAt,
});

const RULE_STATUS: Record<string, number> = {
  LISTING_NOT_FOUND: httpStatus.NOT_FOUND,
  NOT_OWNER: httpStatus.FORBIDDEN,
  NOT_LIVE: httpStatus.BAD_REQUEST,
  TOO_FAR_AHEAD: httpStatus.CONFLICT,
};

export const throwBoostRule = (
  result: Extract<TBoostRuleResult, { allowed: false }>,
): never => {
  throw new AppError(
    RULE_STATUS[result.code] ?? httpStatus.BAD_REQUEST,
    result.reason,
  );
};

// ============================================
// Window (Listing.featuredUntil / topSearchUntil)
// ============================================

// end of the running + queued boosts of one type, or null
const getWindowEnd = async (db: TDb, listingId: string, type: BoostType) => {
  const result = await db.listingBoost.aggregate({
    where: { listingId, type, status: BoostStatus.ACTIVE },
    _max: { endsAt: true },
  });

  return result._max.endsAt ?? null;
};

const syncListingBoostWindow = async (
  tx: Prisma.TransactionClient,
  listingId: string,
) => {
  const rows = await tx.listingBoost.groupBy({
    by: ["type"],
    where: { listingId, status: BoostStatus.ACTIVE },
    _max: { endsAt: true },
  });

  const endOf = (type: BoostType) =>
    rows.find((row) => row.type === type)?._max.endsAt ?? null;

  await tx.listing.update({
    where: { id: listingId },
    data: {
      featuredUntil: endOf(BoostType.FEATURED),
      topSearchUntil: endOf(BoostType.TOP_SEARCH),
    },
  });
};

/*
 * Where a new boost of `type` would run, and whether the listing can take it.
 * Shared by invoice pricing, plan credits and fulfilment.
 */
const previewBoost = async (
  db: TDb,
  input: {
    listingId: string;
    type: BoostType;
    days: number;
    actingSellerId: string;
    now?: Date;
  },
) => {
  const now = input.now ?? new Date();

  const listing = isUuid(input.listingId)
    ? await db.listing.findUnique({
        where: { id: input.listingId },
        select: listingSummarySelect,
      })
    : null;

  const currentEnd = listing
    ? await getWindowEnd(db, listing.id, input.type)
    : null;

  const window = planBoostWindow({ currentEnd, now, days: input.days });

  const rule = evaluateBoostRequest({
    listing,
    actingSellerId: input.actingSellerId,
    endsAt: window.endsAt,
    now,
    maxDaysAhead: config.boost_max_days_ahead,
  });

  return { listing, window, rule };
};

/*
 * Creates one boost after the running/queued ones of its type and keeps
 * the listing's window column in sync. One listing + type at a time.
 */
const createBoostInTx = async (
  tx: Prisma.TransactionClient,
  input: ICreateBoostInput,
  now = new Date(),
) => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`boost:${input.listingId}:${input.type}`}::text))`;

  const currentEnd = await getWindowEnd(tx, input.listingId, input.type);
  const window = planBoostWindow({ currentEnd, now, days: input.days });

  const boost = await tx.listingBoost.create({
    data: {
      listingId: input.listingId,
      purchasedById: input.purchasedById,
      type: input.type,
      source: input.source,
      status: BoostStatus.ACTIVE,
      startsAt: window.startsAt,
      endsAt: window.endsAt,
      packageId: input.packageId ?? null,
      invoiceId: input.invoiceId ?? null,
      subscriptionId: input.subscriptionId ?? null,
      needsReview: input.needsReview ?? false,
    },
    include: boostInclude,
  });

  await syncListingBoostWindow(tx, input.listingId);

  return boost;
};

/*
 * Ends a boost now and moves later boosts of the same type up by its
 * unused time, so the window stays one unbroken run.
 */
const cancelBoostInTx = async (
  tx: Prisma.TransactionClient,
  boostId: string,
  reason: string,
  now = new Date(),
) => {
  const boost = await tx.listingBoost.findUniqueOrThrow({
    where: { id: boostId },
  });

  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`boost:${boost.listingId}:${boost.type}`}::text))`;

  const { count } = await tx.listingBoost.updateMany({
    where: { id: boostId, status: BoostStatus.ACTIVE },
    data: {
      status: BoostStatus.CANCELLED,
      cancelledAt: now,
      cancelReason: reason,
    },
  });

  if (count === 0) return null;

  const shiftMs = unusedBoostMs(boost, now);

  if (shiftMs > 0) {
    const later = await tx.listingBoost.findMany({
      where: {
        listingId: boost.listingId,
        type: boost.type,
        status: BoostStatus.ACTIVE,
        startsAt: { gte: boost.endsAt },
      },
    });

    for (const item of later) {
      await tx.listingBoost.update({
        where: { id: item.id },
        data: {
          startsAt: new Date(item.startsAt.getTime() - shiftMs),
          endsAt: new Date(item.endsAt.getTime() - shiftMs),
        },
      });
    }
  }

  await syncListingBoostWindow(tx, boost.listingId);

  return tx.listingBoost.findUniqueOrThrow({
    where: { id: boostId },
    include: boostInclude,
  });
};

/*
 * Paid invoice → the boost it bought. The listing is checked again:
 * if it is no longer live, the boost still runs (the seller paid) but is
 * flagged so admins can decide on a refund.
 */
const fulfilBoostInvoice = async (
  tx: Prisma.TransactionClient,
  invoice: {
    id: string;
    userId: string;
    listingId: string | null;
    boostPackageId: string | null;
    items: { type: string; metadata: Prisma.JsonValue }[];
  },
  purchasedById: string,
  now = new Date(),
) => {
  const item = invoice.items.find((line) => line.type === "BOOST");
  const meta = (item?.metadata ?? {}) as {
    boostType?: BoostType;
    durationDays?: number;
  };

  if (!invoice.listingId || !meta.boostType || !meta.durationDays) {
    throw new AppError(
      httpStatus.INTERNAL_SERVER_ERROR,
      "The invoice does not describe a boost",
    );
  }

  const listing = await tx.listing.findUniqueOrThrow({
    where: { id: invoice.listingId },
    select: { status: true, isDeleted: true, sellerId: true },
  });

  const needsReview =
    listing.isDeleted ||
    listing.status !== ListingStatus.APPROVED ||
    listing.sellerId !== invoice.userId;

  const boost = await createBoostInTx(
    tx,
    {
      listingId: invoice.listingId,
      type: meta.boostType,
      days: meta.durationDays,
      source: BoostSource.PURCHASE,
      purchasedById,
      packageId: invoice.boostPackageId,
      invoiceId: invoice.id,
      needsReview,
    },
    now,
  );

  return { boost, needsReview, ref: toBoostRef(boost) };
};

// after commit: notify and refresh the homepage featured row
const announceBoost = async (ref: IBoostRef) => {
  appEvents.emit("boost.activated", ref);

  if (ref.type === BoostType.FEATURED) await invalidateHomeCache();
};

// ============================================
// Packages
// ============================================

const findPackageOrThrow = async (id: string) => {
  const item = isUuid(id)
    ? await prisma.boostPackage.findUnique({ where: { id } })
    : null;

  if (!item) {
    throw new AppError(httpStatus.NOT_FOUND, "Boost package not found");
  }

  return item;
};

/*
 * GET /boosts/packages — what sellers can buy, by type then price.
 */
const getBoostPackages = async (query: IQuery) => {
  const where: BoostPackageWhereInput = { isActive: true };

  if (query.type === "FEATURED" || query.type === "TOP_SEARCH") {
    where.type = query.type;
  }

  const packages = await prisma.boostPackage.findMany({
    where,
    orderBy: [{ type: "asc" }, { sortOrder: "asc" }, { price: "asc" }],
  });

  return packages.map(toBoostPackage);
};

const getBoostPackagesForAdmin = async (query: IQuery) => {
  const { page, limit, skip } = queryBuilder.buildPagination(query, 20);

  const andConditions: BoostPackageWhereInput[] = [];

  const search = queryBuilder.buildSearch(query.searchTerm, ["name"]);
  if (search) andConditions.push(search as BoostPackageWhereInput);

  if (query.type === "FEATURED" || query.type === "TOP_SEARCH") {
    andConditions.push({ type: query.type });
  }

  if (query.isActive === "true" || query.isActive === "false") {
    andConditions.push({ isActive: query.isActive === "true" });
  }

  const where = { AND: andConditions };

  const [packages, total] = await Promise.all([
    prisma.boostPackage.findMany({
      where,
      orderBy: [{ type: "asc" }, { sortOrder: "asc" }, { price: "asc" }],
      take: limit,
      skip,
      include: { _count: { select: { boosts: true } } },
    }),
    prisma.boostPackage.count({ where }),
  ]);

  return {
    data: packages.map(({ _count, ...item }) => ({
      ...toBoostPackage(item),
      boostsSold: _count.boosts,
    })),
    meta: queryBuilder.buildMeta(page, limit, total),
  };
};

const createBoostPackage = async (
  actor: TAuditActor,
  payload: ICreateBoostPackagePayload,
) => {
  const item = await prisma.$transaction(async (tx) => {
    const created = await tx.boostPackage.create({
      data: {
        name: payload.name,
        description: payload.description ?? "",
        type: payload.type,
        durationDays: payload.durationDays,
        price: payload.price,
        isActive: payload.isActive ?? true,
        sortOrder: payload.sortOrder ?? 0,
      },
    });

    await createAuditLog(
      {
        ...actor,
        action: AuditAction.CREATE,
        entity: "BoostPackage",
        entityId: created.id,
        newData: {
          name: created.name,
          type: created.type,
          durationDays: created.durationDays,
          price: toNumber(created.price),
        },
      },
      tx,
    );

    return created;
  });

  return toBoostPackage(item);
};

const updateBoostPackage = async (
  actor: TAuditActor,
  id: string,
  payload: IUpdateBoostPackagePayload,
) => {
  const item = await findPackageOrThrow(id);

  const updated = await prisma.$transaction(async (tx) => {
    const result = await tx.boostPackage.update({
      where: { id },
      data: payload,
    });

    const diff = buildAuditDiff(
      toBoostPackage(item) as unknown as Record<string, unknown>,
      toBoostPackage(result) as unknown as Record<string, unknown>,
      Object.keys(payload),
    );

    if (diff.changed) {
      await createAuditLog(
        {
          ...actor,
          action: AuditAction.UPDATE,
          entity: "BoostPackage",
          entityId: id,
          oldData: diff.oldData,
          newData: diff.newData,
        },
        tx,
      );
    }

    return result;
  });

  return toBoostPackage(updated);
};

const deleteBoostPackage = async (actor: TAuditActor, id: string) => {
  const item = await findPackageOrThrow(id);

  const [boosts, invoices] = await Promise.all([
    prisma.listingBoost.count({ where: { packageId: id } }),
    prisma.invoice.count({ where: { boostPackageId: id } }),
  ]);

  if (boosts > 0 || invoices > 0) {
    throw new AppError(
      httpStatus.CONFLICT,
      "This package has been sold. Deactivate it instead.",
    );
  }

  await prisma.$transaction(async (tx) => {
    await tx.boostPackage.delete({ where: { id } });

    await createAuditLog(
      {
        ...actor,
        action: AuditAction.DELETE,
        entity: "BoostPackage",
        entityId: id,
        oldData: { name: item.name, type: item.type },
      },
      tx,
    );
  });

  return null;
};

// ============================================
// Sellers
// ============================================

/*
 * POST /boosts/apply-credit — spend one monthly plan credit on a listing.
 */
const applyBoostCredit = async (
  user: RequestUser,
  payload: IApplyBoostCreditPayload,
) => {
  const sellerId = await resolveActingSellerId(user);
  const creditField =
    payload.type === BoostType.FEATURED
      ? "featuredCreditsLeft"
      : "topSearchCreditsLeft";

  const boost = await prisma.$transaction(async (tx) => {
    // one seller at a time: two clicks cannot spend the same credit
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`billing:${sellerId}`}::text))`;

    const now = new Date();

    const subscription = await tx.subscription.findFirst({
      where: {
        userId: sellerId,
        status: SubscriptionStatus.ACTIVE,
        currentPeriodStart: { lte: now },
        currentPeriodEnd: { gt: now },
      },
    });

    if (!subscription || subscription[creditField] <= 0) {
      throw new AppError(
        httpStatus.CONFLICT,
        `No ${BOOST_TYPE_TEXT[payload.type]} credits left this month. Buy a boost instead.`,
      );
    }

    const preview = await previewBoost(tx, {
      listingId: payload.listingId,
      type: payload.type,
      days: config.boost_credit_days,
      actingSellerId: sellerId,
      now,
    });

    if (!preview.rule.allowed) throwBoostRule(preview.rule);

    await tx.subscription.update({
      where: { id: subscription.id },
      data: { [creditField]: { decrement: 1 } },
    });

    return createBoostInTx(
      tx,
      {
        listingId: payload.listingId,
        type: payload.type,
        days: config.boost_credit_days,
        source: BoostSource.PLAN_CREDIT,
        purchasedById: user.userId,
        subscriptionId: subscription.id,
      },
      now,
    );
  });

  // Side effects AFTER commit
  await announceBoost(toBoostRef(boost));

  return toBoost(boost);
};

const parseBoostFilters = (query: IQuery) => {
  const andConditions: ListingBoostWhereInput[] = [];

  if (["ACTIVE", "EXPIRED", "CANCELLED"].includes(query.status)) {
    andConditions.push({ status: query.status as BoostStatus });
  }

  if (query.type === "FEATURED" || query.type === "TOP_SEARCH") {
    andConditions.push({ type: query.type });
  }

  if (["PURCHASE", "PLAN_CREDIT", "ADMIN"].includes(query.source)) {
    andConditions.push({ source: query.source as BoostSource });
  }

  if (query.listingId && isUuid(query.listingId)) {
    andConditions.push({ listingId: query.listingId });
  }

  return andConditions;
};

const getMyBoosts = async (user: RequestUser, query: IQuery) => {
  const sellerId = await resolveActingSellerId(user);
  const { page, limit, skip } = queryBuilder.buildPagination(query, 20);

  const andConditions: ListingBoostWhereInput[] = [
    { listing: { sellerId } },
    ...parseBoostFilters(query),
  ];

  const where = { AND: andConditions };

  const [boosts, total] = await Promise.all([
    prisma.listingBoost.findMany({
      where,
      orderBy: [{ status: "asc" }, { endsAt: "desc" }],
      take: limit,
      skip,
      include: boostInclude,
    }),
    prisma.listingBoost.count({ where }),
  ]);

  const now = new Date();

  return {
    data: boosts.map((boost) => toBoost(boost, now)),
    meta: queryBuilder.buildMeta(page, limit, total),
  };
};

/*
 * GET /boosts/listing/:listingId — the boost dialog on one listing:
 * current windows plus its boost history.
 */
const getListingBoosts = async (user: RequestUser, listingId: string) => {
  const sellerId = await resolveActingSellerId(user);

  const listing = isUuid(listingId)
    ? await prisma.listing.findUnique({
        where: { id: listingId },
        select: listingSummarySelect,
      })
    : null;

  if (!listing || listing.isDeleted || listing.sellerId !== sellerId) {
    throw new AppError(httpStatus.NOT_FOUND, "Listing not found");
  }

  const boosts = await prisma.listingBoost.findMany({
    where: { listingId },
    orderBy: { startsAt: "desc" },
    take: 50,
    include: boostInclude,
  });

  const now = new Date();

  return {
    listingId,
    canBoost: listing.status === ListingStatus.APPROVED,
    featuredUntil: isBoostedAt(listing.featuredUntil, now)
      ? listing.featuredUntil
      : null,
    topSearchUntil: isBoostedAt(listing.topSearchUntil, now)
      ? listing.topSearchUntil
      : null,
    boosts: boosts.map((boost) => toBoost(boost, now)),
  };
};

// ============================================
// Admin
// ============================================

const getAllBoosts = async (query: IQuery) => {
  const { page, limit, skip } = queryBuilder.buildPagination(query, 20);
  const orderBy = queryBuilder.buildSort(
    query,
    ["startsAt", "endsAt", "createdAt"],
    "createdAt",
  );

  const andConditions = parseBoostFilters(query);

  if (query.needsReview === "true") andConditions.push({ needsReview: true });

  if (query.searchTerm?.trim()) {
    andConditions.push({
      listing: {
        title: { contains: query.searchTerm.trim(), mode: "insensitive" },
      },
    });
  }

  const where = { AND: andConditions };

  const [boosts, total] = await Promise.all([
    prisma.listingBoost.findMany({
      where,
      orderBy,
      take: limit,
      skip,
      include: boostInclude,
    }),
    prisma.listingBoost.count({ where }),
  ]);

  const now = new Date();

  return {
    data: boosts.map((boost) => toBoost(boost, now)),
    meta: queryBuilder.buildMeta(page, limit, total),
  };
};

/*
 * Ends a boost early (policy breach, refund). Paid boosts are not refunded
 * here: refund the payment from the payments page.
 */
const cancelBoostByAdmin = async (
  actor: TAuditActor,
  id: string,
  payload: ICancelBoostPayload,
) => {
  const boost = isUuid(id)
    ? await prisma.listingBoost.findUnique({ where: { id } })
    : null;

  if (!boost) {
    throw new AppError(httpStatus.NOT_FOUND, "Boost not found");
  }

  const cancelled = await prisma.$transaction(async (tx) => {
    const result = await cancelBoostInTx(tx, id, payload.reason);

    if (!result) {
      throw new AppError(httpStatus.CONFLICT, "This boost has already ended");
    }

    await createAuditLog(
      {
        ...actor,
        action: AuditAction.CANCEL,
        entity: "ListingBoost",
        entityId: id,
        oldData: { status: boost.status },
        newData: { status: result.status, reason: payload.reason },
      },
      tx,
    );

    return result;
  });

  // Side effects AFTER commit
  appEvents.emit("boost.cancelled", {
    ...toBoostRef(cancelled),
    reason: payload.reason,
  });

  if (cancelled.type === BoostType.FEATURED) await invalidateHomeCache();

  return toBoost(cancelled);
};

// ============================================
// Sweeps (cron)
// ============================================

/*
 * ACTIVE boosts past their end become EXPIRED. The seller is told once,
 * when the last boost of a run ends (not between queued boosts).
 */
const expireBoosts = async (now = new Date()) => {
  const due = await prisma.listingBoost.findMany({
    where: { status: BoostStatus.ACTIVE, endsAt: { lte: now } },
    take: 500,
    include: {
      listing: { select: { title: true, slug: true, sellerId: true } },
    },
  });

  if (due.length === 0) return 0;

  await prisma.listingBoost.updateMany({
    where: {
      id: { in: due.map((boost) => boost.id) },
      status: BoostStatus.ACTIVE,
    },
    data: { status: BoostStatus.EXPIRED },
  });

  const listingIds = [...new Set(due.map((boost) => boost.listingId))];

  for (const listingId of listingIds) {
    await prisma.$transaction((tx) => syncListingBoostWindow(tx, listingId));
  }

  const stillRunning = await prisma.listingBoost.findMany({
    where: { listingId: { in: listingIds }, status: BoostStatus.ACTIVE },
    select: { listingId: true, type: true },
  });

  const running = new Set(
    stillRunning.map((boost) => `${boost.listingId}:${boost.type}`),
  );

  let featuredEnded = false;

  for (const boost of due) {
    if (running.has(`${boost.listingId}:${boost.type}`)) continue;

    // one notice per listing + type, even if several queued boosts ended together
    running.add(`${boost.listingId}:${boost.type}`);
    if (boost.type === BoostType.FEATURED) featuredEnded = true;

    appEvents.emit("boost.expired", toBoostRef(boost));
  }

  if (featuredEnded) await invalidateHomeCache();

  return due.length;
};

/*
 * A day before a run of boosts ends, the seller can top it up.
 */
const sendExpiringBoostNotices = async (now = new Date()) => {
  const soon = new Date(now.getTime() + DAY_MS);

  const boosts = await prisma.listingBoost.findMany({
    where: {
      status: BoostStatus.ACTIVE,
      expiringNotifiedAt: null,
      startsAt: { lte: now },
      endsAt: { gt: now, lte: soon },
      listing: { isDeleted: false, status: ListingStatus.APPROVED },
    },
    take: 200,
    include: {
      listing: {
        select: {
          title: true,
          slug: true,
          sellerId: true,
          featuredUntil: true,
          topSearchUntil: true,
        },
      },
    },
  });

  let sent = 0;

  for (const boost of boosts) {
    const windowEnd = boost.listing[boostWindowField(boost.type)];

    // a queued boost continues the run: nothing is ending
    if (windowEnd && windowEnd.getTime() > boost.endsAt.getTime()) continue;

    const { count } = await prisma.listingBoost.updateMany({
      where: { id: boost.id, expiringNotifiedAt: null },
      data: { expiringNotifiedAt: now },
    });

    if (count === 0) continue;

    appEvents.emit("boost.expiring", toBoostRef(boost));
    sent += 1;
  }

  return sent;
};

export const BoostService = {
  previewBoost,
  createBoostInTx,
  cancelBoostInTx,
  fulfilBoostInvoice,
  announceBoost,
  getBoostPackages,
  getBoostPackagesForAdmin,
  createBoostPackage,
  updateBoostPackage,
  deleteBoostPackage,
  applyBoostCredit,
  getMyBoosts,
  getListingBoosts,
  getAllBoosts,
  cancelBoostByAdmin,
  expireBoosts,
  sendExpiringBoostNotices,
};
