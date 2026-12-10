import { Prisma } from "../../../generated/prisma/client";
import { IHomeSectionQuery } from "./cms.interface";

/*
 * Pure helpers for the CMS: link safety, schedule windows,
 * and turning a saved section query into search params.
 */

export const CMS_HOME_CACHE_KEY = "cms:home";

/*
 * Banner and CTA links: a path on this site ("/listings?brand=yamaha")
 * or an absolute https URL. Never javascript:, data:, protocol-relative "//", or http.
 */
export const isSafeLinkUrl = (value: string) => {
  const trimmed = value.trim();

  if (trimmed.startsWith("/")) {
    return !trimmed.startsWith("//") && !trimmed.startsWith("/\\");
  }

  try {
    const url = new URL(trimmed);
    return url.protocol === "https:" && Boolean(url.hostname);
  } catch {
    return false;
  }
};

// https only (image URLs pasted into SEO fields)
export const isHttpsUrl = (value: string) => {
  try {
    return new URL(value.trim()).protocol === "https:";
  } catch {
    return false;
  }
};

/*
 * Inside the optional [startsAt, endsAt) window.
 */
export const isInSchedule = (
  item: { startsAt: Date | null; endsAt: Date | null },
  now = new Date(),
) =>
  (!item.startsAt || item.startsAt <= now) &&
  (!item.endsAt || item.endsAt > now);

// the same window as a Prisma filter
export const scheduleWhere = (now = new Date()) => ({
  AND: [
    { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
    { OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
  ],
});

/*
 * Saved section query → string params for SearchService.searchListings
 * (page 1, `limit` results; empty values dropped).
 */
export const toSectionSearchParams = (
  query: IHomeSectionQuery,
  limit: number,
): Record<string, string> => {
  const params: Record<string, string> = { page: "1", limit: String(limit) };

  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === "") continue;
    params[key] = String(value);
  }

  return params;
};

/*
 * Prisma Json columns come back as unknown JSON; sections only ever store
 * the validated object, so anything else is treated as "no query".
 */
export const readSectionQuery = (
  value: Prisma.JsonValue | null,
): IHomeSectionQuery | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as IHomeSectionQuery)
    : null;
