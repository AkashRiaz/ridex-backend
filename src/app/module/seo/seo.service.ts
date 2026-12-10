import httpStatus from "http-status";
import { ContentStatus, ListingStatus } from "../../../generated/prisma/enums";
import { prisma } from "../../lib/prisma";
import { AppError } from "../../utils/AppError";
import { publicPostWhere } from "../blog/blog.utils";
import { ISitemapEntry, ISitemapIndex, TSitemapType } from "./seo.interface";
import {
  SITEMAP_PAGE_SIZE,
  countSitemapPages,
  isSitemapType,
  parseSitemapPage,
} from "./seo.utils";

/*
 * Only indexable public URLs: live listings, active dealer storefronts,
 * public blog posts and published pages (noIndex left out).
 * Sold/expired listings and seller profiles are not submitted.
 */
const liveListingWhere = { status: ListingStatus.APPROVED, isDeleted: false };
const activeDealerWhere = { isActive: true };
const publishedPageWhere = { status: ContentStatus.PUBLISHED, noIndex: false };
const indexablePostWhere = () => ({ ...publicPostWhere(), noIndex: false });

const getSitemapIndex = async (): Promise<ISitemapIndex> => {
  const [listings, dealers, blog, pages] = await Promise.all([
    prisma.listing.count({ where: liveListingWhere }),
    prisma.dealer.count({ where: activeDealerWhere }),
    prisma.blogPost.count({ where: indexablePostWhere() }),
    prisma.cmsPage.count({ where: publishedPageWhere }),
  ]);

  return {
    pageSize: SITEMAP_PAGE_SIZE,
    pages: {
      listings: countSitemapPages(listings),
      dealers: countSitemapPages(dealers),
      blog: countSitemapPages(blog),
      pages: countSitemapPages(pages),
    },
  };
};

const readEntries = async (
  type: TSitemapType,
  skip: number,
  take: number,
): Promise<ISitemapEntry[]> => {
  switch (type) {
    case "listings": {
      const listings = await prisma.listing.findMany({
        where: liveListingWhere,
        orderBy: { id: "asc" },
        skip,
        take,
        select: {
          slug: true,
          updatedAt: true,
          images: {
            orderBy: [{ isCover: "desc" }, { sortOrder: "asc" }],
            take: 1,
            select: { url: true },
          },
        },
      });

      return listings.map((listing) => ({
        path: `/listings/${listing.slug}`,
        lastModified: listing.updatedAt,
        images: listing.images.map((image) => image.url),
      }));
    }

    case "dealers": {
      const dealers = await prisma.dealer.findMany({
        where: activeDealerWhere,
        orderBy: { id: "asc" },
        skip,
        take,
        select: { slug: true, updatedAt: true, coverUrl: true, logoUrl: true },
      });

      return dealers.map((dealer) => ({
        path: `/dealers/${dealer.slug}`,
        lastModified: dealer.updatedAt,
        images: [dealer.coverUrl ?? dealer.logoUrl].filter(
          (url): url is string => Boolean(url),
        ),
      }));
    }

    case "blog": {
      const posts = await prisma.blogPost.findMany({
        where: indexablePostWhere(),
        orderBy: { id: "asc" },
        skip,
        take,
        select: { slug: true, updatedAt: true, coverImageUrl: true },
      });

      return posts.map((post) => ({
        path: `/blog/${post.slug}`,
        lastModified: post.updatedAt,
        images: post.coverImageUrl ? [post.coverImageUrl] : [],
      }));
    }

    case "pages": {
      const pages = await prisma.cmsPage.findMany({
        where: publishedPageWhere,
        orderBy: { id: "asc" },
        skip,
        take,
        select: { slug: true, updatedAt: true },
      });

      return pages.map((page) => ({
        path: `/pages/${page.slug}`,
        lastModified: page.updatedAt,
      }));
    }
  }
};

const getSitemapEntries = async (type: unknown, pageValue: unknown) => {
  if (!isSitemapType(type)) {
    throw new AppError(httpStatus.NOT_FOUND, "Unknown sitemap type");
  }

  const page = parseSitemapPage(pageValue);

  return readEntries(type, (page - 1) * SITEMAP_PAGE_SIZE, SITEMAP_PAGE_SIZE);
};

export const SeoService = {
  getSitemapIndex,
  getSitemapEntries,
};
