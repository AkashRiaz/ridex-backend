import bcrypt from "bcrypt";
import httpStatus from "http-status";
import { Prisma } from "../../../generated/prisma/client";
import {
  AuditAction,
  AuthProvider,
  DealerStaffRole,
  InventoryImportStatus,
  LeadStatus,
  ListingStatus,
  NotificationType,
  Role,
  UserStatus,
} from "../../../generated/prisma/enums";
import {
  DealerWhereInput,
  ListingWhereInput,
} from "../../../generated/prisma/models";
import { config } from "../../config";
import { appEvents } from "../../events/appEvents";
import { findDistrict, isInsideBangladesh } from "../../helper/bdLocations";
import {
  TDealerContext,
  assertDealerPermission,
  canActAs,
  requireDealerId,
  resolveDealerContext,
} from "../../helper/dealerContext";
import { dashboardLink } from "../../helper/dashboardPath";
import { generateRandomPassword } from "../../helper/generateRandomPassword";
import { generateUniqueSlug } from "../../helper/generateSlug";
import { isUuid } from "../../helper/isUuid";
import { getDealerStaffLimit } from "../../helper/billingContext";
import { queryBuilder } from "../../helper/queryBuilder";
import { toSellerBadges } from "../../helper/sellerBadges";
import { IQuery } from "../../interfaces";
import { prisma } from "../../lib/prisma";
import { QUEUE_NAMES, enqueueJob } from "../../lib/queue";
import { redisClient } from "../../lib/redis";
import { RequestUser } from "../../middleware/checkAuth";
import { AppError } from "../../utils/AppError";
import {
  TAuditActor,
  buildAuditDiff,
  createAuditLog,
} from "../../utils/auditLogger";
import { sendEmail } from "../../utils/sendEmail";
import {
  deleteFromCloudinary,
  uploadToCloudinary,
  uploadUrlToCloudinary,
} from "../../utils/uploadToCloudinary";
import { revokeAllUserRefreshTokens } from "../auth/auth.utils";
import {
  listingCardInclude,
  syncSearch,
  toListingCard,
} from "../listing/listing.service";
import { generateListingSlug, isStaff } from "../listing/listing.utils";
import { NotificationService } from "../notification/notification.service";
import { ReviewService } from "../review/review.service";
import { parseAttributes } from "../vehicleType/vehicleType.utils";
import {
  TBrandLookup,
  buildColumnGuide,
  buildTemplateCsv,
  normalizeInventoryRow,
  parseInventoryCsv,
} from "./dealer.csv";
import {
  ICreateDealerPayload,
  ICreateDealerStaffPayload,
  ICreateInventoryImportPayload,
  IDealerFiles,
  IInventoryImportError,
  IInventoryImportJob,
  IInventoryImportRow,
  IInventoryImportWarning,
  IUpdateDealerPayload,
  IUpdateDealerStaffPayload,
  IUpdateDealerStatusPayload,
} from "./dealer.interface";
import {
  canAddStaff,
  dealerStorefrontPath,
  evaluateFollow,
  isOpenAt,
  isReservedDealerSlug,
  isStorefrontPublic,
  parseOpeningHours,
} from "./dealer.utils";

// ============================================
// Shapes
// ============================================

const dealerOwnerSelect = {
  id: true,
  name: true,
  email: true,
  status: true,
  isDeleted: true,
  createdAt: true,
  phoneVerified: true,
  idVerifiedAt: true,
  dealerVerifiedAt: true,
  ratingAverage: true,
  ratingCount: true,
} satisfies Prisma.UserSelect;

const dealerInclude = {
  owner: { select: dealerOwnerSelect },
} satisfies Prisma.DealerInclude;

type TDealerRow = Prisma.DealerGetPayload<{ include: typeof dealerInclude }>;

const liveListingWhere = (ownerId: string): ListingWhereInput => ({
  sellerId: ownerId,
  isDeleted: false,
  status: ListingStatus.APPROVED,
});

// public storefronts: not suspended, owner active
const publicDealerWhere: DealerWhereInput = {
  isActive: true,
  owner: { isDeleted: false, status: UserStatus.ACTIVE },
};

const toDealerCard = (dealer: TDealerRow, activeListings: number) => ({
  id: dealer.id,
  slug: dealer.slug,
  businessName: dealer.businessName,
  tagline: dealer.tagline,
  logoUrl: dealer.logoUrl,
  coverUrl: dealer.coverUrl,
  division: dealer.division,
  district: dealer.district,
  area: dealer.area,
  followersCount: dealer.followersCount,
  ratingAverage: Math.round(dealer.owner.ratingAverage * 10) / 10,
  ratingCount: dealer.owner.ratingCount,
  badges: toSellerBadges(dealer.owner),
  activeListings,
  isOpenNow: isOpenAt(parseOpeningHours(dealer.openingHours), new Date()),
  path: dealerStorefrontPath(dealer.slug),
});

const toDealerProfile = (dealer: TDealerRow) => ({
  id: dealer.id,
  ownerId: dealer.ownerId,
  slug: dealer.slug,
  businessName: dealer.businessName,
  tagline: dealer.tagline,
  description: dealer.description,
  logoUrl: dealer.logoUrl,
  coverUrl: dealer.coverUrl,
  phone: dealer.phone,
  email: dealer.email,
  website: dealer.website,
  address: dealer.address,
  division: dealer.division,
  district: dealer.district,
  area: dealer.area,
  latitude: dealer.latitude === null ? null : Number(dealer.latitude),
  longitude: dealer.longitude === null ? null : Number(dealer.longitude),
  openingHours: parseOpeningHours(dealer.openingHours),
  isOpenNow: isOpenAt(parseOpeningHours(dealer.openingHours), new Date()),
  followersCount: dealer.followersCount,
  ratingAverage: Math.round(dealer.owner.ratingAverage * 10) / 10,
  ratingCount: dealer.owner.ratingCount,
  badges: toSellerBadges(dealer.owner),
  memberSince: dealer.owner.createdAt,
  path: dealerStorefrontPath(dealer.slug),
  createdAt: dealer.createdAt,
  updatedAt: dealer.updatedAt,
});

// ============================================
// Helpers
// ============================================

const findDealerBySlug = async (slug: string) => {
  const dealer = await prisma.dealer.findUnique({
    where: { slug: slug.toLowerCase() },
    include: dealerInclude,
  });

  if (!dealer) {
    throw new AppError(httpStatus.NOT_FOUND, "Dealer not found");
  }

  return dealer;
};

/*
 * The public storefront, or a 404 (suspended, owner blocked or pending).
 * The dealer's own team and platform staff can still open it (preview).
 */
const findVisibleDealer = async (slug: string, viewer?: RequestUser) => {
  const dealer = await findDealerBySlug(slug);
  const isPublic = isStorefrontPublic(dealer);

  if (isPublic) return { dealer, isPublic };

  if (viewer && isStaff(viewer.role)) return { dealer, isPublic };

  if (viewer?.userId === dealer.ownerId) return { dealer, isPublic };

  if (viewer?.role === Role.DEALER_STAFF) {
    const membership = await prisma.dealerStaff.findFirst({
      where: { dealerId: dealer.id, userId: viewer.userId, isActive: true },
    });

    if (membership) return { dealer, isPublic };
  }

  throw new AppError(httpStatus.NOT_FOUND, "Dealer not found");
};

