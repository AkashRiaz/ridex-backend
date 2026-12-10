import httpStatus from "http-status";
import { Prisma } from "../../../generated/prisma/client";
import {
  AuditAction,
  BannerPlacement,
  ContentStatus,
  HomeSectionType,
  ListingStatus,
} from "../../../generated/prisma/enums";
import { config } from "../../config";
import { generateUniqueSlug } from "../../helper/generateSlug";
import { isUuid } from "../../helper/isUuid";
import { queryBuilder } from "../../helper/queryBuilder";
import { IQuery } from "../../interfaces";
import { prisma } from "../../lib/prisma";
import { redisClient } from "../../lib/redis";
import { AppError } from "../../utils/AppError";
import {
  buildAuditDiff,
  createAuditLog,
  TAuditActor,
} from "../../utils/auditLogger";
import {
  deleteFromCloudinary,
  uploadToCloudinary,
} from "../../utils/uploadToCloudinary";
import { listingCardInclude, toListingCard } from "../listing/listing.service";
import { SearchService } from "../search/search.service";
import {
  IBannerFiles,
  ICreateBannerPayload,
  ICreateCmsPagePayload,
  ICreateHomeSectionPayload,
  IHomeSectionQuery,
  IUpdateBannerPayload,
  IUpdateCmsPagePayload,
  IUpdateHomeSectionPayload,
} from "./cms.interface";
import {
  CMS_HOME_CACHE_KEY,
  isInSchedule,
  readSectionQuery,
  scheduleWhere,
  toSectionSearchParams,
} from "./cms.utils";

type TListingCard = ReturnType<typeof toListingCard>;

// ============================================
// Shared
// ============================================

const uploadImage = async (
  file: Express.Multer.File | null,
  folder: string,
) => {
  if (!file) return null;

  if (!file.mimetype.startsWith("image/")) {
    throw new AppError(
      httpStatus.UNSUPPORTED_MEDIA_TYPE,
      "Banner images must be image files",
    );
  }

  return uploadToCloudinary(file, {
    folder: `${config.app_name.toLowerCase()}/${folder}`,
  });
};

const removeImages = async (publicIds: (string | null | undefined)[]) => {
  for (const publicId of publicIds) {
    if (publicId) await deleteFromCloudinary(publicId);
  }
};

/*
 * The public homepage payload changes with every banner or section edit.
 */
const clearCmsHomeCache = async () => {
  try {
    await redisClient.del(CMS_HOME_CACHE_KEY);
  } catch (error) {
    console.error("CMS home cache clear failed:", error);
  }
};

const parseBoolFilter = (value: unknown) =>
  value === "true" ? true : value === "false" ? false : undefined;

// ============================================
// Banners
// ============================================

const createBanner = async (
  payload: ICreateBannerPayload,
  files: IBannerFiles,
  actor: TAuditActor,
) => {
  // checked before uploading so a lone mobile image is never left behind
  if (!files.image) {
    throw new AppError(httpStatus.BAD_REQUEST, "A banner image is required");
  }

  const [image, mobileImage] = await Promise.all([
    uploadImage(files.image, "banners"),
    uploadImage(files.mobileImage, "banners"),
  ]);

  if (!image) {
    throw new AppError(httpStatus.BAD_REQUEST, "A banner image is required");
  }

  const banner = await prisma.banner.create({
    data: {
      ...payload,
      imageUrl: image.secure_url,
      imagePublicId: image.public_id,
      ...(mobileImage && {
        mobileImageUrl: mobileImage.secure_url,
        mobileImagePublicId: mobileImage.public_id,
      }),
    },
  });

  await createAuditLog({
    ...actor,
    action: AuditAction.CREATE,
    entity: "Banner",
    entityId: banner.id,
    newData: {
      title: banner.title,
      placement: banner.placement,
      isActive: banner.isActive,
    },
  });
  await clearCmsHomeCache();

  return banner;
};

