import { Prisma } from "../../generated/prisma/client";
import { config } from "../config";
import { prisma } from "../lib/prisma";
import { redisClient } from "../lib/redis";

/*
 * Shared building blocks for the dashboard overviews and the analytics module:
 * a read-through Redis cache and per-day (or per-month) counts in the platform time zone.
 */

export type TStatsBucket = "day" | "month";

// one row from a daily / monthly GROUP BY
export interface IBucketCountRow {
  day: string;
  count: number;
}

const BUCKET_FORMAT: Record<TStatsBucket, string> = {
  day: "YYYY-MM-DD",
  month: "YYYY-MM",
};

/*
 * Cached reads: a Redis failure never breaks the request.
 */
export const withCache = async <T>(
  key: string,
  compute: () => Promise<T>,
): Promise<T> => {
  const ttl = config.dashboard_cache_seconds;

  if (ttl > 0) {
    try {
      const cached = await redisClient.get(key);
      if (cached) return JSON.parse(cached) as T;
    } catch (error) {
      console.error("Dashboard cache read failed:", error);
    }
  }

  const result = await compute();

  if (ttl > 0) {
    try {
      await redisClient.set(key, JSON.stringify(result), {
        expiration: { type: "EX", value: ttl },
      });
    } catch (error) {
      console.error("Dashboard cache write failed:", error);
    }
  }

  return result;
};

/*
 * Date param for raw SQL. Prisma DateTime columns are `timestamp` holding UTC,
 * so the bound instant is converted to a UTC timestamp before comparing.
 */
export const utcTimestamp = (date: Date) =>
  Prisma.sql`(${date.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;

/*
 * Local "YYYY-MM-DD" (or "YYYY-MM") of a UTC timestamp column.
 */
export const localBucket = (column: Prisma.Sql, bucket: TStatsBucket = "day") =>
  Prisma.sql`to_char((${column} AT TIME ZONE 'UTC') AT TIME ZONE ${config.timezone}, ${BUCKET_FORMAT[bucket]})`;

export const localDay = (column: Prisma.Sql) => localBucket(column, "day");

/*
 * "YYYY-MM-DD" / "YYYY-MM" of a DATE column (already a local day).
 */
export const dateBucket = (column: Prisma.Sql, bucket: TStatsBucket = "day") =>
  Prisma.sql`to_char(${column}, ${BUCKET_FORMAT[bucket]})`;

/*
 * Rows per local day (or month) for one table/column, from `range.from`
 * (and before `range.until` when given).
 * `table`, `column` and `join` are fixed identifiers from the calling service,
 * never user input; values go through bound parameters in `where`.
 */
export const dailyCounts = (
  range: { from: Date; until?: Date },
  source: {
    table: string;
    column: string;
    join?: Prisma.Sql;
    where?: Prisma.Sql;
  },
  bucket: TStatsBucket = "day",
) => {
  const column = Prisma.raw(`t."${source.column}"`);

  return prisma.$queryRaw<IBucketCountRow[]>`
    SELECT ${localBucket(column, bucket)} AS day, COUNT(*)::int AS count
    FROM ${Prisma.raw(source.table)} t
    ${source.join ?? Prisma.empty}
    WHERE ${column} >= ${utcTimestamp(range.from)}
    ${range.until ? Prisma.sql`AND ${column} < ${utcTimestamp(range.until)}` : Prisma.empty}
    ${source.where ?? Prisma.empty}
    GROUP BY 1
  `;
};
