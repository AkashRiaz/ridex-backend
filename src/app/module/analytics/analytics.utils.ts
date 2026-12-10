import { Role } from "../../../generated/prisma/enums";
import { config } from "../../config";
import {
  localMidnightToUtc,
  shiftDateKey,
  toLocalDateKey,
} from "../../helper/timeZone";
import { TStatsBucket } from "../../helper/statsQuery";
import { percentChange, toPercent } from "../dashboard/dashboard.utils";
import {
  IAnalyticsRange,
  IAnalyticsRangeInfo,
  IConversionRates,
  IFunnelStep,
  TAnalyticsRangeKey,
  TEngagementTotals,
  TStatField,
  TStatTotals,
} from "./analytics.interface";

/*
 * Pure helpers for the analytics module: ranges (days or months),
 * gap-free series, funnel steps, rates and sort whitelists.
 */

export const ANALYTICS_RANGES: Record<
  TAnalyticsRangeKey,
  { bucket: TStatsBucket; buckets: number }
> = {
  "7d": { bucket: "day", buckets: 7 },
  "30d": { bucket: "day", buckets: 30 },
  "90d": { bucket: "day", buckets: 90 },
  "12m": { bucket: "month", buckets: 12 },
};

export const DEFAULT_ANALYTICS_RANGE: TAnalyticsRangeKey = "30d";

export const STAT_FIELDS: readonly TStatField[] = [
  "views",
  "saves",
  "chats",
  "offers",
  "testRides",
];

export const ENGAGEMENT_KEYS = [...STAT_FIELDS, "sold"] as const;

export const isStatField = (value: unknown): value is TStatField =>
  typeof value === "string" && STAT_FIELDS.includes(value as TStatField);

// ============================================
// Ranges
// ============================================

export const isAnalyticsRange = (value: unknown): value is TAnalyticsRangeKey =>
  typeof value === "string" && Object.hasOwn(ANALYTICS_RANGES, value);

/*
 * "2026-12" + -11 → "2026-01"
 */
export const shiftMonthKey = (monthKey: string, months: number) => {
  const [year, month] = monthKey.split("-").map(Number);
  const index = year * 12 + (month - 1) + months;
  const nextYear = Math.floor(index / 12);
  const nextMonth = (index % 12) + 1;

  return `${nextYear}-${String(nextMonth).padStart(2, "0")}`;
};

/*
 * ?range=7d|30d|90d|12m → the local days it covers, ending today,
 * plus the same-length period before it. Unknown values fall back to 30 days.
 */
export const parseAnalyticsRange = (
  value: unknown,
  now = new Date(),
  timeZone = config.timezone,
): IAnalyticsRange => {
  const key = isAnalyticsRange(value) ? value : DEFAULT_ANALYTICS_RANGE;
  const { bucket, buckets } = ANALYTICS_RANGES[key];
  const toKey = toLocalDateKey(now, timeZone);

  let fromKey: string;
  let previousFromKey: string;

  if (bucket === "month") {
    const fromMonth = shiftMonthKey(toKey.slice(0, 7), -(buckets - 1));
    fromKey = `${fromMonth}-01`;
    previousFromKey = `${shiftMonthKey(fromMonth, -buckets)}-01`;
  } else {
    fromKey = shiftDateKey(toKey, -(buckets - 1));
    previousFromKey = shiftDateKey(fromKey, -buckets);
  }

  return {
    key,
    bucket,
    buckets,
    fromKey,
    toKey,
    from: localMidnightToUtc(fromKey, timeZone),
    to: now,
    previousFromKey,
    previousFrom: localMidnightToUtc(previousFromKey, timeZone),
  };
};

/*
 * Every bucket key of the range, oldest first:
 * "YYYY-MM-DD" for daily ranges, "YYYY-MM" for 12m.
 */
export const listBucketKeys = (
  range: Pick<IAnalyticsRange, "bucket" | "buckets" | "fromKey">,
) =>
  Array.from({ length: range.buckets }, (_, index) =>
    range.bucket === "month"
      ? shiftMonthKey(range.fromKey.slice(0, 7), index)
      : shiftDateKey(range.fromKey, index),
  );

export const toRangeInfo = (range: IAnalyticsRange): IAnalyticsRangeInfo => ({
  key: range.key,
  bucket: range.bucket,
  from: range.fromKey,
  to: range.toKey,
});

// ============================================
// Series
// ============================================

/*
 * Sparse rows (each with a `day` bucket key and numeric columns) → one point
 * per bucket with 0 for empty buckets, keeping only `keys`:
 * fillSeries(range, ["views", "sold"], rows) → [{ date: "2026-11-01", views: 3, sold: 0 }, ...]
 */
export const fillSeries = <TKey extends string>(
  range: Pick<IAnalyticsRange, "bucket" | "buckets" | "fromKey">,
  keys: readonly TKey[],
  ...rowSets: { day: string }[][]
) => {
  const lookup = new Map<string, Record<string, number>>();

  for (const rows of rowSets) {
    for (const row of rows) {
      const point = lookup.get(row.day) ?? {};
      const values = row as Record<string, unknown>;
      for (const key of keys) {
        if (values[key] !== undefined && values[key] !== null) {
          point[key] = (point[key] ?? 0) + Number(values[key]);
        }
      }
      lookup.set(row.day, point);
    }
  }

  return listBucketKeys(range).map((date) => {
    const point = { date } as { date: string } & Record<TKey, number>;
    const values = lookup.get(date);

    for (const key of keys) {
      (point as Record<string, number | string>)[key] = values?.[key] ?? 0;
    }

    return point;
  });
};

