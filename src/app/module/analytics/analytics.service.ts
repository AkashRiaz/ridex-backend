import httpStatus from "http-status";
import { Prisma } from "../../../generated/prisma/client";
import { ListingStatus, Role } from "../../../generated/prisma/enums";
import { config } from "../../config";
import { resolveActingSellerId } from "../../helper/dealerContext";
import { queryBuilder } from "../../helper/queryBuilder";
import {
  dailyCounts,
  dateBucket,
  localBucket,
  utcTimestamp,
  withCache,
} from "../../helper/statsQuery";
import { toLocalDateKey } from "../../helper/timeZone";
import { IQuery } from "../../interfaces";
import { prisma } from "../../lib/prisma";
import { RequestUser } from "../../middleware/checkAuth";
import { AppError } from "../../utils/AppError";
import { percentChange, toPercent } from "../dashboard/dashboard.utils";
import {
  IAnalyticsRange,
  IBrandAnalyticsRow,
  IListingAnalyticsRow,
  IStatBucketRow,
  TEngagementTotals,
  TStatField,
  TStatTotals,
} from "./analytics.interface";
import {
  ANALYTICS_ADMIN_ROLES,
  BRAND_SORT_EXPRESSIONS,
  ENGAGEMENT_KEYS,
  LISTING_SORT_EXPRESSIONS,
  analyticsCacheKey,
  buildFunnel,
  buildRates,
  canViewListingAnalytics,
  compareTotals,
  emptyStatTotals,
  fillSeries,
  isStatField,
  parseAnalyticsRange,
  resolveSort,
  sumStatRows,
  toRangeInfo,
} from "./analytics.utils";

const DAY_MS = 24 * 60 * 60 * 1000;

const STAT_COLUMNS: Record<TStatField, string> = {
  views: `"views"`,
  saves: `"saves"`,
  chats: `"chats"`,
  offers: `"offers"`,
  testRides: `"testRides"`,
};

// ============================================
// Recording (called by events/analyticsHandlers.ts)
// ============================================

/*
 * +1 on one counter of a listing's row for the local day of `at`.
 * One atomic upsert, so parallel events never lose a count.
 */
const recordListingStat = async (
  listingId: string,
  field: TStatField,
  at = new Date(),
) => {
  if (!isStatField(field)) return;

  const column = Prisma.raw(STAT_COLUMNS[field]);
  const day = toLocalDateKey(at, config.timezone);

  await prisma.$executeRaw`
    INSERT INTO listing_daily_stats ("id", "listingId", "day", ${column}, "createdAt", "updatedAt")
    VALUES (gen_random_uuid(), ${listingId}, ${day}::date, 1, (now() AT TIME ZONE 'UTC'), (now() AT TIME ZONE 'UTC'))
    ON CONFLICT ("listingId", "day")
    DO UPDATE SET ${column} = listing_daily_stats.${column} + 1, "updatedAt" = (now() AT TIME ZONE 'UTC')
  `;
};

/*
 * Rebuilds saves / chats / offers / test rides per listing per local day
 * from the source tables (wishlist_items, conversations, opening offers, test_rides).
 * Views have no history before tracking started and are never touched.
 * Safe to run again: a count only goes up (GREATEST), so live counts are kept
 * (e.g. saves that were later removed from a wishlist).
 * Returns the number of rows inserted or updated.
 */