const findMyDealerOrThrow = async (context: TDealerContext) => {
  const dealerId = requireDealerId(context);

  return prisma.dealer.findUniqueOrThrow({
    where: { id: dealerId },
    include: dealerInclude,
  });
};

const assertLocation = (division: string, district: string) => {
  const centre = findDistrict(division, district);

  if (!centre) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Choose a valid division and district",
    );
  }

  return centre;
};

// exact coordinates (inside Bangladesh) or the district centre
const resolveCoordinates = (
  centre: { lat: number; lng: number },
  latitude?: number | null,
  longitude?: number | null,
) => {
  if (
    latitude !== undefined &&
    latitude !== null &&
    longitude !== undefined &&
    longitude !== null
  ) {
    if (!isInsideBangladesh(latitude, longitude)) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "Location must be inside Bangladesh",
      );
    }

    return { latitude, longitude };
  }

  return { latitude: centre.lat, longitude: centre.lng };
};

const isSlugTaken = async (slug: string, excludeId?: string) =>
  isReservedDealerSlug(slug) ||
  Boolean(
    await prisma.dealer.findFirst({
      where: { slug, ...(excludeId && { id: { not: excludeId } }) },
      select: { id: true },
    }),
  );

const uploadDealerImage = async (
  file: Express.Multer.File | null,
  label: "Logo" | "Cover",
) => {
  if (!file) return null;

  if (!file.mimetype.startsWith("image/")) {
    throw new AppError(
      httpStatus.UNSUPPORTED_MEDIA_TYPE,
      `${label} must be an image file`,
    );
  }

  return uploadToCloudinary(file, {
    folder: `${config.app_name.toLowerCase()}/dealers`,
  });
};

const dealerAuditFields = [
  "slug",
  "businessName",
  "tagline",
  "description",
  "phone",
  "email",
  "website",
  "address",
  "division",
  "district",
  "area",
  "openingHours",
  "logoUrl",
  "coverUrl",
];

// ============================================
// Storefront (dealer)
// ============================================

const createMyDealer = async (
  actor: TAuditActor,
  payload: ICreateDealerPayload,
  files: IDealerFiles,
) => {
  const existing = await prisma.dealer.findUnique({
    where: { ownerId: actor.userId },
    select: { slug: true },
  });

  if (existing) {
    throw new AppError(
      httpStatus.CONFLICT,
      `Your storefront already exists at ${dealerStorefrontPath(existing.slug)}`,
    );
  }

  const centre = assertLocation(payload.division, payload.district);
  const coordinates = resolveCoordinates(
    centre,
    payload.latitude,
    payload.longitude,
  );
  const slug = await generateUniqueSlug(payload.businessName, (candidate) =>
    isSlugTaken(candidate),
  );

  const [logo, cover] = await Promise.all([
    uploadDealerImage(files.logo, "Logo"),
    uploadDealerImage(files.cover, "Cover"),
  ]);

  try {
    const dealer = await prisma.$transaction(async (tx) => {
      const created = await tx.dealer.create({
        data: {
          ownerId: actor.userId,
          slug,
          businessName: payload.businessName,
          tagline: payload.tagline || null,
          description: payload.description ?? "",
          phone: payload.phone ?? null,
          email: payload.email ?? null,
          website: payload.website ?? null,
          address: payload.address || null,
          division: payload.division,
          district: payload.district,
          area: payload.area || null,
          ...coordinates,
          openingHours: (payload.openingHours ??
            []) as unknown as Prisma.InputJsonValue,
          ...(logo && {
            logoUrl: logo.secure_url,
            logoPublicId: logo.public_id,
          }),
          ...(cover && {
            coverUrl: cover.secure_url,
            coverPublicId: cover.public_id,
          }),
        },
        include: dealerInclude,
      });

      await createAuditLog(
        {
          ...actor,
          action: AuditAction.CREATE,
          entity: "Dealer",
          entityId: created.id,
          newData: { slug, businessName: payload.businessName },
        },
        tx,
      );

      return created;
    });

    return {
      ...toDealerProfile(dealer),
      isPublic: isStorefrontPublic(dealer),
    };
  } catch (error) {
    await Promise.all([
      deleteFromCloudinary(logo?.public_id),
      deleteFromCloudinary(cover?.public_id),
    ]);
    throw error;
  }
};

/*
 * The dashboard's storefront: profile plus private state.
 * null for a dealer who has not set it up yet.
 */
const getMyDealer = async (user: RequestUser) => {
  const context = await resolveDealerContext(user);

  if (!context.dealerId) return null;

  const dealer = await findMyDealerOrThrow(context);

  const [activeListings, staffCount] = await Promise.all([
    prisma.listing.count({ where: liveListingWhere(dealer.ownerId) }),
    prisma.dealerStaff.count({
      where: { dealerId: dealer.id, isActive: true },
    }),
  ]);

  return {
    ...toDealerProfile(dealer),
    isActive: dealer.isActive,
    suspendedReason: dealer.suspendedReason,
    isPublic: isStorefrontPublic(dealer),
    ownerStatus: dealer.owner.status,
    stats: { activeListings, staffCount },
    viewer: {
      isOwner: context.isOwner,
      staffRole: context.staffRole,
      canManageInventory: canActAs(context),
    },
  };
};

const updateMyDealer = async (
  actor: TAuditActor,
  user: RequestUser,
  payload: IUpdateDealerPayload,
  files: IDealerFiles,
) => {
  const context = await resolveDealerContext(user);

  if (!context.isOwner) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "Only the dealer can edit the storefront",
    );
  }

  const dealer = await findMyDealerOrThrow(context);

  if (payload.slug && payload.slug !== dealer.slug) {
    if (await isSlugTaken(payload.slug, dealer.id)) {
      throw new AppError(
        httpStatus.CONFLICT,
        "That storefront link is taken. Try another one.",
      );
    }
  }

  const division = payload.division ?? dealer.division;
  const district = payload.district ?? dealer.district;
  const locationChanged =
    payload.division !== undefined || payload.latitude !== undefined;

  const coordinates = locationChanged
    ? resolveCoordinates(
        assertLocation(division, district),
        payload.latitude,
        payload.longitude,
      )
    : undefined;

  const [logo, cover] = await Promise.all([
    uploadDealerImage(files.logo, "Logo"),
    uploadDealerImage(files.cover, "Cover"),
  ]);

  const removeLogo = Boolean(logo || payload.removeLogo);
  const removeCover = Boolean(cover || payload.removeCover);

  const data: Prisma.DealerUpdateInput = {
    ...(payload.slug !== undefined && { slug: payload.slug }),
    ...(payload.businessName !== undefined && {
      businessName: payload.businessName,
    }),
    ...(payload.tagline !== undefined && { tagline: payload.tagline || null }),
    ...(payload.description !== undefined && {
      description: payload.description,
    }),
    ...(payload.phone !== undefined && { phone: payload.phone }),
    ...(payload.email !== undefined && { email: payload.email }),
    ...(payload.website !== undefined && { website: payload.website }),
    ...(payload.address !== undefined && { address: payload.address || null }),
    ...(payload.area !== undefined && { area: payload.area || null }),
    ...(payload.division !== undefined && { division, district }),
    ...coordinates,
    ...(payload.openingHours !== undefined && {
      openingHours: payload.openingHours as unknown as Prisma.InputJsonValue,
    }),
    ...(removeLogo && {
      logoUrl: logo?.secure_url ?? null,
      logoPublicId: logo?.public_id ?? null,
    }),
    ...(removeCover && {
      coverUrl: cover?.secure_url ?? null,
      coverPublicId: cover?.public_id ?? null,
    }),
  };

  let updated: TDealerRow;

  try {
    updated = await prisma.dealer.update({
      where: { id: dealer.id },
      data,
      include: dealerInclude,
    });
  } catch (error) {
    await Promise.all([
      deleteFromCloudinary(logo?.public_id),
      deleteFromCloudinary(cover?.public_id),
    ]);
    throw error;
  }

  // Side effects AFTER commit
  if (removeLogo) await deleteFromCloudinary(dealer.logoPublicId);
  if (removeCover) await deleteFromCloudinary(dealer.coverPublicId);

  const diff = buildAuditDiff(dealer, updated, dealerAuditFields);

  if (diff.changed) {
    await createAuditLog({
      ...actor,
      action: AuditAction.UPDATE,
      entity: "Dealer",
      entityId: dealer.id,
      oldData: diff.oldData,
      newData: diff.newData,
    });
  }

  return getMyDealer(user);
};