const getAllBanners = async (query: IQuery) => {
  const { page, limit, skip } = queryBuilder.buildPagination(query, 50);
  const andConditions: Prisma.BannerWhereInput[] = [];

  const search = queryBuilder.buildSearch(query.searchTerm, [
    "title",
    "subtitle",
  ]);
  if (search) andConditions.push(search as Prisma.BannerWhereInput);

  if (
    typeof query.placement === "string" &&
    (Object.values(BannerPlacement) as string[]).includes(query.placement)
  ) {
    andConditions.push({ placement: query.placement as BannerPlacement });
  }

  const isActive = parseBoolFilter(query.isActive);
  if (isActive !== undefined) andConditions.push({ isActive });

  const where = { AND: andConditions };
  const [banners, total] = await Promise.all([
    prisma.banner.findMany({
      where,
      orderBy: [
        { placement: "asc" },
        { sortOrder: "asc" },
        { createdAt: "asc" },
      ],
      take: limit,
      skip,
    }),
    prisma.banner.count({ where }),
  ]);

  const now = new Date();

  return {
    // isLive: active and inside its schedule right now
    data: banners.map((banner) => ({
      ...banner,
      isLive: banner.isActive && isInSchedule(banner, now),
    })),
    meta: queryBuilder.buildMeta(page, limit, total),
  };
};

const getBannerById = async (id: string) => {
  const banner = await prisma.banner.findUnique({ where: { id } });

  if (!banner) {
    throw new AppError(httpStatus.NOT_FOUND, "Banner not found");
  }

  return banner;
};

const updateBanner = async (
  id: string,
  payload: IUpdateBannerPayload,
  files: IBannerFiles,
  actor: TAuditActor,
) => {
  const existing = await getBannerById(id);
  const { removeMobileImage, ...data } = payload;

  const startsAt =
    data.startsAt === undefined ? existing.startsAt : data.startsAt;
  const endsAt = data.endsAt === undefined ? existing.endsAt : data.endsAt;
  if (startsAt && endsAt && startsAt >= endsAt) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "End date must be after the start date",
    );
  }

  const ctaLabel =
    data.ctaLabel === undefined ? existing.ctaLabel : data.ctaLabel;
  const ctaUrl = data.ctaUrl === undefined ? existing.ctaUrl : data.ctaUrl;
  if (!ctaLabel !== !ctaUrl) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Button label and link go together",
    );
  }

  const [image, mobileImage] = await Promise.all([
    uploadImage(files.image, "banners"),
    uploadImage(files.mobileImage, "banners"),
  ]);

  const dropMobile = Boolean(removeMobileImage && !mobileImage);

  const banner = await prisma.banner.update({
    where: { id },
    data: {
      ...data,
      ...(image && {
        imageUrl: image.secure_url,
        imagePublicId: image.public_id,
      }),
      ...(mobileImage && {
        mobileImageUrl: mobileImage.secure_url,
        mobileImagePublicId: mobileImage.public_id,
      }),
      ...(dropMobile && { mobileImageUrl: null, mobileImagePublicId: null }),
    },
  });

  // Side effects AFTER commit — remove replaced images
  await removeImages([
    image ? existing.imagePublicId : null,
    mobileImage || dropMobile ? existing.mobileImagePublicId : null,
  ]);

  const diff = buildAuditDiff(existing, {
    ...data,
    imageUrl: image?.secure_url,
    mobileImageUrl: mobileImage?.secure_url ?? (dropMobile ? null : undefined),
  });
  await createAuditLog({
    ...actor,
    action: AuditAction.UPDATE,
    entity: "Banner",
    entityId: id,
    ...diff,
  });
  await clearCmsHomeCache();

  return banner;
};

const deleteBanner = async (id: string, actor: TAuditActor) => {
  const existing = await getBannerById(id);

  await prisma.banner.delete({ where: { id } });
  await removeImages([existing.imagePublicId, existing.mobileImagePublicId]);

  await createAuditLog({
    ...actor,
    action: AuditAction.DELETE,
    entity: "Banner",
    entityId: id,
    oldData: { title: existing.title, placement: existing.placement },
  });
  await clearCmsHomeCache();

  return null;
};

/*
 * New order of the given banners: sortOrder = position in `ids`.
 */