const backfillListingStats = async () => {
  const day = (alias: string) =>
    localBucket(Prisma.raw(`${alias}."createdAt"`), "day");
  const now = Prisma.sql`(now() AT TIME ZONE 'UTC')`;

  return prisma.$executeRaw`
    WITH src AS (
      SELECT w."listingId", ${day("w")} AS day, 'saves' AS kind FROM wishlist_items w
      UNION ALL
      SELECT c."listingId", ${day("c")}, 'chats' FROM conversations c
      UNION ALL
      SELECT o."listingId", ${day("o")}, 'offers' FROM offers o WHERE o."parentOfferId" IS NULL
      UNION ALL
      SELECT r."listingId", ${day("r")}, 'testRides' FROM test_rides r
    ),
    agg AS (
      SELECT src."listingId", src.day::date AS day,
        COUNT(*) FILTER (WHERE kind = 'saves')::int AS saves,
        COUNT(*) FILTER (WHERE kind = 'chats')::int AS chats,
        COUNT(*) FILTER (WHERE kind = 'offers')::int AS offers,
        COUNT(*) FILTER (WHERE kind = 'testRides')::int AS "testRides"
      FROM src
      GROUP BY 1, 2
    )
    INSERT INTO listing_daily_stats ("id", "listingId", "day", "saves", "chats", "offers", "testRides", "createdAt", "updatedAt")
    SELECT gen_random_uuid(), agg."listingId", agg.day, agg.saves, agg.chats, agg.offers, agg."testRides", ${now}, ${now}
    FROM agg
    ON CONFLICT ("listingId", "day") DO UPDATE SET
      "saves" = GREATEST(listing_daily_stats."saves", EXCLUDED."saves"),
      "chats" = GREATEST(listing_daily_stats."chats", EXCLUDED."chats"),
      "offers" = GREATEST(listing_daily_stats."offers", EXCLUDED."offers"),
      "testRides" = GREATEST(listing_daily_stats."testRides", EXCLUDED."testRides"),
      "updatedAt" = ${now}
  `;
};

// ============================================
// Shared queries
// ============================================

/*
 * Which listings a query covers.
 * - stats: extra WHERE on `s` (listing_daily_stats) joined to `l` (listings)
 * - listings: the same scope for `t` (listings) in dailyCounts
 * - where: the same scope as a Prisma filter
 */
type TScope = {
  stats: Prisma.Sql;
  listings: Prisma.Sql;
  where: Prisma.ListingWhereInput;
};

const sellerScope = (sellerId: string): TScope => ({
  stats: Prisma.sql`AND l."sellerId" = ${sellerId} AND l."isDeleted" = false`,
  listings: Prisma.sql`AND t."sellerId" = ${sellerId} AND t."isDeleted" = false`,
  where: { sellerId, isDeleted: false },
});

const listingScope = (listingId: string): TScope => ({
  stats: Prisma.sql`AND s."listingId" = ${listingId}`,
  listings: Prisma.sql`AND t."id" = ${listingId}`,
  where: { id: listingId },
});

const platformScope = (): TScope => ({
  stats: Prisma.empty,
  listings: Prisma.sql`AND t."isDeleted" = false`,
  where: { isDeleted: false },
});

const statSums = Prisma.sql`
  COALESCE(SUM(s."views"), 0)::int AS "views",
  COALESCE(SUM(s."saves"), 0)::int AS "saves",
  COALESCE(SUM(s."chats"), 0)::int AS "chats",
  COALESCE(SUM(s."offers"), 0)::int AS "offers",
  COALESCE(SUM(s."testRides"), 0)::int AS "testRides"
`;

const statBucketRows = (range: IAnalyticsRange, scope: TScope) =>
  prisma.$queryRaw<IStatBucketRow[]>`
    SELECT ${dateBucket(Prisma.sql`s."day"`, range.bucket)} AS day, ${statSums}
    FROM listing_daily_stats s
    JOIN listings l ON l."id" = s."listingId"
    WHERE s."day" >= ${range.fromKey}::date AND s."day" <= ${range.toKey}::date
    ${scope.stats}
    GROUP BY 1
  `;

const previousStatTotals = async (range: IAnalyticsRange, scope: TScope) => {
  const [row] = await prisma.$queryRaw<TStatTotals[]>`
    SELECT ${statSums}
    FROM listing_daily_stats s
    JOIN listings l ON l."id" = s."listingId"
    WHERE s."day" >= ${range.previousFromKey}::date AND s."day" < ${range.fromKey}::date
    ${scope.stats}
  `;

  return row ?? emptyStatTotals();
};

/*
 * Totals, change vs the previous period, rates, funnel and series
 * (views, saves, chats, offers, test rides from the daily stats; sold from listings.soldAt).
 */