// ============================================
// Public storefront
// ============================================

const getDealers = async (query: IQuery) => {
  const { page, limit, skip } = queryBuilder.buildPagination(query, 12);

  const andConditions: DealerWhereInput[] = [publicDealerWhere];

  const searchCondition = queryBuilder.buildSearch(query.searchTerm, [
    "businessName",
    "tagline",
    "district",
    "area",
  ]);

  if (searchCondition) andConditions.push(searchCondition as DealerWhereInput);

  if (query.division) andConditions.push({ division: String(query.division) });
  if (query.district) andConditions.push({ district: String(query.district) });

  if (query.verified === "true") {
    andConditions.push({ owner: { dealerVerifiedAt: { not: null } } });
  }

  const sortOrder: "asc" | "desc" = query.sortOrder === "asc" ? "asc" : "desc";

  const orderBy: Prisma.DealerOrderByWithRelationInput[] =
    query.sortBy === "rating"
      ? [{ owner: { ratingAverage: sortOrder } }, { followersCount: "desc" }]
      : query.sortBy === "businessName"
        ? [{ businessName: query.sortOrder === "desc" ? "desc" : "asc" }]
        : query.sortBy === "createdAt"
          ? [{ createdAt: sortOrder }]
          : [{ followersCount: sortOrder }, { createdAt: "desc" }];

  const where = { AND: andConditions };

  const [dealers, total] = await Promise.all([
    prisma.dealer.findMany({
      where,
      orderBy,
      take: limit,
      skip,
      include: dealerInclude,
    }),
    prisma.dealer.count({ where }),
  ]);

  const listingCounts = dealers.length
    ? await prisma.listing.groupBy({
        by: ["sellerId"],
        where: {
          sellerId: { in: dealers.map((dealer) => dealer.ownerId) },
          isDeleted: false,
          status: ListingStatus.APPROVED,
        },
        _count: { _all: true },
      })
    : [];

  return {
    data: dealers.map((dealer) =>
      toDealerCard(
        dealer,
        listingCounts.find((count) => count.sellerId === dealer.ownerId)?._count
          ._all ?? 0,
      ),
    ),
    meta: queryBuilder.buildMeta(page, limit, total),
  };
};

const getDealerBySlug = async (slug: string, viewer?: RequestUser) => {
  const { dealer, isPublic } = await findVisibleDealer(slug, viewer);

  const [activeListings, soldListings, follow, membership] = await Promise.all([
    prisma.listing.count({ where: liveListingWhere(dealer.ownerId) }),
    prisma.listing.count({
      where: {
        sellerId: dealer.ownerId,
        isDeleted: false,
        status: ListingStatus.SOLD,
      },
    }),
    viewer
      ? prisma.dealerFollower.findUnique({
          where: {
            dealerId_userId: { dealerId: dealer.id, userId: viewer.userId },
          },
          select: { id: true },
        })
      : null,
    viewer?.role === Role.DEALER_STAFF
      ? prisma.dealerStaff.findFirst({
          where: { dealerId: dealer.id, userId: viewer.userId },
          select: { id: true },
        })
      : null,
  ]);

  return {
    ...toDealerProfile(dealer),
    isPublic,
    isFollowing: Boolean(follow),
    isOwnTeam: viewer?.userId === dealer.ownerId || Boolean(membership),
    stats: { activeListings, soldListings },
  };
};

/*
 * The storefront's inventory tab: live listings only, with brand chips.
 */
const getDealerListings = async (
  slug: string,
  query: IQuery,
  viewer?: RequestUser,
) => {
  const { dealer } = await findVisibleDealer(slug, viewer);
  const { page, limit, skip } = queryBuilder.buildPagination(query, 12);

  const baseWhere = liveListingWhere(dealer.ownerId);
  const andConditions: ListingWhereInput[] = [baseWhere];

  if (query.searchTerm) {
    andConditions.push({
      searchText: { contains: String(query.searchTerm), mode: "insensitive" },
    });
  }

  if (query.brand) {
    andConditions.push({ brand: { slug: String(query.brand) } });
  }

  if (query.vehicleType) {
    andConditions.push({ vehicleType: { slug: String(query.vehicleType) } });
  }

  if (
    typeof query.condition === "string" &&
    ["NEW", "USED", "RECONDITIONED"].includes(query.condition)
  ) {
    andConditions.push({
      condition: query.condition as ListingWhereInput["condition"],
    });
  }

  const minPrice = Number(query.minPrice);
  const maxPrice = Number(query.maxPrice);

  if (Number.isFinite(minPrice) && minPrice > 0) {
    andConditions.push({ price: { gte: minPrice } });
  }

  if (Number.isFinite(maxPrice) && maxPrice > 0) {
    andConditions.push({ price: { lte: maxPrice } });
  }

  const sortBy = ["price", "year", "mileage"].includes(query.sortBy ?? "")
    ? (query.sortBy as string)
    : "approvedAt";
  const sortOrder: "asc" | "desc" = query.sortOrder === "asc" ? "asc" : "desc";

  const where = { AND: andConditions };

  const [listings, total, brandGroups] = await Promise.all([
    prisma.listing.findMany({
      where,
      orderBy: [{ [sortBy]: sortOrder }, { id: "asc" }],
      take: limit,
      skip,
      include: listingCardInclude,
    }),
    prisma.listing.count({ where }),
    prisma.listing.groupBy({
      by: ["brandId"],
      where: baseWhere,
      _count: { _all: true },
    }),
  ]);

  const brands = brandGroups.length
    ? await prisma.brand.findMany({
        where: { id: { in: brandGroups.map((group) => group.brandId) } },
        select: { id: true, name: true, slug: true },
        orderBy: { name: "asc" },
      })
    : [];

  return {
    data: listings.map((listing) => toListingCard(listing)),
    meta: {
      ...queryBuilder.buildMeta(page, limit, total),
      brands: brands.map((brand) => ({
        ...brand,
        count:
          brandGroups.find((group) => group.brandId === brand.id)?._count
            ._all ?? 0,
      })),
    },
  };
};

