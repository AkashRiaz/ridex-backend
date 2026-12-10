import { TSitemapType } from "./seo.interface";

// Google allows 50,000 URLs per sitemap; smaller files stay fast to build
export const SITEMAP_PAGE_SIZE = 5000;

export const SITEMAP_TYPES: readonly TSitemapType[] = [
  "listings",
  "dealers",
  "blog",
  "pages",
];

export const isSitemapType = (value: unknown): value is TSitemapType =>
  typeof value === "string" && SITEMAP_TYPES.includes(value as TSitemapType);

// ?page=1 based; anything else falls back to 1
export const parseSitemapPage = (value: unknown) => {
  const page = Number(value);
  return Number.isInteger(page) && page >= 1 ? page : 1;
};

export const countSitemapPages = (
  total: number,
  pageSize = SITEMAP_PAGE_SIZE,
) => Math.ceil(total / pageSize);