const reorderBanners = async (ids: string[], actor: TAuditActor) => {
  const count = await prisma.banner.count({ where: { id: { in: ids } } });

  if (count !== ids.length) {
    throw new AppError(
      httpStatus.NOT_FOUND,
      "One or more banners were not found",
    );
  }

  await prisma.$transaction(
    ids.map((id, index) =>
      prisma.banner.update({ where: { id }, data: { sortOrder: index } }),
    ),
  );

  await createAuditLog({
    ...actor,
    action: AuditAction.UPDATE,
    entity: "Banner",
    newData: { order: ids },
  });
  await clearCmsHomeCache();

  return null;
};

// ============================================
// Home sections
// ============================================

const publicListingWhere = {
  status: ListingStatus.APPROVED,
  isDeleted: false,
} satisfies Prisma.ListingWhereInput;

/*
 * The live listings a section shows right now, in its order, at most itemLimit.
 */
const resolveSectionListings = async (section: {
  type: HomeSectionType;
  listingIds: string[];
  query: Prisma.JsonValue | null;
  itemLimit: number;
}): Promise<TListingCard[]> => {
  if (section.type === HomeSectionType.MANUAL) {
    if (section.listingIds.length === 0) return [];

    const listings = await prisma.listing.findMany({
      where: { id: { in: section.listingIds }, ...publicListingWhere },
      include: listingCardInclude,
    });
    const byId = new Map(listings.map((listing) => [listing.id, listing]));

    return section.listingIds
      .map((id) => byId.get(id))
      .filter((listing) => listing !== undefined)
      .slice(0, section.itemLimit)
      .map((listing) => toListingCard(listing));
  }

  const query = readSectionQuery(section.query);
  if (!query) return [];

  const result = await SearchService.searchListings(
    toSectionSearchParams(query, section.itemLimit),
  );

  return result.data as TListingCard[];
};

/*
 * The search treats an unknown brand or vehicle type as "no results", which
 * would leave a section silently empty, so a saved query must name real ones.
 */
const assertQueryReferencesExist = async (query: IHomeSectionQuery) => {
  if (query.vehicleType) {
    const vehicleType = await prisma.vehicleType.findFirst({
      where: isUuid(query.vehicleType)
        ? { id: query.vehicleType }
        : { slug: query.vehicleType },
      select: { id: true },
    });

    if (!vehicleType) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        `Unknown vehicle type "${query.vehicleType}" in the section filter`,
      );
    }
  }

  if (query.brand) {
    const wanted = query.brand
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);
    const brands = await prisma.brand.findMany({
      where: {
        OR: [{ slug: { in: wanted } }, { id: { in: wanted.filter(isUuid) } }],
      },
      select: { id: true, slug: true },
    });
    const known = new Set(brands.flatMap((brand) => [brand.id, brand.slug]));
    const unknown = wanted.filter((value) => !known.has(value));

    if (unknown.length > 0) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        `Unknown brand${unknown.length > 1 ? "s" : ""} in the section filter: ${unknown.join(", ")}`,
      );
    }
  }
};

/*
 * MANUAL needs listings that exist; QUERY needs a query the search accepts
 * (runs it once, so a typo in a brand or vehicle type fails here, not on the homepage).
 */
const assertSectionContent = async (section: {
  type: HomeSectionType;
  listingIds: string[];
  query: IHomeSectionQuery | null;
}) => {
  if (section.type === HomeSectionType.MANUAL) {
    if (section.listingIds.length === 0) {
      throw new AppError(httpStatus.BAD_REQUEST, "Pick at least one listing");
    }

    const found = await prisma.listing.count({
      where: { id: { in: section.listingIds }, isDeleted: false },
    });

    if (found !== section.listingIds.length) {
      throw new AppError(
        httpStatus.NOT_FOUND,
        "One or more picked listings were not found",
      );
    }
    return;
  }

  if (!section.query || Object.keys(section.query).length === 0) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "A filter section needs at least one filter",
    );
  }

  await assertQueryReferencesExist(section.query);
  await SearchService.searchListings(toSectionSearchParams(section.query, 1));
};