const getEngagement = async (range: IAnalyticsRange, scope: TScope) => {
  const [bucketRows, previousStats, soldRows, previousSold] = await Promise.all(
    [
      statBucketRows(range, scope),
      previousStatTotals(range, scope),
      dailyCounts(
        range,
        { table: "listings", column: "soldAt", where: scope.listings },
        range.bucket,
      ),
      prisma.listing.count({
        where: {
          ...scope.where,
          soldAt: { gte: range.previousFrom, lt: range.from },
        },
      }),
    ],
  );

  const totals: TEngagementTotals = {
    ...sumStatRows(bucketRows),
    sold: soldRows.reduce((sum, row) => sum + Number(row.count), 0),
  };
  const previous: TEngagementTotals = {
    ...sumStatRows([previousStats]),
    sold: previousSold,
  };

  return {
    totals,
    previous,
    changes: compareTotals(totals, previous),
    rates: buildRates(totals),
    funnel: buildFunnel(totals),
    series: fillSeries(
      range,
      ENGAGEMENT_KEYS,
      bucketRows,
      soldRows.map((row) => ({ day: row.day, sold: row.count })),
    ),
  };
};

/*
 * The first day views were recorded (views before it exist only as
 * the lifetime listings.viewsCount).
 */
const getTrackingSince = async () => {
  const [row] = await prisma.$queryRaw<{ day: string | null }[]>`
    SELECT to_char(MIN(s."day"), 'YYYY-MM-DD') AS day
    FROM listing_daily_stats s
    WHERE s."views" > 0
  `;

  return row?.day ?? null;
};

const escapeLike = (value: string) => value.replace(/[\\%_]/g, "\\$&");

// ============================================
// Per-listing table (seller / dealer)
// ============================================

const getListingRows = async (
  sellerId: string,
  range: IAnalyticsRange,
  query: IQuery,
) => {
  const { page, limit, skip } = queryBuilder.buildPagination(query, 10);
  const sort = resolveSort(
    LISTING_SORT_EXPRESSIONS,
    query.sortBy,
    query.sortOrder,
    "views",
  );

  const status =
    typeof query.status === "string" &&
    (Object.values(ListingStatus) as string[]).includes(query.status)
      ? (query.status as ListingStatus)
      : undefined;
  const searchTerm =
    typeof query.searchTerm === "string" ? query.searchTerm.trim() : "";

  const conditions: Prisma.Sql[] = [
    Prisma.sql`l."sellerId" = ${sellerId}`,
    Prisma.sql`l."isDeleted" = false`,
  ];
  if (status) {
    conditions.push(Prisma.sql`l."status" = ${status}::"ListingStatus"`);
  }
  if (searchTerm) {
    conditions.push(
      Prisma.sql`l."title" ILIKE ${`%${escapeLike(searchTerm)}%`}`,
    );
  }

  const [rows, total] = await Promise.all([
    prisma.$queryRaw<Omit<IListingAnalyticsRow, "coverImage" | "chatRate">[]>`
      WITH st AS (
        SELECT s."listingId", ${statSums}
        FROM listing_daily_stats s
        JOIN listings l ON l."id" = s."listingId" AND l."sellerId" = ${sellerId}
        WHERE s."day" >= ${range.fromKey}::date AND s."day" <= ${range.toKey}::date
        GROUP BY 1
      )
      SELECT l."id", l."title", l."slug", l."status"::text AS "status",
        l."price"::float AS "price", l."viewsCount", l."createdAt", l."approvedAt", l."soldAt",
        COALESCE(st."views", 0)::int AS "views",
        COALESCE(st."saves", 0)::int AS "saves",
        COALESCE(st."chats", 0)::int AS "chats",
        COALESCE(st."offers", 0)::int AS "offers",
        COALESCE(st."testRides", 0)::int AS "testRides"
      FROM listings l
      LEFT JOIN st ON st."listingId" = l."id"
      WHERE ${Prisma.join(conditions, " AND ")}
      ORDER BY ${Prisma.raw(sort.sql)}, l."createdAt" DESC
      LIMIT ${limit} OFFSET ${skip}
    `,
    // same conditions as the rows (ILIKE with escaped wildcards)
    prisma.$queryRaw<{ total: number }[]>`
      SELECT COUNT(*)::int AS "total"
      FROM listings l
      WHERE ${Prisma.join(conditions, " AND ")}
    `,
  ]);

  const covers = await prisma.listingImage.findMany({
    where: { listingId: { in: rows.map((row) => row.id) }, isCover: true },
    select: { listingId: true, url: true },
  });
  const coverOf = new Map(covers.map((cover) => [cover.listingId, cover.url]));

  const data: IListingAnalyticsRow[] = rows.map((row) => ({
    ...row,
    coverImage: coverOf.get(row.id) ?? null,
    chatRate: toPercent(row.chats, row.views),
  }));

  return {
    data,
    meta: queryBuilder.buildMeta(page, limit, total[0]?.total ?? 0),
  };
};