// reviews are the owner's seller reviews (Review.sellerId = ownerId)
const getDealerReviews = async (
  slug: string,
  query: IQuery,
  viewer?: RequestUser,
) => {
  const { dealer } = await findVisibleDealer(slug, viewer);

  return ReviewService.getReviews({ ...query, seller: dealer.ownerId });
};

// ============================================
// Followers
// ============================================

const followDealer = async (user: RequestUser, slug: string) => {
  const dealer = await findDealerBySlug(slug);

  if (!isStorefrontPublic(dealer)) {
    throw new AppError(httpStatus.NOT_FOUND, "Dealer not found");
  }

  const staff = await prisma.dealerStaff.findMany({
    where: { dealerId: dealer.id },
    select: { userId: true },
  });

  const rule = evaluateFollow({
    userId: user.userId,
    ownerId: dealer.ownerId,
    staffUserIds: staff.map((member) => member.userId),
  });

  if (!rule.allowed) {
    throw new AppError(httpStatus.BAD_REQUEST, rule.reason);
  }

  // idempotent: following twice changes nothing
  const followersCount = await prisma.$transaction(async (tx) => {
    const { count } = await tx.dealerFollower.createMany({
      data: [{ dealerId: dealer.id, userId: user.userId }],
      skipDuplicates: true,
    });

    const updated = await tx.dealer.update({
      where: { id: dealer.id },
      data: { followersCount: { increment: count } },
      select: { followersCount: true },
    });

    return updated.followersCount;
  });

  return { isFollowing: true, followersCount };
};

const unfollowDealer = async (user: RequestUser, slug: string) => {
  const dealer = await findDealerBySlug(slug);

  const followersCount = await prisma.$transaction(async (tx) => {
    const { count } = await tx.dealerFollower.deleteMany({
      where: { dealerId: dealer.id, userId: user.userId },
    });

    const updated = await tx.dealer.update({
      where: { id: dealer.id },
      data: { followersCount: { decrement: count } },
      select: { followersCount: true },
    });

    return updated.followersCount;
  });

  return { isFollowing: false, followersCount };
};

const getMyFollowing = async (user: RequestUser, query: IQuery) => {
  const { page, limit, skip } = queryBuilder.buildPagination(query, 12);

  const where = { userId: user.userId };

  const [follows, total] = await Promise.all([
    prisma.dealerFollower.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: limit,
      skip,
      include: { dealer: { include: dealerInclude } },
    }),
    prisma.dealerFollower.count({ where }),
  ]);

  const ownerIds = follows.map((follow) => follow.dealer.ownerId);
  const listingCounts = ownerIds.length
    ? await prisma.listing.groupBy({
        by: ["sellerId"],
        where: {
          sellerId: { in: ownerIds },
          isDeleted: false,
          status: ListingStatus.APPROVED,
        },
        _count: { _all: true },
      })
    : [];

  return {
    data: follows.map((follow) => ({
      followedAt: follow.createdAt,
      // a suspended storefront stays in the list, marked unavailable
      isAvailable: isStorefrontPublic(follow.dealer),
      dealer: toDealerCard(
        follow.dealer,
        listingCounts.find((count) => count.sellerId === follow.dealer.ownerId)
          ?._count._all ?? 0,
      ),
    })),
    meta: queryBuilder.buildMeta(page, limit, total),
  };
};

const getMyFollowers = async (user: RequestUser, query: IQuery) => {
  const context = await resolveDealerContext(user);
  assertDealerPermission(context);
  const dealerId = requireDealerId(context);

  const { page, limit, skip } = queryBuilder.buildPagination(query, 20);

  const where: Prisma.DealerFollowerWhereInput = {
    dealerId,
    ...(query.searchTerm && {
      user: {
        name: { contains: String(query.searchTerm), mode: "insensitive" },
      },
    }),
  };

  const [followers, total] = await Promise.all([
    prisma.dealerFollower.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: limit,
      skip,
      include: {
        // contact details stay private: followers are not leads
        user: {
          select: { id: true, name: true, imageUrl: true, district: true },
        },
      },
    }),
    prisma.dealerFollower.count({ where }),
  ]);

  return {
    data: followers.map((follower) => ({
      id: follower.id,
      followedAt: follower.createdAt,
      user: follower.user,
    })),
    meta: queryBuilder.buildMeta(page, limit, total),
  };
};

/*
 * listing.approved on a dealer listing → in-app notice to followers.
 * Once per listing (Redis), so re-approval after an edit is silent.
 */
const notifyFollowersOfNewListing = async (event: {
  listingId: string;
  sellerId: string;
  title: string;
  slug: string;
}) => {
  const dealer = await prisma.dealer.findUnique({
    where: { ownerId: event.sellerId },
    include: dealerInclude,
  });

  if (!dealer || !isStorefrontPublic(dealer) || dealer.followersCount === 0) {
    return 0;
  }

  const isFirst = await redisClient.set(
    `dealer-new-listing:${event.listingId}`,
    "1",
    { condition: "NX", expiration: { type: "EX", value: 90 * 24 * 60 * 60 } },
  );

  if (!isFirst) return 0;

  let notified = 0;
  let cursor: string | undefined;

  // in pages, so a dealer with many followers never loads them all at once
  for (;;) {
    const page = await prisma.dealerFollower.findMany({
      where: { dealerId: dealer.id },
      orderBy: { id: "asc" },
      take: 500,
      ...(cursor && { skip: 1, cursor: { id: cursor } }),
      select: { id: true, userId: true },
    });

    if (!page.length) break;

    notified += await NotificationService.notifyUsers(
      page.map((follower) => follower.userId),
      {
        type: NotificationType.DEALER_NEW_LISTING,
        title: `New from ${dealer.businessName}`,
        body: `"${event.title}" is now on sale.`,
        link: `/listings/${event.slug}`,
        data: { listingId: event.listingId, dealerId: dealer.id },
        ctaLabel: "View listing",
      },
    );

    cursor = page[page.length - 1].id;
  }

  return notified;
};

// ============================================
// Staff (dealer)
// ============================================

const staffInclude = {
  user: {
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      imageUrl: true,
      status: true,
      lastLoginAt: true,
      needPasswordChange: true,
    },
  },
} satisfies Prisma.DealerStaffInclude;

type TStaffRow = Prisma.DealerStaffGetPayload<{ include: typeof staffInclude }>;

const toStaffMember = (member: TStaffRow, openLeads = 0) => ({
  id: member.id,
  userId: member.userId,
  staffRole: member.staffRole,
  isActive: member.isActive,
  createdAt: member.createdAt,
  updatedAt: member.updatedAt,
  openLeads,
  user: {
    ...member.user,
    // still on the temporary password = never signed in properly
    hasSignedIn: !member.user.needPasswordChange,
  },
});

const OPEN_LEAD_STATUSES = [
  LeadStatus.NEW,
  LeadStatus.CONTACTED,
  LeadStatus.TEST_RIDE,
];

const findStaffMemberOrThrow = async (dealerId: string, id: string) => {
  const member = isUuid(id)
    ? await prisma.dealerStaff.findFirst({
        where: { id, dealerId },
        include: staffInclude,
      })
    : null;

  if (!member) {
    throw new AppError(httpStatus.NOT_FOUND, "Staff member not found");
  }

  return member;
};