const withPreview = async <
  T extends {
    type: HomeSectionType;
    listingIds: string[];
    query: Prisma.JsonValue | null;
    itemLimit: number;
    isActive: boolean;
    startsAt: Date | null;
    endsAt: Date | null;
  },
>(
  section: T,
) => {
  const listings = await resolveSectionListings(section);

  return {
    ...section,
    isLive: section.isActive && isInSchedule(section),
    listings,
  };
};

const createHomeSection = async (
  payload: ICreateHomeSectionPayload,
  actor: TAuditActor,
) => {
  const query =
    payload.type === HomeSectionType.QUERY ? (payload.query ?? null) : null;
  const listingIds =
    payload.type === HomeSectionType.MANUAL ? payload.listingIds : [];

  await assertSectionContent({ type: payload.type, listingIds, query });

  const section = await prisma.homeSection.create({
    data: {
      ...payload,
      listingIds,
      query: query ? (query as Prisma.InputJsonObject) : Prisma.DbNull,
    },
  });

  await createAuditLog({
    ...actor,
    action: AuditAction.CREATE,
    entity: "HomeSection",
    entityId: section.id,
    newData: { title: section.title, type: section.type },
  });
  await clearCmsHomeCache();

  return withPreview(section);
};

const getAllHomeSections = async (query: IQuery) => {
  const { page, limit, skip } = queryBuilder.buildPagination(query, 50);
  const andConditions: Prisma.HomeSectionWhereInput[] = [];

  const search = queryBuilder.buildSearch(query.searchTerm, ["title"]);
  if (search) andConditions.push(search as Prisma.HomeSectionWhereInput);

  const isActive = parseBoolFilter(query.isActive);
  if (isActive !== undefined) andConditions.push({ isActive });

  const where = { AND: andConditions };
  const [sections, total] = await Promise.all([
    prisma.homeSection.findMany({
      where,
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      take: limit,
      skip,
    }),
    prisma.homeSection.count({ where }),
  ]);

  const now = new Date();

  return {
    data: sections.map((section) => ({
      ...section,
      isLive: section.isActive && isInSchedule(section, now),
    })),
    meta: queryBuilder.buildMeta(page, limit, total),
  };
};

const findHomeSection = async (id: string) => {
  const section = await prisma.homeSection.findUnique({ where: { id } });

  if (!section) {
    throw new AppError(httpStatus.NOT_FOUND, "Home section not found");
  }

  return section;
};

// with the listings it would show right now (admin preview)
const getHomeSectionById = async (id: string) =>
  withPreview(await findHomeSection(id));

const updateHomeSection = async (
  id: string,
  payload: IUpdateHomeSectionPayload,
  actor: TAuditActor,
) => {
  const existing = await findHomeSection(id);

  const type = payload.type ?? existing.type;
  const listingIds =
    type === HomeSectionType.MANUAL
      ? (payload.listingIds ?? existing.listingIds)
      : [];
  const query =
    type === HomeSectionType.QUERY
      ? payload.query === undefined
        ? readSectionQuery(existing.query)
        : payload.query
      : null;

  const startsAt =
    payload.startsAt === undefined ? existing.startsAt : payload.startsAt;
  const endsAt =
    payload.endsAt === undefined ? existing.endsAt : payload.endsAt;
  if (startsAt && endsAt && startsAt >= endsAt) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "End date must be after the start date",
    );
  }

  await assertSectionContent({ type, listingIds, query });

  const { query: _query, listingIds: _listingIds, ...rest } = payload;
  const section = await prisma.homeSection.update({
    where: { id },
    data: {
      ...rest,
      type,
      listingIds,
      query: query ? (query as Prisma.InputJsonObject) : Prisma.DbNull,
    },
  });

  const diff = buildAuditDiff(existing, { ...rest, type, listingIds, query });
  await createAuditLog({
    ...actor,
    action: AuditAction.UPDATE,
    entity: "HomeSection",
    entityId: id,
    ...diff,
  });
  await clearCmsHomeCache();

  return withPreview(section);
};