// ============================================
// Seller / dealer
// ============================================

const getMyAnalyticsOverview = async (
  viewer: RequestUser,
  rangeValue: unknown,
) => {
  const sellerId = await resolveActingSellerId(viewer);
  const range = parseAnalyticsRange(rangeValue);
  const scope = sellerScope(sellerId);

  const [engagement, lifetime, statusGroups, topListings, trackingSince] =
    await Promise.all([
      getEngagement(range, scope),
      prisma.listing.aggregate({
        where: scope.where,
        _sum: { viewsCount: true },
      }),
      prisma.listing.groupBy({
        by: ["status"],
        where: scope.where,
        _count: { _all: true },
      }),
      getListingRows(sellerId, range, {
        sortBy: "views",
        limit: "5",
        status: ListingStatus.APPROVED,
      }),
      getTrackingSince(),
    ]);

  const countOf = (status: ListingStatus) =>
    statusGroups.find((group) => group.status === status)?._count._all ?? 0;

  return {
    range: toRangeInfo(range),
    generatedAt: new Date().toISOString(),
    trackingSince,
    ...engagement,
    listings: {
      live: countOf(ListingStatus.APPROVED),
      sold: countOf(ListingStatus.SOLD),
      lifetimeViews: lifetime._sum.viewsCount ?? 0,
    },
    topListings: topListings.data,
  };
};

const getMyListingAnalytics = async (viewer: RequestUser, query: IQuery) => {
  const sellerId = await resolveActingSellerId(viewer);
  const range = parseAnalyticsRange(query.range);

  return getListingRows(sellerId, range, query);
};

// ============================================
// One listing (owner, dealer manager, admin)
// ============================================

const getListingAnalytics = async (
  listingId: string,
  viewer: RequestUser,
  rangeValue: unknown,
) => {
  const listing = await prisma.listing.findFirst({
    where: { id: listingId, isDeleted: false },
    select: {
      id: true,
      title: true,
      slug: true,
      status: true,
      price: true,
      viewsCount: true,
      sellerId: true,
      createdAt: true,
      approvedAt: true,
      soldAt: true,
      expiresAt: true,
      seller: { select: { id: true, name: true } },
      images: { where: { isCover: true }, take: 1, select: { url: true } },
      _count: {
        select: {
          wishlistItems: true,
          conversations: true,
          offers: { where: { parentOfferId: null } },
          testRides: true,
        },
      },
    },
  });

  if (!listing) {
    throw new AppError(httpStatus.NOT_FOUND, "Listing not found");
  }

  // admins see every listing; sellers, dealers and managers only their own
  const actingSellerId = ANALYTICS_ADMIN_ROLES.includes(viewer.role)
    ? null
    : await resolveActingSellerId(viewer);

  if (!canViewListingAnalytics(viewer.role, listing.sellerId, actingSellerId)) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "You can only view analytics for your own listings",
    );
  }

  const range = parseAnalyticsRange(rangeValue);

  const [engagement, sellerRows, trackingSince] = await Promise.all([
    getEngagement(range, listingScope(listing.id)),
    prisma.$queryRaw<(TStatTotals & { listings: number })[]>`
      SELECT COUNT(DISTINCT l."id")::int AS "listings", ${statSums}
      FROM listings l
      LEFT JOIN listing_daily_stats s ON s."listingId" = l."id"
        AND s."day" >= ${range.fromKey}::date AND s."day" <= ${range.toKey}::date
      WHERE l."sellerId" = ${listing.sellerId} AND l."isDeleted" = false
        AND l."status" IN ('APPROVED', 'SOLD')
    `,
    getTrackingSince(),
  ]);

  const seller = sellerRows[0];
  const average = (value: number) =>
    seller && seller.listings > 0
      ? Math.round((value / seller.listings) * 10) / 10
      : 0;

  const { images, _count, price, ...rest } = listing;
  const liveUntil = listing.soldAt ?? new Date();

  return {
    range: toRangeInfo(range),
    generatedAt: new Date().toISOString(),
    trackingSince,
    listing: {
      ...rest,
      price: Number(price),
      coverImage: images[0]?.url ?? null,
      daysLive: listing.approvedAt
        ? Math.max(
            0,
            Math.floor(
              (liveUntil.getTime() - listing.approvedAt.getTime()) / DAY_MS,
            ),
          )
        : null,
    },
    lifetime: {
      views: listing.viewsCount,
      saves: _count.wishlistItems,
      chats: _count.conversations,
      offers: _count.offers,
      testRides: _count.testRides,
    },
    // the seller's average per live or sold listing over the same range
    sellerAverage: {
      listings: seller?.listings ?? 0,
      views: average(seller?.views ?? 0),
      saves: average(seller?.saves ?? 0),
      chats: average(seller?.chats ?? 0),
      offers: average(seller?.offers ?? 0),
      testRides: average(seller?.testRides ?? 0),
    },
    ...engagement,
  };
};

