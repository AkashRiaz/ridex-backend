import { TStatsBucket } from "../../helper/statsQuery";

/*
 * 7d / 30d / 90d use daily buckets (same as the dashboards);
 * 12m uses monthly buckets and covers the current month plus the 11 before it.
 */
export type TAnalyticsRangeKey = "7d" | "30d" | "90d" | "12m";

export interface IAnalyticsRange {
  key: TAnalyticsRangeKey;
  bucket: TStatsBucket;
  // number of buckets (days or months)
  buckets: number;
  // local "YYYY-MM-DD" of the first and last day
  fromKey: string;
  toKey: string;
  // UTC instant of local midnight on the first day
  from: Date;
  to: Date;
  // same-length period right before this one
  previousFromKey: string;
  previousFrom: Date;
}

export interface IAnalyticsRangeInfo {
  key: TAnalyticsRangeKey;
  bucket: TStatsBucket;
  from: string;
  to: string;
}

// counters kept per listing per day in listing_daily_stats
export type TStatField = "views" | "saves" | "chats" | "offers" | "testRides";

export type TStatTotals = Record<TStatField, number>;

export type TEngagementTotals = TStatTotals & { sold: number };

export type TEngagementKey = keyof TEngagementTotals;

export interface IFunnelStep {
  key: "views" | "saves" | "chats" | "intent" | "sold";
  label: string;
  count: number;
  // share of the previous step, in percent (null for the first step)
  fromPrevious: number | null;
  // share of the first step, in percent
  fromStart: number;
}

export interface IConversionRates {
  // saves / views
  saveRate: number;
  // chats / views
  chatRate: number;
  // (offers + test rides) / chats
  intentRate: number;
  // sold / chats
  closeRate: number;
}

// one bucketed SUM row from listing_daily_stats
export interface IStatBucketRow extends TStatTotals {
  day: string;
}

export interface IListingAnalyticsRow {
  id: string;
  title: string;
  slug: string;
  status: string;
  price: number;
  viewsCount: number;
  createdAt: Date;
  approvedAt: Date | null;
  soldAt: Date | null;
  coverImage: string | null;
  views: number;
  saves: number;
  chats: number;
  offers: number;
  testRides: number;
  // chats / views in percent
  chatRate: number;
}

export interface IBrandAnalyticsRow {
  id: string;
  name: string;
  slug: string;
  logoUrl: string | null;
  liveListings: number;
  newListings: number;
  sold: number;
  views: number;
  saves: number;
  chats: number;
  medianPrice: number | null;
}