const deleteHomeSection = async (id: string, actor: TAuditActor) => {
  const existing = await findHomeSection(id);

  await prisma.homeSection.delete({ where: { id } });

  await createAuditLog({
    ...actor,
    action: AuditAction.DELETE,
    entity: "HomeSection",
    entityId: id,
    oldData: { title: existing.title, type: existing.type },
  });
  await clearCmsHomeCache();

  return null;
};

// ============================================
// Public homepage payload
// ============================================

const buildCmsHome = async () => {
  const now = new Date();
  const live = { isActive: true, ...scheduleWhere(now) };

  const [banners, sections] = await Promise.all([
    prisma.banner.findMany({
      where: live,
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      select: {
        id: true,
        title: true,
        subtitle: true,
        imageUrl: true,
        mobileImageUrl: true,
        ctaLabel: true,
        ctaUrl: true,
        placement: true,
      },
    }),
    prisma.homeSection.findMany({
      where: live,
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      take: 10,
    }),
  ]);

  const resolved = await Promise.all(
    sections.map(async (section) => {
      try {
        return {
          id: section.id,
          title: section.title,
          subtitle: section.subtitle,
          type: section.type,
          // "See all" link for filter sections
          query:
            section.type === HomeSectionType.QUERY
              ? readSectionQuery(section.query)
              : null,
          listings: await resolveSectionListings(section),
        };
      } catch (error) {
        // one broken section (e.g. a deleted brand in its filter) never breaks the homepage
        console.error(`Home section ${section.id} failed:`, error);
        return null;
      }
    }),
  );

  return {
    banners: {
      top: banners.filter(
        (banner) => banner.placement === BannerPlacement.HOME_TOP,
      ),
      middle: banners.filter(
        (banner) => banner.placement === BannerPlacement.HOME_MIDDLE,
      ),
    },
    // sections with nothing live to show are left out
    sections: resolved.filter(
      (section) => section !== null && section.listings.length > 0,
    ),
  };
};

const getCmsHome = async () => {
  const ttl = config.home_cache_seconds;

  if (ttl > 0) {
    try {
      const cached = await redisClient.get(CMS_HOME_CACHE_KEY);
      if (cached)
        return JSON.parse(cached) as Awaited<ReturnType<typeof buildCmsHome>>;
    } catch (error) {
      console.error("CMS home cache read failed:", error);
    }
  }

  const result = await buildCmsHome();

  if (ttl > 0) {
    try {
      await redisClient.set(CMS_HOME_CACHE_KEY, JSON.stringify(result), {
        expiration: { type: "EX", value: ttl },
      });
    } catch (error) {
      console.error("CMS home cache write failed:", error);
    }
  }

  return result;
};

// ============================================
// Pages
// ============================================

const isPageSlugTaken = async (slug: string, excludeId?: string) =>
  Boolean(
    await prisma.cmsPage.findFirst({
      where: { slug, ...(excludeId && { NOT: { id: excludeId } }) },
      select: { id: true },
    }),
  );

const createCmsPage = async (
  payload: ICreateCmsPagePayload,
  actor: TAuditActor,
) => {
  if (payload.slug && (await isPageSlugTaken(payload.slug))) {
    throw new AppError(
      httpStatus.CONFLICT,
      "A page with this slug already exists",
    );
  }

  const slug =
    payload.slug ??
    (await generateUniqueSlug(payload.title, (candidate) =>
      isPageSlugTaken(candidate),
    ));

  const page = await prisma.cmsPage.create({
    data: {
      ...payload,
      slug,
      publishedAt:
        payload.status === ContentStatus.PUBLISHED ? new Date() : null,
    },
  });

  await createAuditLog({
    ...actor,
    action:
      page.status === ContentStatus.PUBLISHED
        ? AuditAction.PUBLISH
        : AuditAction.CREATE,
    entity: "CmsPage",
    entityId: page.id,
    newData: { title: page.title, slug: page.slug, status: page.status },
  });

  return page;
};