// ============================================
// Platform (admin / super admin)
// ============================================

const getPlatformOverview = async (rangeValue: unknown) => {
  const range = parseAnalyticsRange(rangeValue);

  return withCache(analyticsCacheKey("platform", range.key), async () => {
    const userCreated = localBucket(Prisma.raw(`t."createdAt"`), range.bucket);
    const scope = platformScope();
    const notDeleted = { isDeleted: false };

    const [
      userRows,
      previousNewUsers,
      totalUsers,
      activeUsers,
      usersByRole,
      submittedRows,
      approvedRows,
      soldRows,
      expiredRows,
      previousSubmitted,
      liveByType,
      liveByDivision,
      medianRows,
      engagement,
      trackingSince,
    ] = await Promise.all([
      prisma.$queryRaw<
        {
          day: string;
          buyers: number;
          sellers: number;
          dealers: number;
          others: number;
        }[]
      >`
        SELECT ${userCreated} AS day,
          COUNT(*) FILTER (WHERE t."role" = 'BUYER')::int AS "buyers",
          COUNT(*) FILTER (WHERE t."role" = 'SELLER')::int AS "sellers",
          COUNT(*) FILTER (WHERE t."role" IN ('DEALER', 'DEALER_STAFF'))::int AS "dealers",
          COUNT(*) FILTER (WHERE t."role" NOT IN ('BUYER', 'SELLER', 'DEALER', 'DEALER_STAFF'))::int AS "others"
        FROM users t
        WHERE t."createdAt" >= ${utcTimestamp(range.from)} AND t."isDeleted" = false
        GROUP BY 1
      `,
      prisma.user.count({
        where: {
          ...notDeleted,
          createdAt: { gte: range.previousFrom, lt: range.from },
        },
      }),
      prisma.user.count({ where: notDeleted }),
      prisma.user.count({
        where: { ...notDeleted, lastLoginAt: { gte: range.from } },
      }),
      prisma.user.groupBy({
        by: ["role"],
        where: notDeleted,
        _count: { _all: true },
      }),
      dailyCounts(
        range,
        { table: "listings", column: "submittedAt", where: scope.listings },
        range.bucket,
      ),
      dailyCounts(
        range,
        { table: "listings", column: "approvedAt", where: scope.listings },
        range.bucket,
      ),
      dailyCounts(
        range,
        { table: "listings", column: "soldAt", where: scope.listings },
        range.bucket,
      ),
      dailyCounts(
        { from: range.from, until: range.to },
        {
          table: "listings",
          column: "expiresAt",
          where: Prisma.sql`AND t."isDeleted" = false AND t."status" = 'EXPIRED'`,
        },
        range.bucket,
      ),
      prisma.listing.count({
        where: {
          ...notDeleted,
          submittedAt: { gte: range.previousFrom, lt: range.from },
        },
      }),
      prisma.listing.groupBy({
        by: ["vehicleTypeId"],
        where: { ...notDeleted, status: ListingStatus.APPROVED },
        _count: { _all: true },
      }),
      prisma.listing.groupBy({
        by: ["division"],
        where: {
          ...notDeleted,
          status: ListingStatus.APPROVED,
          division: { not: "" },
        },
        _count: { _all: true },
        orderBy: { _count: { division: "desc" } },
        take: 8,
      }),
      prisma.$queryRaw<{ days: number | null }[]>`
        SELECT (percentile_cont(0.5) WITHIN GROUP (
          ORDER BY EXTRACT(EPOCH FROM ("soldAt" - "approvedAt")) / 86400
        ))::float AS days
        FROM listings
        WHERE "soldAt" >= ${utcTimestamp(range.from)}
          AND "approvedAt" IS NOT NULL
          AND "soldAt" >= "approvedAt"
          AND "isDeleted" = false
      `,
      getEngagement(range, scope),
      getTrackingSince(),
    ]);

    const vehicleTypes = await prisma.vehicleType.findMany({
      where: { id: { in: liveByType.map((group) => group.vehicleTypeId) } },
      select: { id: true, name: true },
    });
    const typeName = new Map(vehicleTypes.map((type) => [type.id, type.name]));

    const sumRows = (rows: { count: number }[]) =>
      rows.reduce((sum, row) => sum + Number(row.count), 0);
    const asColumn = (rows: { day: string; count: number }[], key: string) =>
      rows.map((row) => ({ day: row.day, [key]: row.count }));

    const newUsers = userRows.reduce(
      (sum, row) => sum + row.buyers + row.sellers + row.dealers + row.others,
      0,
    );
    const submitted = sumRows(submittedRows);
    const sold = sumRows(soldRows);
    const expired = sumRows(expiredRows);
    const median = medianRows[0]?.days;

    return {
      range: toRangeInfo(range),
      generatedAt: new Date().toISOString(),
      trackingSince,
      users: {
        total: totalUsers,
        newInRange: newUsers,
        change: percentChange(newUsers, previousNewUsers),
        activeInRange: activeUsers,
        byRole: Object.fromEntries(
          Object.values(Role).map((role) => [
            role,
            usersByRole.find((group) => group.role === role)?._count._all ?? 0,
          ]),
        ) as Record<Role, number>,
        series: fillSeries(
          range,
          ["buyers", "sellers", "dealers", "others"] as const,
          userRows,
        ),
      },
      listings: {
        submitted,
        submittedChange: percentChange(submitted, previousSubmitted),
        approved: sumRows(approvedRows),
        sold,
        expired,
        // sold out of the listings that left the market (sold or expired) in the range
        sellThroughRate: toPercent(sold, sold + expired),
        medianDaysToSell:
          median === null || median === undefined
            ? null
            : Math.round(median * 10) / 10,
        series: fillSeries(
          range,
          ["submitted", "approved", "sold", "expired"] as const,
          asColumn(submittedRows, "submitted"),
          asColumn(approvedRows, "approved"),
          asColumn(soldRows, "sold"),
          asColumn(expiredRows, "expired"),
        ),
        byVehicleType: liveByType
          .map((group) => ({
            id: group.vehicleTypeId,
            label: typeName.get(group.vehicleTypeId) ?? "Unknown",
            count: group._count._all,
          }))
          .sort((a, b) => b.count - a.count),
        byDivision: liveByDivision.map((group) => ({
          label: group.division,
          count: group._count._all,
        })),
      },
      engagement,
    };
  });
};

