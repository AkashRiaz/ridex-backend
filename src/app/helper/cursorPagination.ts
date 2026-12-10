import { IQuery } from "../interfaces";

/*
 * Cursor pagination for infinite scroll (community feed, comments, likes).
 * Pages are ordered by (createdAt, id) so rows created at the same moment
 * never repeat or go missing. The cursor is the last row's position,
 * base64url encoded: opaque to clients, and safe in a query string.
 *
 * Response meta: { limit, nextCursor, hasMore } (Part G exception to the
 * page/limit/total meta; admin tables keep the standard meta).
 */

export type TCursor = { createdAt: Date; id: string };

export type TCursorMeta = {
  limit: number;
  nextCursor: string | null;
  hasMore: boolean;
};

const DEFAULT_CURSOR_LIMIT = 10;
const MAX_CURSOR_LIMIT = 30;

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const encodeCursor = (row: TCursor) =>
  Buffer.from(`${row.createdAt.toISOString()}|${row.id}`).toString("base64url");

// null for anything that is not a cursor we made (the list starts over)
export const decodeCursor = (value: unknown): TCursor | null => {
  if (typeof value !== "string" || value.length === 0 || value.length > 200) {
    return null;
  }

  const [iso, id] = Buffer.from(value, "base64url").toString("utf8").split("|");
  const createdAt = new Date(iso ?? "");

  if (!id || !UUID_REGEX.test(id) || Number.isNaN(createdAt.getTime())) {
    return null;
  }

  return { createdAt, id };
};

export const parseCursorLimit = (
  query: IQuery,
  defaultLimit = DEFAULT_CURSOR_LIMIT,
) => {
  const limit = Number.parseInt(String(query.limit ?? ""), 10);

  if (!Number.isFinite(limit) || limit < 1) return defaultLimit;

  return Math.min(limit, MAX_CURSOR_LIMIT);
};

/*
 * Rows after the cursor, for orderBy [{ createdAt: dir }, { id: dir }].
 * `field` names the timestamp column (e.g. a save's createdAt when the
 * list is "saved posts, newest save first").
 */
export const cursorWhere = (
  cursor: TCursor | null,
  direction: "asc" | "desc",
) => {
  if (!cursor) return {};

  const op = direction === "desc" ? "lt" : "gt";

  return {
    OR: [
      { createdAt: { [op]: cursor.createdAt } },
      { createdAt: cursor.createdAt, id: { [op]: cursor.id } },
    ],
  };
};

export const cursorOrderBy = (direction: "asc" | "desc") => [
  { createdAt: direction },
  { id: direction },
];

/*
 * Fetch limit + 1 rows; the extra row only says whether there is more.
 */
export const buildCursorPage = <T extends TCursor>(
  rows: T[],
  limit: number,
) => {
  const hasMore = rows.length > limit;
  const data = hasMore ? rows.slice(0, limit) : rows;
  const last = data.at(-1);

  const meta: TCursorMeta = {
    limit,
    nextCursor: hasMore && last ? encodeCursor(last) : null,
    hasMore,
  };

  return { data, meta };
};