const getAllCmsPages = async (query: IQuery) => {
  const { page, limit, skip } = queryBuilder.buildPagination(query, 20);
  const orderBy = queryBuilder.buildSort(
    { sortBy: "sortOrder", sortOrder: "asc", ...query },
    ["sortOrder", "title", "updatedAt", "createdAt"],
    "sortOrder",
  );
  const andConditions: Prisma.CmsPageWhereInput[] = [];

  const search = queryBuilder.buildSearch(query.searchTerm, ["title", "slug"]);
  if (search) andConditions.push(search as Prisma.CmsPageWhereInput);

  if (
    typeof query.status === "string" &&
    (Object.values(ContentStatus) as string[]).includes(query.status)
  ) {
    andConditions.push({ status: query.status as ContentStatus });
  }

  const where = { AND: andConditions };
  const [pages, total] = await Promise.all([
    prisma.cmsPage.findMany({
      where,
      orderBy,
      take: limit,
      skip,
      // the list never needs the full body
      omit: { body: true },
    }),
    prisma.cmsPage.count({ where }),
  ]);

  return { data: pages, meta: queryBuilder.buildMeta(page, limit, total) };
};

const getCmsPageById = async (id: string) => {
  const page = await prisma.cmsPage.findUnique({ where: { id } });

  if (!page) {
    throw new AppError(httpStatus.NOT_FOUND, "Page not found");
  }

  return page;
};

// published pages for the footer and the sitemap (no bodies)
const getPublicCmsPages = () =>
  prisma.cmsPage.findMany({
    where: { status: ContentStatus.PUBLISHED },
    orderBy: [{ sortOrder: "asc" }, { title: "asc" }],
    select: {
      title: true,
      slug: true,
      showInFooter: true,
      updatedAt: true,
    },
  });

const getCmsPageBySlug = async (slug: string) => {
  const page = await prisma.cmsPage.findUnique({ where: { slug } });

  if (!page || page.status !== ContentStatus.PUBLISHED) {
    throw new AppError(httpStatus.NOT_FOUND, "Page not found");
  }

  return page;
};

const updateCmsPage = async (
  id: string,
  payload: IUpdateCmsPagePayload,
  actor: TAuditActor,
) => {
  const existing = await getCmsPageById(id);

  if (
    payload.slug &&
    payload.slug !== existing.slug &&
    (await isPageSlugTaken(payload.slug, id))
  ) {
    throw new AppError(
      httpStatus.CONFLICT,
      "A page with this slug already exists",
    );
  }

  const isPublishing =
    payload.status === ContentStatus.PUBLISHED &&
    existing.status !== ContentStatus.PUBLISHED;

  const page = await prisma.cmsPage.update({
    where: { id },
    data: {
      ...payload,
      // first publish sets the date; unpublishing keeps it for history
      ...(isPublishing && !existing.publishedAt && { publishedAt: new Date() }),
    },
  });

  const { body: _newBody, ...changes } = payload;
  const diff = buildAuditDiff(existing, {
    ...changes,
    ...(payload.body !== undefined &&
      payload.body !== existing.body && { bodyChanged: true }),
  });
  await createAuditLog({
    ...actor,
    action: isPublishing ? AuditAction.PUBLISH : AuditAction.UPDATE,
    entity: "CmsPage",
    entityId: id,
    ...diff,
  });

  return page;
};

const deleteCmsPage = async (id: string, actor: TAuditActor) => {
  const existing = await getCmsPageById(id);

  await prisma.cmsPage.delete({ where: { id } });

  await createAuditLog({
    ...actor,
    action: AuditAction.DELETE,
    entity: "CmsPage",
    entityId: id,
    oldData: { title: existing.title, slug: existing.slug },
  });

  return null;
};

export const CmsService = {
  getCmsHome,
  clearCmsHomeCache,
  createBanner,
  getAllBanners,
  getBannerById,
  updateBanner,
  deleteBanner,
  reorderBanners,
  createHomeSection,
  getAllHomeSections,
  getHomeSectionById,
  updateHomeSection,
  deleteHomeSection,
  createCmsPage,
  getAllCmsPages,
  getCmsPageById,
  getPublicCmsPages,
  getCmsPageBySlug,
  updateCmsPage,
  deleteCmsPage,
};