/*
 * Money collected through real gateways (INTERNAL = nothing charged is left out,
 * same rule as PaymentService.sumCollected), refunds by refund date.
 */
const getPlatformRevenue = async (rangeValue: unknown) => {
  const range = parseAnalyticsRange(rangeValue);

  return withCache(analyticsCacheKey("revenue", range.key), async () => {
    const paidBucket = localBucket(Prisma.raw(`p."paidAt"`), range.bucket);
    const refundBucket = localBucket(
      Prisma.raw(`p."refundedAt"`),
      range.bucket,
    );
    const collectedWhere = Prisma.sql`
      p."status" IN ('COMPLETED', 'REFUNDED') AND p."gateway" <> 'INTERNAL'
    `;

    const [
      collectedRows,
      refundRows,
      totalsRows,
      previousRows,
      gatewayRows,
      planRows,
    ] = await Promise.all([
      prisma.$queryRaw<
        {
          day: string;
          subscriptions: number;
          boosts: number;
          payments: number;
        }[]
      >`
        SELECT ${paidBucket} AS day,
          COALESCE(SUM(p."amount") FILTER (WHERE i."purpose" = 'SUBSCRIPTION'), 0)::float AS "subscriptions",
          COALESCE(SUM(p."amount") FILTER (WHERE i."purpose" = 'BOOST'), 0)::float AS "boosts",
          COUNT(*)::int AS "payments"
        FROM payments p
        JOIN invoices i ON i."id" = p."invoiceId"
        WHERE ${collectedWhere} AND p."paidAt" >= ${utcTimestamp(range.from)}
        GROUP BY 1
      `,
      prisma.$queryRaw<{ day: string; refunded: number }[]>`
        SELECT ${refundBucket} AS day, COALESCE(SUM(p."refundAmount"), 0)::float AS "refunded"
        FROM payments p
        WHERE p."status" = 'REFUNDED' AND p."refundedAt" >= ${utcTimestamp(range.from)}
        GROUP BY 1
      `,
      prisma.$queryRaw<
        { collected: number; payments: number; payingUsers: number }[]
      >`
        SELECT COALESCE(SUM(p."amount"), 0)::float AS "collected",
          COUNT(*)::int AS "payments",
          COUNT(DISTINCT p."userId")::int AS "payingUsers"
        FROM payments p
        WHERE ${collectedWhere} AND p."paidAt" >= ${utcTimestamp(range.from)}
      `,
      prisma.$queryRaw<{ collected: number }[]>`
        SELECT COALESCE(SUM(p."amount"), 0)::float AS "collected"
        FROM payments p
        WHERE ${collectedWhere}
          AND p."paidAt" >= ${utcTimestamp(range.previousFrom)}
          AND p."paidAt" < ${utcTimestamp(range.from)}
      `,
      prisma.$queryRaw<{ label: string; amount: number; count: number }[]>`
        SELECT p."gateway"::text AS "label",
          COALESCE(SUM(p."amount"), 0)::float AS "amount",
          COUNT(*)::int AS "count"
        FROM payments p
        WHERE ${collectedWhere} AND p."paidAt" >= ${utcTimestamp(range.from)}
        GROUP BY 1
        ORDER BY 2 DESC
      `,
      prisma.$queryRaw<
        { id: string; label: string; amount: number; count: number }[]
      >`
        SELECT pl."id", pl."name" AS "label",
          COALESCE(SUM(p."amount"), 0)::float AS "amount",
          COUNT(*)::int AS "count"
        FROM payments p
        JOIN invoices i ON i."id" = p."invoiceId"
        JOIN plans pl ON pl."id" = i."planId"
        WHERE ${collectedWhere} AND p."paidAt" >= ${utcTimestamp(range.from)}
          AND i."purpose" = 'SUBSCRIPTION'
        GROUP BY 1, 2
        ORDER BY 3 DESC
      `,
    ]);

    const round = (value: number) => Math.round(value * 100) / 100;
    const totals = totalsRows[0] ?? {
      collected: 0,
      payments: 0,
      payingUsers: 0,
    };
    const subscriptions = collectedRows.reduce(
      (sum, row) => sum + row.subscriptions,
      0,
    );
    const boosts = collectedRows.reduce((sum, row) => sum + row.boosts, 0);
    const refunded = refundRows.reduce((sum, row) => sum + row.refunded, 0);
    const previousCollected = previousRows[0]?.collected ?? 0;

    return {
      range: toRangeInfo(range),
      generatedAt: new Date().toISOString(),
      currency: config.currency,
      totals: {
        collected: round(totals.collected),
        refunded: round(refunded),
        net: round(totals.collected - refunded),
        payments: totals.payments,
        payingUsers: totals.payingUsers,
        // average revenue per paying user
        arppu:
          totals.payingUsers > 0
            ? round(totals.collected / totals.payingUsers)
            : 0,
        change: percentChange(totals.collected, previousCollected),
      },
      byPurpose: {
        subscriptions: round(subscriptions),
        boosts: round(boosts),
      },
      byGateway: gatewayRows.map((row) => ({
        ...row,
        amount: round(row.amount),
      })),
      byPlan: planRows.map((row) => ({ ...row, amount: round(row.amount) })),
      series: fillSeries(
        range,
        ["subscriptions", "boosts", "refunded", "payments"] as const,
        collectedRows,
        refundRows,
      ).map((point) => ({
        ...point,
        subscriptions: round(point.subscriptions),
        boosts: round(point.boosts),
        refunded: round(point.refunded),
      })),
    };
  });
};