const getMyStaff = async (user: RequestUser, query: IQuery) => {
  const context = await resolveDealerContext(user);
  assertDealerPermission(context);
  const dealerId = requireDealerId(context);

  const andConditions: Prisma.DealerStaffWhereInput[] = [{ dealerId }];

  if (query.isActive === "true" || query.isActive === "false") {
    andConditions.push({ isActive: query.isActive === "true" });
  }

  if (query.staffRole === "MANAGER" || query.staffRole === "SALES") {
    andConditions.push({ staffRole: query.staffRole });
  }

  if (query.searchTerm) {
    andConditions.push({
      user: {
        OR: [
          { name: { contains: String(query.searchTerm), mode: "insensitive" } },
          {
            email: { contains: String(query.searchTerm), mode: "insensitive" },
          },
        ],
      },
    });
  }

  const [members, leadCounts, total] = await Promise.all([
    prisma.dealerStaff.findMany({
      where: { AND: andConditions },
      orderBy: [{ isActive: "desc" }, { createdAt: "asc" }],
      include: staffInclude,
    }),
    prisma.lead.groupBy({
      by: ["assignedToId"],
      where: { dealerId, status: { in: OPEN_LEAD_STATUSES } },
      _count: { _all: true },
    }),
    prisma.dealerStaff.count({ where: { dealerId } }),
  ]);

  return {
    data: members.map((member) =>
      toStaffMember(
        member,
        leadCounts.find((count) => count.assignedToId === member.userId)?._count
          ._all ?? 0,
      ),
    ),
    // limit = the staff seats the dealer's plan allows (DEALER_MAX_STAFF if the plan sets none)
    meta: queryBuilder.buildMeta(
      1,
      await getDealerStaffLimit(context.ownerId),
      total,
    ),
  };
};