export const emptyStatTotals = (): TStatTotals => ({
  views: 0,
  saves: 0,
  chats: 0,
  offers: 0,
  testRides: 0,
});

/*
 * Sums the stat columns of bucketed rows.
 */
export const sumStatRows = (rows: Partial<TStatTotals>[]): TStatTotals => {
  const totals = emptyStatTotals();

  for (const row of rows) {
    for (const field of STAT_FIELDS) {
      totals[field] += Number(row[field] ?? 0);
    }
  }

  return totals;
};

/*
 * Change in percent per engagement key (null when the previous period was 0).
 */
export const compareTotals = (
  current: TEngagementTotals,
  previous: TEngagementTotals,
) =>
  Object.fromEntries(
    ENGAGEMENT_KEYS.map((key) => [
      key,
      percentChange(current[key], previous[key]),
    ]),
  ) as Record<keyof TEngagementTotals, number | null>;

// ============================================
// Funnel and rates
// ============================================

/*
 * Views → Saves → Chats → Offers / test rides → Sold.
 * Counts are events in the range, not unique people, so a later step can be
 * larger than an earlier one; rates are capped at 100%.
 */
export const buildFunnel = (totals: TEngagementTotals): IFunnelStep[] => {
  const steps: Pick<IFunnelStep, "key" | "label" | "count">[] = [
    { key: "views", label: "Views", count: totals.views },
    { key: "saves", label: "Saves", count: totals.saves },
    { key: "chats", label: "Chats", count: totals.chats },
    {
      key: "intent",
      label: "Offers / test rides",
      count: totals.offers + totals.testRides,
    },
    { key: "sold", label: "Sold", count: totals.sold },
  ];

  const first = steps[0].count;

  return steps.map((step, index) => ({
    ...step,
    fromPrevious:
      index === 0
        ? null
        : Math.min(100, toPercent(step.count, steps[index - 1].count)),
    fromStart: index === 0 ? 100 : Math.min(100, toPercent(step.count, first)),
  }));
};

export const buildRates = (totals: TEngagementTotals): IConversionRates => ({
  saveRate: toPercent(totals.saves, totals.views),
  chatRate: toPercent(totals.chats, totals.views),
  intentRate: toPercent(totals.offers + totals.testRides, totals.chats),
  closeRate: toPercent(totals.sold, totals.chats),
});

// ============================================
// Sorting (raw SQL: only whitelisted expressions are interpolated)
// ============================================

export const LISTING_SORT_EXPRESSIONS = {
  views: `COALESCE(st.views, 0)`,
  saves: `COALESCE(st.saves, 0)`,
  chats: `COALESCE(st.chats, 0)`,
  offers: `COALESCE(st.offers, 0)`,
  testRides: `COALESCE(st."testRides", 0)`,
  chatRate: `CASE WHEN COALESCE(st.views, 0) > 0 THEN st.chats::float / st.views ELSE 0 END`,
  viewsCount: `l."viewsCount"`,
  price: `l.price`,
  createdAt: `l."createdAt"`,
} as const;

export const BRAND_SORT_EXPRESSIONS = {
  liveListings: `COALESCE(a.live, 0)`,
  newListings: `COALESCE(a.fresh, 0)`,
  sold: `COALESCE(a.sold, 0)`,
  views: `COALESCE(st.views, 0)`,
  saves: `COALESCE(st.saves, 0)`,
  chats: `COALESCE(st.chats, 0)`,
  medianPrice: `a.median`,
  name: `b.name`,
} as const;

/*
 * Whitelisted ORDER BY: unknown fields fall back to `fallback`,
 * NULLS LAST so brands without a median price sink.
 */
export const resolveSort = <TMap extends Record<string, string>>(
  expressions: TMap,
  sortBy: unknown,
  sortOrder: unknown,
  fallback: keyof TMap,
) => {
  const key = (
    typeof sortBy === "string" && Object.hasOwn(expressions, sortBy)
      ? sortBy
      : fallback
  ) as keyof TMap;
  const direction = sortOrder === "asc" ? "ASC" : "DESC";

  return {
    key,
    direction,
    sql: `${expressions[key]} ${direction} NULLS LAST`,
  };
};

// ============================================
// Access
// ============================================

export const ANALYTICS_ADMIN_ROLES: Role[] = [Role.SUPER_ADMIN, Role.ADMIN];

/*
 * One listing's analytics: admins see every listing; anyone else only listings
 * of the seller they act for (themselves, or their dealer for a manager).
 * actingSellerId comes from resolveActingSellerId (null for admins).
 */
export const canViewListingAnalytics = (
  role: Role,
  listingSellerId: string,
  actingSellerId: string | null,
) =>
  ANALYTICS_ADMIN_ROLES.includes(role) ||
  (actingSellerId !== null && actingSellerId === listingSellerId);

export const analyticsCacheKey = (...parts: string[]) =>
  `analytics:${parts.join(":")}`;