/*
 * Brands ranked by supply (live, new, sold, median price) and demand
 * (views, saves, chats in the range). Brands without listings are left out.
 */
const getBrandAnalytics = async (query: IQuery) => {
  const range = parseAnalyticsRange(query.range);
  const { page, limit, skip } = queryBuilder.buildPagination(query, 10);
  const sort = resolveSort(
    BRAND_SORT_EXPRESSIONS,
    query.sortBy,
    query.sortOrder,
    "views",
  );
  const vehicleTypeId =
    typeof query.vehicleTypeId === "string" && query.vehicleTypeId
      ? query.vehicleTypeId
      : null;
  const searchTerm =
    typeof query.searchTerm === "string" ? query.searchTerm.trim() : "";

  const cacheKey = analyticsCacheKey(
    "brands",
    range.key,
    String(sort.key),
    sort.direction,
    String(page),
    String(limit),
    vehicleTypeId ?? "all",
    searchTerm.toLowerCase(),
  );

  return withCache(cacheKey, async () => {
    const base = Prisma.sql`
      WITH l AS (
        SELECT "id", "brandId", "status", "price", "submittedAt", "soldAt"
        FROM listings
        WHERE "isDeleted" = false
        ${vehicleTypeId ? Prisma.sql`AND "vehicleTypeId" = ${vehicleTypeId}` : Prisma.empty}
      ),
      a AS (
        SELECT l."brandId",
          COUNT(*) FILTER (WHERE l."status" = 'APPROVED')::int AS live,
          COUNT(*) FILTER (WHERE l."submittedAt" >= ${utcTimestamp(range.from)})::int AS fresh,
          COUNT(*) FILTER (WHERE l."soldAt" >= ${utcTimestamp(range.from)})::int AS sold,
          (percentile_cont(0.5) WITHIN GROUP (ORDER BY l."price")
            FILTER (WHERE l."status" = 'APPROVED'))::float AS median
        FROM l
        GROUP BY 1
      ),
      st AS (
        SELECT l."brandId",
          SUM(s."views")::int AS views,
          SUM(s."saves")::int AS saves,
          SUM(s."chats")::int AS chats
        FROM listing_daily_stats s
        JOIN l ON l."id" = s."listingId"
        WHERE s."day" >= ${range.fromKey}::date AND s."day" <= ${range.toKey}::date
        GROUP BY 1
      )
    `;
    const filter = searchTerm
      ? Prisma.sql`WHERE b."name" ILIKE ${`%${escapeLike(searchTerm)}%`}`
      : Prisma.empty;

    const [rows, countRows] = await Promise.all([
      prisma.$queryRaw<IBrandAnalyticsRow[]>`
        ${base}
        SELECT b."id", b."name", b."slug", b."logoUrl",
          COALESCE(a.live, 0)::int AS "liveListings",
          COALESCE(a.fresh, 0)::int AS "newListings",
          COALESCE(a.sold, 0)::int AS "sold",
          COALESCE(st.views, 0)::int AS "views",
          COALESCE(st.saves, 0)::int AS "saves",
          COALESCE(st.chats, 0)::int AS "chats",
          a.median AS "medianPrice"
        FROM brands b
        JOIN a ON a."brandId" = b."id"
        LEFT JOIN st ON st."brandId" = b."id"
        ${filter}
        ORDER BY ${Prisma.raw(sort.sql)}, b."name" ASC
        LIMIT ${limit} OFFSET ${skip}
      `,
      prisma.$queryRaw<{ total: number }[]>`
        ${base}
        SELECT COUNT(*)::int AS "total"
        FROM brands b
        JOIN a ON a."brandId" = b."id"
        ${filter}
      `,
    ]);

    return {
      data: rows.map((row) => ({
        ...row,
        medianPrice:
          row.medianPrice === null ? null : Math.round(row.medianPrice),
      })),
      meta: queryBuilder.buildMeta(page, limit, countRows[0]?.total ?? 0),
    };
  });
};

export const AnalyticsService = {
  recordListingStat,
  backfillListingStats,
  getMyAnalyticsOverview,
  getMyListingAnalytics,
  getListingAnalytics,
  getPlatformOverview,
  getPlatformRevenue,
  getBrandAnalytics,
};