const createStaff = async (
  actor: TAuditActor,
  user: RequestUser,
  payload: ICreateDealerStaffPayload,
) => {
  const context = await resolveDealerContext(user);

  if (!context.isOwner) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "Only the dealer can add staff accounts",
    );
  }

  const dealer = await findMyDealerOrThrow(context);

  const existingUser = await prisma.user.findFirst({
    where: {
      OR: [
        { email: payload.email },
        ...(payload.phone ? [{ phone: payload.phone }] : []),
      ],
    },
    select: { id: true },
  });

  if (existingUser) {
    throw new AppError(
      httpStatus.CONFLICT,
      "An account with this email or phone already exists. Staff need their own work email.",
    );
  }

  const tempPassword = generateRandomPassword();
  const hashedPassword = await bcrypt.hash(
    tempPassword,
    Number(config.bcrypt_salt_rounds),
  );

  const member = await prisma.$transaction(async (tx) => {
    // one dealer at a time, so the staff limit cannot be raced past
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`dealer-staff:${dealer.id}`}::text))`;

    const count = await tx.dealerStaff.count({
      where: { dealerId: dealer.id },
    });

    // seats come from the dealer's plan (Phase 2 · Part 5)
    const maxStaff = await getDealerStaffLimit(dealer.ownerId, tx);

    if (!canAddStaff(count, maxStaff)) {
      throw new AppError(
        httpStatus.CONFLICT,
        `Your plan allows ${maxStaff} staff account${maxStaff === 1 ? "" : "s"}. Remove one or upgrade your plan to add another.`,
      );
    }

    const staffUser = await tx.user.create({
      data: {
        name: payload.name,
        email: payload.email,
        phone: payload.phone ?? null,
        password: hashedPassword,
        role: Role.DEALER_STAFF,
        authProvider: AuthProvider.CREDENTIALS,
        status: UserStatus.ACTIVE,
        needPasswordChange: true,
        // the dealer provided the address and the temp password is sent there
        emailVerified: true,
        createdById: actor.userId,
        division: dealer.division || null,
        district: dealer.district || null,
      },
      select: { id: true },
    });

    const created = await tx.dealerStaff.create({
      data: {
        dealerId: dealer.id,
        userId: staffUser.id,
        staffRole: payload.staffRole,
        createdById: actor.userId,
      },
      include: staffInclude,
    });

    await createAuditLog(
      {
        ...actor,
        action: AuditAction.CREATE,
        entity: "DealerStaff",
        entityId: created.id,
        newData: {
          dealerId: dealer.id,
          userId: staffUser.id,
          email: payload.email,
          staffRole: payload.staffRole,
        },
      },
      tx,
    );

    return created;
  });

  // Side effects AFTER commit: send the sign-in details
  await sendEmail({
    to: payload.email,
    subject: `${dealer.businessName} added you on ${config.app_name}`,
    template: "dealer-staff-invite",
    data: {
      name: payload.name,
      email: payload.email,
      tempPassword,
      dealerName: dealer.businessName,
      staffRole:
        payload.staffRole === DealerStaffRole.MANAGER ? "manager" : "sales",
    },
  });

  return toStaffMember(member);
};

/*
 * Deactivated staff cannot sign in (User INACTIVE, refresh tokens revoked)
 * and their open leads go back to the unassigned pile.
 */
const releaseStaffAccess = async (
  tx: Prisma.TransactionClient,
  dealerId: string,
  userId: string,
) => {
  await revokeAllUserRefreshTokens(userId, tx);

  await tx.lead.updateMany({
    where: {
      dealerId,
      assignedToId: userId,
      status: { in: OPEN_LEAD_STATUSES },
    },
    data: { assignedToId: null },
  });
};

const updateStaff = async (
  actor: TAuditActor,
  user: RequestUser,
  id: string,
  payload: IUpdateDealerStaffPayload,
) => {
  const context = await resolveDealerContext(user);

  if (!context.isOwner) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "Only the dealer can manage staff",
    );
  }

  const dealerId = requireDealerId(context);
  const member = await findStaffMemberOrThrow(dealerId, id);

  const deactivating = payload.isActive === false && member.isActive;
  const reactivating = payload.isActive === true && !member.isActive;

  if (reactivating && member.user.status === UserStatus.BLOCKED) {
    throw new AppError(
      httpStatus.CONFLICT,
      "This account was blocked by the platform and cannot be reactivated",
    );
  }

  const updated = await prisma.$transaction(async (tx) => {
    const result = await tx.dealerStaff.update({
      where: { id: member.id },
      data: {
        ...(payload.staffRole !== undefined && {
          staffRole: payload.staffRole,
        }),
        ...(payload.isActive !== undefined && { isActive: payload.isActive }),
      },
      include: staffInclude,
    });

    if (deactivating) {
      await tx.user.update({
        where: { id: member.userId },
        data: { status: UserStatus.INACTIVE },
      });
      await releaseStaffAccess(tx, dealerId, member.userId);
    }

    if (reactivating) {
      await tx.user.update({
        where: { id: member.userId },
        data: { status: UserStatus.ACTIVE },
      });
    }

    await createAuditLog(
      {
        ...actor,
        action: AuditAction.UPDATE,
        entity: "DealerStaff",
        entityId: member.id,
        oldData: { staffRole: member.staffRole, isActive: member.isActive },
        newData: { staffRole: result.staffRole, isActive: result.isActive },
      },
      tx,
    );

    return result;
  });

  return toStaffMember(updated);
};

/*
 * Removes the staff member for good: the account is soft-deleted (same as
 * an admin delete) and the seat is freed. History (lead activities) keeps
 * their name.
 */
const deleteStaff = async (
  actor: TAuditActor,
  user: RequestUser,
  id: string,
) => {
  const context = await resolveDealerContext(user);

  if (!context.isOwner) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "Only the dealer can manage staff",
    );
  }

  const dealerId = requireDealerId(context);
  const member = await findStaffMemberOrThrow(dealerId, id);

  await prisma.$transaction(async (tx) => {
    await releaseStaffAccess(tx, dealerId, member.userId);

    await tx.dealerStaff.delete({ where: { id: member.id } });

    await tx.user.update({
      where: { id: member.userId },
      data: {
        isDeleted: true,
        status: UserStatus.INACTIVE,
        deletedAt: new Date(),
      },
    });

    await createAuditLog(
      {
        ...actor,
        action: AuditAction.DELETE,
        entity: "DealerStaff",
        entityId: member.id,
        oldData: {
          userId: member.userId,
          email: member.user.email,
          staffRole: member.staffRole,
        },
      },
      tx,
    );
  });
};

// ============================================
// Inventory (dealer + staff)
// ============================================

const getMyInventory = async (user: RequestUser, query: IQuery) => {
  const context = await resolveDealerContext(user);
  const { page, limit, skip } = queryBuilder.buildPagination(query, 20);

  const baseWhere: ListingWhereInput = {
    sellerId: context.ownerId,
    isDeleted: false,
  };
  const andConditions: ListingWhereInput[] = [baseWhere];

  if (
    typeof query.status === "string" &&
    (Object.values(ListingStatus) as string[]).includes(query.status)
  ) {
    andConditions.push({ status: query.status as ListingStatus });
  }

  if (query.searchTerm) {
    andConditions.push({
      searchText: { contains: String(query.searchTerm), mode: "insensitive" },
    });
  }

  if (query.vehicleTypeId && isUuid(query.vehicleTypeId)) {
    andConditions.push({ vehicleTypeId: query.vehicleTypeId });
  }

  if (query.brandId && isUuid(query.brandId)) {
    andConditions.push({ brandId: query.brandId });
  }

  const orderBy = queryBuilder.buildSort(
    query,
    ["updatedAt", "createdAt", "price", "year", "viewsCount"],
    "updatedAt",
  );

  const where = { AND: andConditions };

  const [listings, total, statusGroups, openLeads] = await Promise.all([
    prisma.listing.findMany({
      where,
      orderBy,
      take: limit,
      skip,
      include: listingCardInclude,
    }),
    prisma.listing.count({ where }),
    prisma.listing.groupBy({
      by: ["status"],
      where: baseWhere,
      _count: { _all: true },
    }),
    context.dealerId
      ? prisma.lead.groupBy({
          by: ["listingId"],
          where: {
            dealerId: context.dealerId,
            status: { in: OPEN_LEAD_STATUSES },
            listingId: { not: null },
          },
          _count: { _all: true },
        })
      : [],
  ]);

  return {
    data: listings.map((listing) => ({
      ...toListingCard(listing),
      openLeads:
        openLeads.find((group) => group.listingId === listing.id)?._count
          ._all ?? 0,
    })),
    meta: {
      ...queryBuilder.buildMeta(page, limit, total),
      statusCounts: Object.fromEntries(
        Object.values(ListingStatus).map((status) => [
          status,
          statusGroups.find((group) => group.status === status)?._count._all ??
            0,
        ]),
      ) as Record<ListingStatus, number>,
      canManage: canActAs(context),
    },
  };
};

// ============================================
// CSV inventory import (dealer + managers)
// ============================================

const findActiveVehicleType = async (vehicleTypeId: string) => {
  const vehicleType = isUuid(vehicleTypeId)
    ? await prisma.vehicleType.findUnique({ where: { id: vehicleTypeId } })
    : null;

  if (!vehicleType?.isActive) {
    throw new AppError(httpStatus.NOT_FOUND, "Vehicle type not found");
  }

  return vehicleType;
};

// active brands of the vehicle type, with their active models of that type
const loadBrandLookup = async (
  vehicleTypeId: string,
): Promise<TBrandLookup[]> => {
  const links = await prisma.brandVehicleType.findMany({
    where: { vehicleTypeId, brand: { isActive: true } },
    select: {
      brand: {
        select: {
          id: true,
          name: true,
          slug: true,
          models: {
            where: { vehicleTypeId, isActive: true },
            select: { id: true, name: true, slug: true },
          },
        },
      },
    },
  });

  return links.map((link) => link.brand);
};

const importInclude = {
  vehicleType: { select: { id: true, name: true, slug: true } },
  createdBy: { select: { id: true, name: true } },
} satisfies Prisma.InventoryImportInclude;

type TImportRow = Prisma.InventoryImportGetPayload<{
  include: typeof importInclude;
}>;

const toImportSummary = (item: TImportRow) => ({
  id: item.id,
  fileName: item.fileName,
  status: item.status,
  totalRows: item.totalRows,
  validCount: item.validCount,
  invalidCount: item.totalRows - item.validCount,
  createdCount: item.createdCount,
  failedCount: item.failedCount,
  vehicleType: item.vehicleType,
  createdBy: item.createdBy,
  startedAt: item.startedAt,
  finishedAt: item.finishedAt,
  createdAt: item.createdAt,
  updatedAt: item.updatedAt,
});

const toImportDetail = (item: TImportRow) => {
  const rows = (item.rows ?? []) as unknown as IInventoryImportRow[];

  return {
    ...toImportSummary(item),
    rowErrors: item.rowErrors as unknown as IInventoryImportError[],
    rowWarnings: item.rowWarnings as unknown as IInventoryImportWarning[],
    createdListingIds: item.createdListingIds,
    // the preview the dealer checks before confirming
    rows: rows.map((row) => ({
      row: row.row,
      title: row.title,
      brandName: row.brandName,
      modelName: row.modelName,
      year: row.year,
      price: row.price,
      condition: row.condition,
      mileage: row.mileage,
      district: row.district,
      imageCount: row.imageUrls.length,
      specCount: Object.keys(row.specs).length,
    })),
  };
};

const findImportOrThrow = async (dealerId: string, id: string) => {
  const item = isUuid(id)
    ? await prisma.inventoryImport.findFirst({
        where: { id, dealerId },
        include: importInclude,
      })
    : null;

  if (!item) {
    throw new AppError(httpStatus.NOT_FOUND, "Import not found");
  }

  return item;
};

const getImportTemplate = async (user: RequestUser, vehicleTypeId: string) => {
  assertDealerPermission(await resolveDealerContext(user));

  const vehicleType = await findActiveVehicleType(vehicleTypeId);

  return {
    fileName: `${vehicleType.slug}-inventory-template.csv`,
    csv: buildTemplateCsv(parseAttributes(vehicleType.attributes)),
  };
};

const getImportColumns = async (user: RequestUser, vehicleTypeId: string) => {
  assertDealerPermission(await resolveDealerContext(user));

  const vehicleType = await findActiveVehicleType(vehicleTypeId);

  return {
    vehicleType: {
      id: vehicleType.id,
      name: vehicleType.name,
      slug: vehicleType.slug,
    },
    maxRows: config.inventory_import_max_rows,
    columns: buildColumnGuide(parseAttributes(vehicleType.attributes)),
  };
};

/*
 * Upload = parse + check every row. Nothing is created yet: the dealer
 * sees the preview and confirms. File-level problems (not CSV, unknown
 * columns, too many rows) are a 400 and nothing is saved.
 */
const createImport = async (
  user: RequestUser,
  payload: ICreateInventoryImportPayload,
  file: Express.Multer.File | null,
) => {
  const context = await resolveDealerContext(user);
  assertDealerPermission(context);
  const dealer = await findMyDealerOrThrow(context);

  if (!file) {
    throw new AppError(httpStatus.BAD_REQUEST, "Choose a CSV file to upload");
  }

  const vehicleType = await findActiveVehicleType(payload.vehicleTypeId);
  const attributes = parseAttributes(vehicleType.attributes);

  const parsed = parseInventoryCsv(
    file.buffer,
    attributes,
    config.inventory_import_max_rows,
  );

  if (!parsed.ok) {
    throw new AppError(httpStatus.BAD_REQUEST, parsed.message);
  }

  const brands = await loadBrandLookup(vehicleType.id);
  const fallbackLocation = findDistrict(dealer.division, dealer.district)
    ? { division: dealer.division, district: dealer.district }
    : null;

  const rows: IInventoryImportRow[] = [];
  const rowErrors: IInventoryImportError[] = [];

  for (const record of parsed.records) {
    const result = normalizeInventoryRow(record, {
      brands,
      attributes,
      fallbackLocation,
    });

    if (result.ok) rows.push(result.row);
    else rowErrors.push(...result.errors);
  }

  const created = await prisma.inventoryImport.create({
    data: {
      dealerId: dealer.id,
      createdById: user.userId,
      vehicleTypeId: vehicleType.id,
      fileName: file.originalname.slice(0, 120),
      status: InventoryImportStatus.VALIDATED,
      totalRows: parsed.records.length,
      validCount: rows.length,
      rows: rows as unknown as Prisma.InputJsonValue,
      rowErrors: rowErrors as unknown as Prisma.InputJsonValue,
    },
    include: importInclude,
  });

  return toImportDetail(created);
};

const getImports = async (user: RequestUser, query: IQuery) => {
  const context = await resolveDealerContext(user);
  assertDealerPermission(context);
  const dealerId = requireDealerId(context);

  const { page, limit, skip } = queryBuilder.buildPagination(query, 10);

  const where: Prisma.InventoryImportWhereInput = {
    dealerId,
    ...(typeof query.status === "string" &&
      (Object.values(InventoryImportStatus) as string[]).includes(
        query.status,
      ) && { status: query.status as InventoryImportStatus }),
  };

  const [imports, total] = await Promise.all([
    prisma.inventoryImport.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: limit,
      skip,
      include: importInclude,
    }),
    prisma.inventoryImport.count({ where }),
  ]);

  return {
    data: imports.map(toImportSummary),
    meta: queryBuilder.buildMeta(page, limit, total),
  };
};

const getImportById = async (user: RequestUser, id: string) => {
  const context = await resolveDealerContext(user);
  assertDealerPermission(context);

  return toImportDetail(await findImportOrThrow(requireDealerId(context), id));
};

const confirmImport = async (
  actor: TAuditActor,
  user: RequestUser,
  id: string,
) => {
  const context = await resolveDealerContext(user);
  assertDealerPermission(context);
  const item = await findImportOrThrow(requireDealerId(context), id);

  if (item.status !== InventoryImportStatus.VALIDATED) {
    throw new AppError(httpStatus.CONFLICT, "This import was already started");
  }

  if (item.validCount === 0) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "No valid rows to import. Fix the errors and upload the file again.",
    );
  }

  const { count } = await prisma.inventoryImport.updateMany({
    where: { id: item.id, status: InventoryImportStatus.VALIDATED },
    data: { status: InventoryImportStatus.QUEUED },
  });

  if (count === 0) {
    throw new AppError(httpStatus.CONFLICT, "This import was already started");
  }

  await createAuditLog({
    ...actor,
    action: AuditAction.CREATE,
    entity: "InventoryImport",
    entityId: item.id,
    newData: { fileName: item.fileName, rows: item.validCount },
  });

  await enqueueJob<IInventoryImportJob>(
    QUEUE_NAMES.inventoryImport,
    "import-rows",
    { importId: item.id },
    // one job per import, even if confirm is retried
    { jobId: `inventory-import-${item.id}` },
  );

  return toImportDetail(await findImportOrThrow(item.dealerId, item.id));
};

/*
 * inventory-import job. Each row is its own transaction, so one bad row
 * never undoes the others. Image links are fetched by Cloudinary; a link
 * that fails is a warning, not a failed row (photos can be added later).
 */
const processInventoryImport = async ({ importId }: IInventoryImportJob) => {
  const { count } = await prisma.inventoryImport.updateMany({
    where: { id: importId, status: InventoryImportStatus.QUEUED },
    data: { status: InventoryImportStatus.PROCESSING, startedAt: new Date() },
  });

  if (count === 0) return "skipped: not queued";

  const item = await prisma.inventoryImport.findUniqueOrThrow({
    where: { id: importId },
    include: { dealer: { include: dealerInclude } },
  });

  const rows = item.rows as unknown as IInventoryImportRow[];
  const rowErrors = [...(item.rowErrors as unknown as IInventoryImportError[])];
  const rowWarnings: IInventoryImportWarning[] = [];
  const createdListingIds: string[] = [];
  let failedCount = 0;

  // the catalog may have changed since the upload
  const brands = await loadBrandLookup(item.vehicleTypeId);
  const ownerId = item.dealer.ownerId;

  for (const [index, row] of rows.entries()) {
    const brand = brands.find((entry) => entry.id === row.brandId);
    const modelOk =
      !row.vehicleModelId ||
      Boolean(brand?.models.some((model) => model.id === row.vehicleModelId));

    if (!brand || !modelOk) {
      failedCount += 1;
      rowErrors.push({
        row: row.row,
        field: brand ? "model" : "brand",
        message: "This brand or model was removed from the catalog meanwhile",
      });
      continue;
    }

    try {
      const centre = findDistrict(row.division, row.district);

      const listing = await prisma.$transaction(async (tx) => {
        const created = await tx.listing.create({
          data: {
            slug: generateListingSlug([row.brandName, row.modelName, row.year]),
            sellerId: ownerId,
            vehicleTypeId: item.vehicleTypeId,
            brandId: row.brandId,
            vehicleModelId: row.vehicleModelId,
            title: row.title,
            description: row.description,
            price: row.price,
            isNegotiable: row.isNegotiable,
            condition: row.condition,
            year: row.year,
            mileage: row.mileage,
            color: row.color,
            specs: row.specs as Prisma.InputJsonValue,
            division: row.division,
            district: row.district,
            area: row.area,
            latitude: centre?.lat ?? null,
            longitude: centre?.lng ?? null,
            status: ListingStatus.DRAFT,
          },
          select: { id: true },
        });

        await syncSearch(created.id, tx);

        return created;
      });

      createdListingIds.push(listing.id);

      if (row.imageUrls.length) {
        const uploads = await Promise.allSettled(
          row.imageUrls.map((url) =>
            uploadUrlToCloudinary(url, {
              folder: `${config.app_name.toLowerCase()}/listings/${listing.id}`,
            }),
          ),
        );

        const uploaded = uploads.flatMap((result, position) => {
          if (result.status === "fulfilled") return [result.value];

          rowWarnings.push({
            row: row.row,
            message: `Image ${position + 1} could not be fetched: ${row.imageUrls[position].slice(0, 80)}`,
          });

          return [];
        });

        if (uploaded.length) {
          await prisma.listingImage.createMany({
            data: uploaded.map((image, position) => ({
              listingId: listing.id,
              url: image.secure_url,
              publicId: image.public_id,
              sortOrder: position,
              isCover: position === 0,
            })),
          });
        }
      }
    } catch (error) {
      failedCount += 1;
      rowErrors.push({
        row: row.row,
        field: "row",
        message: "Could not create this listing. Try this row again.",
      });
      console.error(
        `Inventory import ${importId} row ${row.row} failed:`,
        error,
      );
    }

    // progress for the dashboard every 25 rows
    if ((index + 1) % 25 === 0) {
      await prisma.inventoryImport.update({
        where: { id: importId },
        data: { createdCount: createdListingIds.length, failedCount },
      });
    }
  }

  const status =
    createdListingIds.length === 0
      ? InventoryImportStatus.FAILED
      : InventoryImportStatus.COMPLETED;

  await prisma.inventoryImport.update({
    where: { id: importId },
    data: {
      status,
      createdCount: createdListingIds.length,
      failedCount,
      createdListingIds,
      rowErrors: rowErrors as unknown as Prisma.InputJsonValue,
      rowWarnings: rowWarnings as unknown as Prisma.InputJsonValue,
      finishedAt: new Date(),
    },
  });

  appEvents.emit("inventoryImport.finished", {
    importId,
    dealerId: item.dealerId,
    createdById: item.createdById,
    fileName: item.fileName,
    status,
    createdCount: createdListingIds.length,
    failedCount,
  });

  return `created ${createdListingIds.length}, failed ${failedCount}`;
};

/*
 * Hourly sweep: an import stuck in PROCESSING (worker crashed) or QUEUED
 * (Redis lost the job) is marked FAILED so the dealer can upload again.
 */
const failStaleImports = async () => {
  const now = Date.now();

  const { count } = await prisma.inventoryImport.updateMany({
    where: {
      OR: [
        {
          status: InventoryImportStatus.PROCESSING,
          startedAt: { lt: new Date(now - 60 * 60 * 1000) },
        },
        {
          status: InventoryImportStatus.QUEUED,
          updatedAt: { lt: new Date(now - 6 * 60 * 60 * 1000) },
        },
      ],
    },
    data: { status: InventoryImportStatus.FAILED, finishedAt: new Date() },
  });

  return count;
};

// ============================================
// Admin
// ============================================

const getAllDealers = async (query: IQuery) => {
  const { page, limit, skip } = queryBuilder.buildPagination(query, 20);

  const orderBy = queryBuilder.buildSort(
    query,
    ["createdAt", "businessName", "followersCount"],
    "createdAt",
  );

  const andConditions: DealerWhereInput[] = [];

  const searchCondition = queryBuilder.buildSearch(query.searchTerm, [
    "businessName",
    "slug",
    "district",
    "owner.email",
    "owner.name",
  ]);

  if (searchCondition) andConditions.push(searchCondition as DealerWhereInput);

  if (query.isActive === "true" || query.isActive === "false") {
    andConditions.push({ isActive: query.isActive === "true" });
  }

  if (query.verified === "true") {
    andConditions.push({ owner: { dealerVerifiedAt: { not: null } } });
  } else if (query.verified === "false") {
    andConditions.push({ owner: { dealerVerifiedAt: null } });
  }

  const where = { AND: andConditions };

  const [dealers, total] = await Promise.all([
    prisma.dealer.findMany({
      where,
      orderBy,
      take: limit,
      skip,
      include: {
        ...dealerInclude,
        _count: { select: { staff: true, leads: true } },
      },
    }),
    prisma.dealer.count({ where }),
  ]);

  const listingCounts = dealers.length
    ? await prisma.listing.groupBy({
        by: ["sellerId"],
        where: {
          sellerId: { in: dealers.map((dealer) => dealer.ownerId) },
          isDeleted: false,
          status: ListingStatus.APPROVED,
        },
        _count: { _all: true },
      })
    : [];

  return {
    data: dealers.map((dealer) => ({
      ...toDealerCard(
        dealer,
        listingCounts.find((count) => count.sellerId === dealer.ownerId)?._count
          ._all ?? 0,
      ),
      isActive: dealer.isActive,
      suspendedReason: dealer.suspendedReason,
      isPublic: isStorefrontPublic(dealer),
      createdAt: dealer.createdAt,
      owner: {
        id: dealer.owner.id,
        name: dealer.owner.name,
        email: dealer.owner.email,
        status: dealer.owner.status,
      },
      staffCount: dealer._count.staff,
      leadsCount: dealer._count.leads,
    })),
    meta: queryBuilder.buildMeta(page, limit, total),
  };
};

const updateDealerStatus = async (
  actor: TAuditActor,
  id: string,
  payload: IUpdateDealerStatusPayload,
) => {
  const dealer = isUuid(id)
    ? await prisma.dealer.findUnique({ where: { id } })
    : null;

  if (!dealer) {
    throw new AppError(httpStatus.NOT_FOUND, "Dealer not found");
  }

  if (dealer.isActive === payload.isActive) {
    throw new AppError(
      httpStatus.CONFLICT,
      payload.isActive
        ? "This storefront is already active"
        : "This storefront is already suspended",
    );
  }

  const updated = await prisma.dealer.update({
    where: { id },
    data: {
      isActive: payload.isActive,
      suspendedReason: payload.isActive ? null : (payload.reason ?? null),
    },
    include: dealerInclude,
  });

  // Side effects AFTER commit
  await createAuditLog({
    ...actor,
    action: payload.isActive ? AuditAction.APPROVE : AuditAction.REJECT,
    entity: "Dealer",
    entityId: id,
    oldData: { isActive: dealer.isActive },
    newData: { isActive: updated.isActive, reason: payload.reason ?? null },
  });

  await NotificationService.notify(dealer.ownerId, {
    type: NotificationType.SYSTEM,
    title: payload.isActive
      ? "Your storefront is visible again"
      : "Your storefront was suspended",
    body: payload.isActive
      ? `${dealer.businessName} is back on ${config.app_name}.`
      : `Buyers can no longer open ${dealer.businessName}. Reason: ${payload.reason}`,
    link: (role) => dashboardLink(role, "/storefront"),
    data: { dealerId: id },
    ctaLabel: "Open storefront settings",
  });

  return {
    ...toDealerProfile(updated),
    isActive: updated.isActive,
    suspendedReason: updated.suspendedReason,
    isPublic: isStorefrontPublic(updated),
  };
};

export const DealerService = {
  createMyDealer,
  getMyDealer,
  updateMyDealer,
  getDealers,
  getDealerBySlug,
  getDealerListings,
  getDealerReviews,
  followDealer,
  unfollowDealer,
  getMyFollowing,
  getMyFollowers,
  notifyFollowersOfNewListing,
  getMyStaff,
  createStaff,
  updateStaff,
  deleteStaff,
  getMyInventory,
  getImportTemplate,
  getImportColumns,
  createImport,
  getImports,
  getImportById,
  confirmImport,
  processInventoryImport,
  failStaleImports,
  getAllDealers,
  updateDealerStatus,
};
