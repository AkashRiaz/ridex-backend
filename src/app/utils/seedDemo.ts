/*
 * Demo data seed. Run with: npm run seed
 * Idempotent: every step checks before inserting, like seed.ts.
 *
 * Steps are filled in as their modules are built:
 *   Phase 1 → seedDemoUsers, seedVehicleTypes, seedBrandsAndModels, seedSampleListings,
 *             seedDemoConversations, seedDemoTrust, seedModerationHistory,
 *             seedVerificationRequests, seedDemoEngagement, seedDemoReviews, seedDemoReports
 *   Phase 2 → seedDemoOffers, seedDemoTestRides, seedDemoSavedSearches, seedFinancePartners,
 *             seedDemoLoanLeads, seedDemoDealers, seedPlans, seedDemoListingStats, seedDemoContent
 *   Phase 3 → seedDemoCommunity (posts, comments, likes, saves), seedGroups, seedBadges
 */
import bcrypt from "bcrypt";
import { Prisma } from "../../generated/prisma/client";
import {
  AuditAction,
  AuthProvider,
  BannerPlacement,
  BillingCycle,
  BoostSource,
  BoostType,
  CommentStatus,
  ContentStatus,
  CouponDiscountType,
  CouponRedemptionStatus,
  CouponScope,
  CouponSource,
  DealerStaffRole,
  DocumentKind,
  EmploymentType,
  HomeSectionType,
  InventoryImportStatus,
  InvoiceItemType,
  InvoicePurpose,
  InvoiceStatus,
  LeadActivityType,
  LeadSource,
  LeadStatus,
  ListingStatus,
  LoanLeadStatus,
  MessageType,
  NotificationCategory,
  NotificationType,
  OfferStatus,
  PaymentGateway,
  PaymentMethod,
  PaymentStatus,
  PostMediaType,
  PostStatus,
  ReferralStatus,
  ReportReason,
  ReportStatus,
  ReportTargetType,
  Role,
  SavedSearchAlertFrequency,
  SavedSearchMatchKind,
  TestRideStatus,
  UserStatus,
  VerificationStatus,
  VerificationType,
} from "../../generated/prisma/enums";
import { config } from "../config";
import { validateSpecs } from "../helper/buildDynamicSpecSchema";
import { findDistrict } from "../helper/bdLocations";
import { generateSlug } from "../helper/generateSlug";
import { prisma } from "../lib/prisma";
import { syncSearch } from "../module/listing/listing.service";
import { buildLoanTerms } from "../module/loanLead/loanLead.utils";
import { recalculateSellerRating } from "../module/review/review.utils";
import {
  buildSavedSearchName,
  canonicalizeSearchQuery,
  describeSearchQuery,
  hashSearchQuery,
} from "../module/savedSearch/savedSearch.utils";
import {
  listingMatchesFilters,
  resolveSearchFilters,
} from "../module/search/search.service";
import { AnalyticsService } from "../module/analytics/analytics.service";
import { buildExcerpt, computeReadingMinutes } from "../module/blog/blog.utils";
import { BoostService } from "../module/boost/boost.service";
import { formatInvoiceNumber } from "../module/invoice/invoice.utils";
import { SubscriptionService } from "../module/subscription/subscription.service";
import {
  addMonths,
  nextCreditReset,
} from "../module/subscription/subscription.utils";
import { generateListingSlug } from "../module/listing/listing.utils";
import {
  offerExpiryDate,
  offerNoticeText,
  offerPreview,
} from "../module/offer/offer.utils";
import {
  testRideNoticeText,
  testRidePreview,
} from "../module/testRide/testRide.utils";
import {
  dayOfWeekOf,
  localTimeToUtc,
  shiftDateKey,
  toLocalDateKey,
} from "../helper/timeZone";
import { parseAttributes } from "../module/vehicleType/vehicleType.utils";
import { VehicleAttributesZodSchema } from "../module/vehicleType/vehicleType.validation";
import { seedBillingCatalog, seedSuperAdmin } from "./seed";
import {
  BIKE_ATTRIBUTES,
  BIKE_BRANDS,
  BIKE_VEHICLE_TYPE,
} from "./seedData/bikeCatalog";
import { createSampleDocumentPng } from "./seedData/sampleDocument";
import { createSampleBannerPng } from "./seedData/sampleBanner";
import { SEED_CATEGORIES, SEED_PAGES, SEED_POSTS } from "./seedData/cmsContent";
import {
  MARKET_LISTINGS,
  SAMPLE_LISTINGS,
  WORKFLOW_LISTINGS,
} from "./seedData/sampleListings";
import { cloudinary } from "../lib/cloudinary";
import { postImageFolder, postVideoFolder } from "../module/post/post.utils";
import { uploadToCloudinary } from "./uploadToCloudinary";

// ============================================
// Demo Users (one per role + extra accounts for testing)
// ============================================

type TDemoUser = {
  name: string;
  email: string;
  role: Role;
  status?: UserStatus;
  // soft-deleted account (user management "deleted" filter, restore)
  isDeleted?: boolean;
};

const DEMO_USERS: TDemoUser[] = [
  { name: "Demo Admin", email: "admin@ridex.demo", role: Role.ADMIN },
  {
    name: "Demo Moderator",
    email: "moderator@ridex.demo",
    role: Role.MODERATOR,
  },
  { name: "Demo Dealer", email: "dealer@ridex.demo", role: Role.DEALER },
  // sales staff of Demo Motors (sees only the leads assigned to them)
  {
    name: "Demo Dealer Staff",
    email: "dealer.staff@ridex.demo",
    role: Role.DEALER_STAFF,
  },
  // manager of Demo Motors (inventory, CSV imports, every lead)
  {
    name: "Demo Dealer Manager",
    email: "dealer.manager@ridex.demo",
    role: Role.DEALER_STAFF,
  },
  { name: "Demo Seller", email: "seller@ridex.demo", role: Role.SELLER },
  {
    name: "Demo Inspector",
    email: "inspector@ridex.demo",
    role: Role.INSPECTOR,
  },
  { name: "Demo Buyer", email: "buyer@ridex.demo", role: Role.BUYER },
  // second buyer: pending ID verification, a hidden review, a block
  { name: "Demo Buyer Two", email: "buyer2@ridex.demo", role: Role.BUYER },
  // unverified dealer with a pending dealer verification request
  { name: "Demo Dealer Two", email: "dealer2@ridex.demo", role: Role.DEALER },
  {
    name: "Blocked Rider",
    email: "blocked@ridex.demo",
    role: Role.BUYER,
    status: UserStatus.BLOCKED,
  },
  {
    name: "Deleted Rider",
    email: "deleted@ridex.demo",
    role: Role.BUYER,
    status: UserStatus.INACTIVE,
    isDeleted: true,
  },
];

export const seedDemoUsers = async () => {
  const password = config.demo_user_password;

  if (!password) {
    throw new Error("DEMO_USER_PASSWORD Missing In Env File!!!");
  }

  const hashedPassword = await bcrypt.hash(
    password,
    Number(config.bcrypt_salt_rounds),
  );

  for (const demoUser of DEMO_USERS) {
    const isUserExist = await prisma.user.findUnique({
      where: { email: demoUser.email },
    });

    if (isUserExist) {
      console.log(`${demoUser.role} demo user already exists!`);
      continue;
    }

    await prisma.user.create({
      data: {
        name: demoUser.name,
        email: demoUser.email,
        password: hashedPassword,
        role: demoUser.role,
        authProvider: AuthProvider.CREDENTIALS,
        status: demoUser.status ?? UserStatus.ACTIVE,
        emailVerified: true,
        ...(demoUser.isDeleted && { isDeleted: true, deletedAt: new Date() }),
      },
    });

    console.log(`${demoUser.role} demo user created: ${demoUser.email}`);
  }
};

// ============================================
// Vehicle types (bike first)
// ============================================

/*
 * Creates the bike vehicle type if missing.
 * An existing type is never overwritten, so admin edits are kept.
 */
export const seedVehicleTypes = async () => {
  const existing = await prisma.vehicleType.findUnique({
    where: { slug: BIKE_VEHICLE_TYPE.slug },
  });

  if (existing) {
    console.log("Bike vehicle type already exists!");
    return existing;
  }

  // same validation + normalisation as the API
  const attributes = VehicleAttributesZodSchema.parse(BIKE_ATTRIBUTES);

  const vehicleType = await prisma.vehicleType.create({
    data: {
      ...BIKE_VEHICLE_TYPE,
      attributes: attributes as unknown as Prisma.InputJsonValue,
    },
  });

  console.log(
    `Vehicle type created: ${vehicleType.name} (${attributes.length} attributes)`,
  );

  return vehicleType;
};

// ============================================
// Brands + models
// ============================================

export const seedBrandsAndModels = async () => {
  const bikeType = await prisma.vehicleType.findUniqueOrThrow({
    where: { slug: BIKE_VEHICLE_TYPE.slug },
  });

  const attributes = parseAttributes(bikeType.attributes);

  let brandCount = 0;
  let modelCount = 0;

  for (const seedBrand of BIKE_BRANDS) {
    const slug = generateSlug(seedBrand.name);

    let brand = await prisma.brand.findUnique({ where: { slug } });

    if (!brand) {
      brand = await prisma.brand.create({
        data: {
          name: seedBrand.name,
          slug,
          country: seedBrand.country,
          isPopular: seedBrand.isPopular,
        },
      });
      brandCount += 1;
    }

    // make sure the brand is linked to bikes
    await prisma.brandVehicleType.upsert({
      where: {
        brandId_vehicleTypeId: {
          brandId: brand.id,
          vehicleTypeId: bikeType.id,
        },
      },
      create: { brandId: brand.id, vehicleTypeId: bikeType.id },
      update: {},
    });

    for (const seedModel of seedBrand.models) {
      const existingModel = await prisma.vehicleModel.findUnique({
        where: { brandId_name: { brandId: brand.id, name: seedModel.name } },
      });

      if (existingModel) continue;

      const specs = validateSpecs(attributes, seedModel.specs, {
        partial: true,
      });

      if (!specs.success) {
        throw new Error(
          `Seed data for ${seedBrand.name} ${seedModel.name} is invalid: ${specs.message}`,
        );
      }

      await prisma.vehicleModel.create({
        data: {
          brandId: brand.id,
          vehicleTypeId: bikeType.id,
          name: seedModel.name,
          slug: generateSlug(seedModel.name),
          yearFrom: seedModel.yearFrom ?? null,
          defaultSpecs: specs.data as Prisma.InputJsonValue,
        },
      });

      modelCount += 1;
    }
  }

  console.log(
    `Brands seeded: ${BIKE_BRANDS.length} (${brandCount} new), models created: ${modelCount}`,
  );
};

// ============================================
// Sample listings
// ============================================

const DAY_MS = 24 * 60 * 60 * 1000;

// negative values are in the future
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);

/*
 * Demo listings by the demo seller and dealer: the approved catalogue plus
 * one or more listings in every status (WORKFLOW_LISTINGS), plus market
 * listings that give price insight enough comparables (MARKET_LISTINGS).
 * Idempotent per sample (seller + model + year + price), so an interrupted run can resume.
 */
export const seedSampleListings = async () => {
  const [seller, dealer] = await Promise.all([
    prisma.user.findUnique({ where: { email: "seller@ridex.demo" } }),
    prisma.user.findUnique({ where: { email: "dealer@ridex.demo" } }),
  ]);

  if (!seller || !dealer) {
    console.log("Demo seller/dealer missing — skipping sample listings.");
    return;
  }

  const bikeType = await prisma.vehicleType.findUniqueOrThrow({
    where: { slug: BIKE_VEHICLE_TYPE.slug },
  });

  const attributes = parseAttributes(bikeType.attributes);
  const expiresAt = new Date(
    Date.now() + config.listing_duration_days * 24 * 60 * 60 * 1000,
  );
  let created = 0;

  const moderator = await prisma.user.findUnique({
    where: { email: "moderator@ridex.demo" },
  });

  for (const [index, sample] of [
    ...SAMPLE_LISTINGS,
    ...WORKFLOW_LISTINGS,
    // comparables for price insight (Phase 2 · Part 2a)
    ...MARKET_LISTINGS,
  ].entries()) {
    const brand = await prisma.brand.findUnique({
      where: { slug: sample.brand },
    });
    const model = brand
      ? await prisma.vehicleModel.findUnique({
          where: { brandId_slug: { brandId: brand.id, slug: sample.model } },
        })
      : null;

    if (!brand || !model) {
      console.log(
        `Skipping sample listing: ${sample.brand}/${sample.model} not found`,
      );
      continue;
    }

    const sellerId = sample.seller === "dealer" ? dealer.id : seller.id;

    const alreadySeeded = await prisma.listing.findFirst({
      where: {
        sellerId,
        vehicleModelId: model.id,
        year: sample.year,
        price: sample.price,
      },
      select: { id: true },
    });

    if (alreadySeeded) continue;

    const specs = validateSpecs(attributes, model.defaultSpecs);

    if (!specs.success) {
      throw new Error(
        `Sample listing ${model.name} has invalid specs: ${specs.message}`,
      );
    }

    const centre = findDistrict(sample.division, sample.district);

    if (!centre) {
      throw new Error(`Sample listing ${model.name} has an invalid location`);
    }

    const status = sample.status ?? ListingStatus.APPROVED;
    // spread dates over the last few weeks for realistic "newest" sorting
    const happenedAt =
      sample.daysAgo === undefined
        ? new Date(Date.now() - index * 26 * 60 * 60 * 1000)
        : daysAgo(sample.daysAgo);
    const wasApproved =
      status === ListingStatus.APPROVED || status === ListingStatus.SOLD;

    const listing = await prisma.listing.create({
      data: {
        slug: generateListingSlug([brand.name, model.name, sample.year]),
        sellerId,
        vehicleTypeId: bikeType.id,
        brandId: brand.id,
        vehicleModelId: model.id,
        title: `${brand.name} ${model.name} ${sample.year}${sample.condition === "NEW" ? " (Brand new)" : ""}`,
        description: sample.description,
        price: sample.price,
        isNegotiable: sample.isNegotiable,
        condition: sample.condition,
        year: sample.year,
        mileage: sample.mileage,
        color: sample.color,
        specs: specs.data as Prisma.InputJsonValue,
        division: sample.division,
        district: sample.district,
        area: sample.area,
        // small offset so pins in one district do not overlap exactly
        latitude: centre.lat + ((index % 5) - 2) * 0.01,
        longitude: centre.lng + ((index % 3) - 1) * 0.01,
        status,
        submittedAt: status === ListingStatus.DRAFT ? null : happenedAt,
        // a sold bike was approved a few days before it sold
        approvedAt: wasApproved
          ? status === ListingStatus.SOLD
            ? new Date(happenedAt.getTime() - 3 * DAY_MS)
            : happenedAt
          : null,
        approvedById: wasApproved ? (moderator?.id ?? null) : null,
        rejectionReason: sample.rejectionReason ?? null,
        soldAt: status === ListingStatus.SOLD ? happenedAt : null,
        expiresAt: wasApproved
          ? sample.expiresInDays === undefined
            ? expiresAt
            : daysAgo(-sample.expiresInDays)
          : null,
        viewsCount: wasApproved ? (index * 37) % 400 : 0,
      },
    });

    await syncSearch(listing.id);
    created += 1;
  }

  console.log(`Sample listings created: ${created} (others already existed)`);
};

// ============================================
// Demo Conversations & Notifications (Phase 1 · Part 5)
// ============================================

type TSeedMessage = {
  from: "buyer" | "seller";
  body: string;
  minutesAgo: number;
};

const DEMO_THREADS: {
  sellerEmail: string;
  listingIndex: number;
  messages: TSeedMessage[];
}[] = [
  {
    sellerEmail: "seller@ridex.demo",
    listingIndex: 0,
    messages: [
      { from: "buyer", body: "Hi, is this still available?", minutesAgo: 180 },
      { from: "seller", body: "Yes, it's still available.", minutesAgo: 170 },
      {
        from: "buyer",
        body: "Are all the papers up to date? Can I see it this weekend?",
        minutesAgo: 160,
      },
      {
        from: "seller",
        body: "All papers are clear. Saturday afternoon works, I'm in Mirpur.",
        minutesAgo: 20,
      },
    ],
  },
  {
    sellerEmail: "dealer@ridex.demo",
    listingIndex: 0,
    messages: [
      { from: "buyer", body: "Can I take a test ride?", minutesAgo: 60 * 26 },
      {
        from: "seller",
        body: "You're welcome to come and see it. Our showroom is open 10am to 8pm.",
        minutesAgo: 60 * 25,
      },
    ],
  },
];

export const seedDemoConversations = async () => {
  const buyer = await prisma.user.findUnique({
    where: { email: "buyer@ridex.demo" },
  });

  if (!buyer) {
    console.log("Demo buyer missing. Skipping demo conversations.");
    return;
  }

  let created = 0;

  for (const thread of DEMO_THREADS) {
    const seller = await prisma.user.findUnique({
      where: { email: thread.sellerEmail },
    });
    if (!seller) continue;

    const listing = (
      await prisma.listing.findMany({
        where: {
          sellerId: seller.id,
          status: ListingStatus.APPROVED,
          isDeleted: false,
        },
        orderBy: { createdAt: "asc" },
        take: thread.listingIndex + 1,
        select: { id: true },
      })
    )[thread.listingIndex];

    if (!listing) continue;

    const exists = await prisma.conversation.findUnique({
      where: {
        listingId_buyerId: { listingId: listing.id, buyerId: buyer.id },
      },
    });

    if (exists) continue;

    const at = (minutesAgo: number) =>
      new Date(Date.now() - minutesAgo * 60 * 1000);
    const last = thread.messages[thread.messages.length - 1];
    // the buyer has read up to their own last message; newer seller replies stay unread
    const lastBuyerMessage = [...thread.messages]
      .reverse()
      .find((message) => message.from === "buyer");
    const buyerUnread = thread.messages.filter(
      (message) =>
        message.from === "seller" &&
        message.minutesAgo < (lastBuyerMessage?.minutesAgo ?? Infinity),
    ).length;

    await prisma.conversation.create({
      data: {
        listingId: listing.id,
        buyerId: buyer.id,
        sellerId: seller.id,
        lastMessageAt: at(last.minutesAgo),
        lastMessagePreview: last.body.slice(0, 120),
        lastMessageSenderId: last.from === "buyer" ? buyer.id : seller.id,
        buyerUnreadCount: buyerUnread,
        buyerLastReadAt: lastBuyerMessage
          ? at(lastBuyerMessage.minutesAgo)
          : null,
        sellerLastReadAt: at(last.minutesAgo),
        createdAt: at(thread.messages[0].minutesAgo),
        messages: {
          create: thread.messages.map((message) => ({
            senderId: message.from === "buyer" ? buyer.id : seller.id,
            body: message.body,
            createdAt: at(message.minutesAgo),
          })),
        },
      },
    });

    created++;
  }

  const hasNotifications = await prisma.notification.count({
    where: { userId: buyer.id },
  });

  if (!hasNotifications) {
    await prisma.notification.createMany({
      data: [
        {
          userId: buyer.id,
          type: NotificationType.WISHLIST_PRICE_DROP,
          category: NotificationCategory.PRICE_ALERTS,
          title: "Price drop on a saved listing",
          body: "A bike you saved is now cheaper. Take a look before it's gone.",
          link: "/buyer-dashboard/saved",
        },
        {
          userId: buyer.id,
          type: NotificationType.SYSTEM,
          category: NotificationCategory.ACCOUNT,
          title: `Welcome to ${config.app_name}`,
          body: "Message sellers, save listings and get alerts when prices drop.",
          link: "/listings",
          readAt: new Date(),
        },
      ],
    });
  }

  console.log(
    `Demo conversations created: ${created} (others already existed)`,
  );
};

// ============================================
// Demo activity (Phase 1 test data)
// ============================================

/*
 * Everything below makes each Phase 1 screen testable right after `npm run seed`:
 * trust badges, moderation history, verification queue, saved / recently viewed,
 * reviews, reports, blocks and quick replies. Every step checks before inserting.
 */

type TDemoUsers = Record<
  | "admin"
  | "moderator"
  | "seller"
  | "dealer"
  | "buyer"
  | "buyer2"
  | "dealer2"
  | "blocked",
  { id: string; name: string }
>;

const DEMO_EMAILS = {
  admin: "admin@ridex.demo",
  moderator: "moderator@ridex.demo",
  seller: "seller@ridex.demo",
  dealer: "dealer@ridex.demo",
  buyer: "buyer@ridex.demo",
  buyer2: "buyer2@ridex.demo",
  dealer2: "dealer2@ridex.demo",
  blocked: "blocked@ridex.demo",
} as const;

const loadDemoUsers = async (): Promise<TDemoUsers | null> => {
  const users = await prisma.user.findMany({
    where: { email: { in: Object.values(DEMO_EMAILS) } },
    select: { id: true, name: true, email: true },
  });
  const byEmail = new Map(users.map((user) => [user.email, user]));

  const entries = Object.entries(DEMO_EMAILS).map(([key, email]) => [
    key,
    byEmail.get(email),
  ]);

  if (entries.some(([, user]) => !user)) return null;

  return Object.fromEntries(entries) as TDemoUsers;
};

// approved, live listings of one seller, oldest first (stable across runs)
const liveListingsOf = (sellerId: string) =>
  prisma.listing.findMany({
    where: { sellerId, status: ListingStatus.APPROVED, isDeleted: false },
    orderBy: { createdAt: "asc" },
    select: { id: true, title: true },
  });

/*
 * Verified badges: the seller has phone + ID, the dealer has phone + dealer.
 * Each badge gets an APPROVED request (documents already purged), like a real approval.
 */
export const seedDemoTrust = async (users: TDemoUsers) => {
  const badges = [
    {
      user: users.seller,
      phone: "+8801700000001",
      type: VerificationType.ID,
      details: { fullName: users.seller.name, nidLast4: "4321" },
      field: "idVerifiedAt" as const,
    },
    {
      user: users.dealer,
      phone: "+8801700000002",
      type: VerificationType.DEALER,
      details: {
        businessName: "Demo Motors",
        tradeLicenseNumber: "TRAD/DNCC/012345/2024",
        division: "Dhaka",
        district: "Dhaka",
        area: "Tejgaon",
      },
      field: "dealerVerifiedAt" as const,
    },
  ];

  let created = 0;

  for (const badge of badges) {
    const exists = await prisma.verificationRequest.findFirst({
      where: { userId: badge.user.id, type: badge.type },
      select: { id: true },
    });

    if (exists) continue;

    created += 1;
    const reviewedAt = daysAgo(20);

    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: badge.user.id },
        data: {
          phone: badge.phone,
          phoneVerified: true,
          [badge.field]: reviewedAt,
        },
      });

      const request = await tx.verificationRequest.create({
        data: {
          userId: badge.user.id,
          type: badge.type,
          status: VerificationStatus.APPROVED,
          details: badge.details as Prisma.InputJsonValue,
          reviewedById: users.admin.id,
          reviewedAt,
          documentsPurgedAt: reviewedAt,
          createdAt: daysAgo(21),
        },
      });

      await tx.auditLog.create({
        data: {
          userId: users.admin.id,
          action: AuditAction.APPROVE,
          entity: "VerificationRequest",
          entityId: request.id,
          oldData: { status: VerificationStatus.PENDING },
          newData: { status: VerificationStatus.APPROVED, type: badge.type },
          createdAt: reviewedAt,
        },
      });
    });
  }

  console.log(
    `Demo trust badges created: ${created} (seller: phone + ID, dealer: phone + dealer)`,
  );
};

/*
 * Audit entries for the seeded approvals and rejection, so the moderator
 * dashboard and the audit log have history (decision counts come from the audit log).
 */
export const seedModerationHistory = async (users: TDemoUsers) => {
  const hasHistory = await prisma.auditLog.count({
    where: { userId: users.moderator.id, entity: "Listing" },
  });

  if (hasHistory) {
    console.log("Moderation history already exists!");
    return;
  }

  const decided = await prisma.listing.findMany({
    where: {
      sellerId: { in: [users.seller.id, users.dealer.id] },
      status: {
        in: [
          ListingStatus.APPROVED,
          ListingStatus.SOLD,
          ListingStatus.REJECTED,
        ],
      },
    },
    select: {
      id: true,
      status: true,
      approvedAt: true,
      submittedAt: true,
      rejectionReason: true,
    },
  });

  // two batched writes (the remote dev DB is too slow for a per-row transaction)
  await prisma.$transaction([
    prisma.listing.updateMany({
      where: { id: { in: decided.map((listing) => listing.id) } },
      data: { approvedById: users.moderator.id },
    }),
    prisma.auditLog.createMany({
      data: decided.map((listing) => {
        const isReject = listing.status === ListingStatus.REJECTED;

        return {
          userId: users.moderator.id,
          action: isReject ? AuditAction.REJECT : AuditAction.APPROVE,
          entity: "Listing",
          entityId: listing.id,
          oldData: { status: ListingStatus.PENDING },
          newData: {
            status: isReject ? ListingStatus.REJECTED : ListingStatus.APPROVED,
            reason: listing.rejectionReason ?? null,
          },
          createdAt: listing.approvedAt ?? listing.submittedAt ?? new Date(),
        };
      }),
    }),
  ]);

  console.log(`Moderation history created for ${decided.length} listing(s).`);
};

const DOCUMENT_SETS: Record<VerificationType, DocumentKind[]> = {
  [VerificationType.ID]: [
    DocumentKind.NID_FRONT,
    DocumentKind.NID_BACK,
    DocumentKind.SELFIE,
  ],
  [VerificationType.DEALER]: [DocumentKind.TRADE_LICENSE],
};

/*
 * Two PENDING requests for the admin verification queue.
 * Documents are generated placeholder PNGs uploaded privately to Cloudinary;
 * the step is skipped when Cloudinary is not configured.
 */
export const seedVerificationRequests = async (users: TDemoUsers) => {
  if (!config.cloudinary_cloud_name || !config.cloudinary_api_key) {
    console.log(
      "Cloudinary not configured. Skipping pending verification requests.",
    );
    return;
  }

  const pending = [
    {
      user: users.buyer2,
      type: VerificationType.ID,
      details: { fullName: users.buyer2.name, nidLast4: "8765" },
    },
    {
      user: users.dealer2,
      type: VerificationType.DEALER,
      details: {
        businessName: "Second Gear Bikes",
        tradeLicenseNumber: "TRAD/CCC/067890/2025",
        division: "Chattogram",
        district: "Chattogram",
        area: "Agrabad",
      },
    },
  ];

  let created = 0;

  for (const item of pending) {
    const exists = await prisma.verificationRequest.findFirst({
      where: { userId: item.user.id, type: item.type },
      select: { id: true },
    });

    if (exists) continue;

    const kinds = DOCUMENT_SETS[item.type];
    const uploaded = await Promise.all(
      kinds.map((kind) =>
        uploadToCloudinary(
          {
            buffer: createSampleDocumentPng(kind),
            mimetype: "image/png",
            originalname: `${kind.toLowerCase()}-sample.png`,
            size: 0,
          } as Express.Multer.File,
          {
            type: "private",
            folder: `${config.app_name.toLowerCase()}/verification/${item.user.id}`,
          },
        ),
      ),
    );

    await prisma.verificationRequest.create({
      data: {
        userId: item.user.id,
        type: item.type,
        details: item.details as Prisma.InputJsonValue,
        createdAt: daysAgo(1),
        documents: {
          create: uploaded.map((file, index) => ({
            kind: kinds[index],
            publicId: file.public_id,
            resourceType: file.resource_type,
            format: file.format,
            bytes: file.bytes,
          })),
        },
      },
    });

    created += 1;
  }

  console.log(`Pending verification requests created: ${created}`);
};

/*
 * Saved bikes (one already sold), recently viewed, a block and seller quick replies.
 */
export const seedDemoEngagement = async (users: TDemoUsers) => {
  const [sellerListings, dealerListings, soldListing] = await Promise.all([
    liveListingsOf(users.seller.id),
    liveListingsOf(users.dealer.id),
    prisma.listing.findFirst({
      where: { sellerId: users.seller.id, status: ListingStatus.SOLD },
      select: { id: true },
    }),
  ]);

  const saves = [
    ...[sellerListings[1], sellerListings[3], dealerListings[0]].map(
      (listing) => ({
        userId: users.buyer.id,
        listingId: listing?.id,
      }),
    ),
    { userId: users.buyer.id, listingId: soldListing?.id },
    { userId: users.buyer2.id, listingId: sellerListings[0]?.id },
    { userId: users.buyer2.id, listingId: dealerListings[1]?.id },
  ].filter((item): item is { userId: string; listingId: string } =>
    Boolean(item.listingId),
  );

  const saved = await prisma.wishlistItem.createMany({
    data: saves,
    skipDuplicates: true,
  });

  const viewed = [...sellerListings.slice(0, 4), ...dealerListings.slice(0, 2)];

  for (const [index, listing] of viewed.entries()) {
    await prisma.recentlyViewed.upsert({
      where: {
        userId_listingId: { userId: users.buyer.id, listingId: listing.id },
      },
      update: {},
      create: {
        userId: users.buyer.id,
        listingId: listing.id,
        viewedAt: new Date(Date.now() - (index + 1) * 3 * 60 * 60 * 1000),
      },
    });
  }

  await prisma.userBlock.createMany({
    data: [{ blockerId: users.buyer2.id, blockedId: users.blocked.id }],
    skipDuplicates: true,
  });

  const hasQuickReplies = await prisma.quickReply.count({
    where: { userId: users.seller.id },
  });

  if (!hasQuickReplies) {
    await prisma.quickReply.createMany({
      data: [
        "Yes, it's still available.",
        "The price is slightly negotiable for a quick buyer.",
        "You can see the bike in Mirpur on any weekend afternoon.",
      ].map((text, index) => ({
        userId: users.seller.id,
        text,
        sortOrder: index,
      })),
    });
  }

  console.log(
    `Saved bikes added: ${saved.count}, recently viewed: ${viewed.length}, block + quick replies ready.`,
  );
};

/*
 * Three reviews: a 5-star one with a seller reply, a 4-star one for the dealer,
 * and a 1-star one hidden by the moderator (does not count toward the rating).
 */
export const seedDemoReviews = async (users: TDemoUsers) => {
  const [sellerListings, dealerListings] = await Promise.all([
    liveListingsOf(users.seller.id),
    liveListingsOf(users.dealer.id),
  ]);

  const reviews = [
    {
      reviewer: users.buyer,
      seller: users.seller,
      listing: sellerListings[0],
      rating: 5,
      comment:
        "Honest seller. The bike was exactly as described and the papers were ready.",
      sellerReply: "Thanks for buying! Enjoy the ride.",
    },
    {
      reviewer: users.buyer,
      seller: users.dealer,
      listing: dealerListings[0],
      rating: 4,
      comment:
        "Good showroom and a smooth test ride. Paperwork took a little long.",
    },
    {
      reviewer: users.buyer2,
      seller: users.seller,
      listing: sellerListings[2],
      rating: 1,
      comment: "Total scam, call me on WhatsApp for a better deal!!!",
      hiddenReason: "Spam / off-platform contact",
    },
  ];

  let created = 0;

  for (const review of reviews) {
    if (!review.listing) continue;

    const exists = await prisma.review.findUnique({
      where: {
        reviewerId_listingId: {
          reviewerId: review.reviewer.id,
          listingId: review.listing.id,
        },
      },
      select: { id: true },
    });

    if (exists) continue;

    await prisma.$transaction(async (tx) => {
      await tx.review.create({
        data: {
          reviewerId: review.reviewer.id,
          sellerId: review.seller.id,
          listingId: review.listing.id,
          rating: review.rating,
          comment: review.comment,
          sellerReply: review.sellerReply ?? null,
          sellerRepliedAt: review.sellerReply ? daysAgo(2) : null,
          isHidden: Boolean(review.hiddenReason),
          hiddenReason: review.hiddenReason ?? null,
          createdAt: daysAgo(3),
        },
      });

      await recalculateSellerRating(tx, review.seller.id);
    });

    created += 1;
  }

  console.log(`Demo reviews created: ${created}`);
};

/*
 * Moderator queue: open reports on a listing, a user and a message, one in review,
 * plus a resolved and a dismissed report for the history filters.
 */
export const seedDemoReports = async (users: TDemoUsers) => {
  const [sellerListings, dealerListings, sellerMessage, hiddenReview] =
    await Promise.all([
      liveListingsOf(users.seller.id),
      liveListingsOf(users.dealer.id),
      prisma.message.findFirst({
        where: { senderId: users.seller.id },
        orderBy: { createdAt: "asc" },
        select: { id: true },
      }),
      prisma.review.findFirst({
        where: { reviewerId: users.buyer2.id, isHidden: true },
        select: { id: true },
      }),
    ]);

  const reports: Prisma.ReportCreateManyInput[] = [
    {
      reporterId: users.buyer.id,
      targetType: ReportTargetType.LISTING,
      listingId: sellerListings[4]?.id,
      reason: ReportReason.WRONG_INFO,
      details: "The listing says 2021 but the tax token shows 2019.",
      createdAt: daysAgo(1),
    },
    {
      reporterId: users.buyer2.id,
      targetType: ReportTargetType.USER,
      reportedUserId: users.blocked.id,
      reason: ReportReason.HARASSMENT,
      details: "Kept messaging me after I said no.",
      status: ReportStatus.IN_REVIEW,
      createdAt: daysAgo(2),
    },
    ...(sellerMessage
      ? [
          {
            reporterId: users.buyer2.id,
            targetType: ReportTargetType.MESSAGE,
            messageId: sellerMessage.id,
            reason: ReportReason.SPAM,
            details: "Test report on a chat message.",
            createdAt: daysAgo(0),
          },
        ]
      : []),
    ...(hiddenReview
      ? [
          {
            reporterId: users.buyer.id,
            targetType: ReportTargetType.REVIEW,
            reviewId: hiddenReview.id,
            reason: ReportReason.SPAM,
            status: ReportStatus.RESOLVED,
            actionTaken: "HIDE_REVIEW",
            resolutionNote: "Review hidden: off-platform contact.",
            resolvedById: users.moderator.id,
            resolvedAt: daysAgo(2),
            createdAt: daysAgo(3),
          },
        ]
      : []),
    {
      reporterId: users.buyer.id,
      targetType: ReportTargetType.LISTING,
      listingId: dealerListings[2]?.id,
      reason: ReportReason.DUPLICATE,
      details: "I think I saw this bike twice.",
      status: ReportStatus.DISMISSED,
      resolutionNote: "Different bikes of the same model. No action needed.",
      resolvedById: users.moderator.id,
      resolvedAt: daysAgo(5),
      createdAt: daysAgo(6),
    },
  ];

  let created = 0;

  // idempotent per report: same reporter, target, reason and details
  for (const report of reports) {
    const exists = await prisma.report.findFirst({
      where: {
        reporterId: report.reporterId,
        targetType: report.targetType,
        reason: report.reason,
        details: report.details ?? null,
        listingId: report.listingId ?? null,
        reportedUserId: report.reportedUserId ?? null,
        reviewId: report.reviewId ?? null,
        messageId: report.messageId ?? null,
      },
      select: { id: true },
    });

    if (exists) continue;

    await prisma.report.create({ data: report });
    created += 1;
  }

  console.log(`Demo reports created: ${created}`);
};

// ============================================
// Offers (Phase 2 · Part 1)
// ============================================

type TSeedOfferStep = {
  from: "buyer" | "seller";
  // share of the asking price
  percent: number;
  message?: string;
  hoursAgo: number;
};

/*
 * One negotiation inside the buyer's thread for a listing: every step is an
 * OFFER card; all but the last are COUNTERED. The last step ends as
 * `finalStatus` (ACCEPTED adds the SYSTEM notice the service would post).
 */
const seedOfferThread = async (input: {
  listing: { id: string; price: Prisma.Decimal; sellerId: string };
  buyerId: string;
  steps: TSeedOfferStep[];
  finalStatus: OfferStatus;
}) => {
  const { listing, buyerId } = input;
  const at = (hoursAgo: number) =>
    new Date(Date.now() - hoursAgo * 60 * 60 * 1000);
  const firstAt = at(input.steps[0].hoursAgo);

  const existing = await prisma.conversation.findUnique({
    where: { listingId_buyerId: { listingId: listing.id, buyerId } },
  });

  const conversation =
    existing ??
    (await prisma.conversation.create({
      data: {
        listingId: listing.id,
        buyerId,
        sellerId: listing.sellerId,
        createdAt: firstAt,
      },
    }));

  const price = Number(listing.price);
  let parentOfferId: string | null = null;
  let lastAt = firstAt;
  let lastPreview = "";
  let lastSenderId: string | null = null;

  for (const [index, step] of input.steps.entries()) {
    const isLast = index === input.steps.length - 1;
    const proposedById = step.from === "buyer" ? buyerId : listing.sellerId;
    const amount = Math.round((price * step.percent) / 100 / 500) * 500;
    const createdAt = at(step.hoursAgo);

    const offer: { id: string } = await prisma.offer.create({
      data: {
        listingId: listing.id,
        conversationId: conversation.id,
        buyerId,
        sellerId: listing.sellerId,
        proposedById,
        amount,
        message: step.message ?? "",
        status: isLast ? input.finalStatus : OfferStatus.COUNTERED,
        parentOfferId,
        round: index + 1,
        expiresAt: offerExpiryDate(config.offer_expiry_hours, createdAt),
        respondedAt:
          isLast && input.finalStatus === OfferStatus.PENDING
            ? null
            : at(Math.max(step.hoursAgo - 1, 0)),
        createdAt,
      },
    });

    await prisma.message.create({
      data: {
        conversationId: conversation.id,
        senderId: proposedById,
        type: MessageType.OFFER,
        body: step.message ?? "",
        offerId: offer.id,
        createdAt,
      },
    });

    parentOfferId = offer.id;
    lastAt = createdAt;
    lastPreview = offerPreview(amount);
    lastSenderId = proposedById;

    if (isLast && input.finalStatus === OfferStatus.ACCEPTED) {
      const noticeAt = at(Math.max(step.hoursAgo - 1, 0));
      const body = offerNoticeText("accepted", amount);

      await prisma.message.create({
        data: {
          conversationId: conversation.id,
          senderId: null,
          type: MessageType.SYSTEM,
          body,
          offerId: offer.id,
          createdAt: noticeAt,
        },
      });

      lastAt = noticeAt;
      lastPreview = body.slice(0, 120);
      lastSenderId = null;
    }
  }

  // an open offer is unread for the side that has to answer it
  const waitingSide =
    input.finalStatus === OfferStatus.PENDING
      ? lastSenderId === buyerId
        ? "seller"
        : "buyer"
      : null;

  await prisma.conversation.update({
    where: { id: conversation.id },
    data: {
      lastMessageAt: lastAt,
      lastMessagePreview: lastPreview,
      lastMessageSenderId: lastSenderId,
      // a new thread starts fully read; an existing one keeps its read markers
      ...(!existing && {
        buyerLastReadAt: waitingSide === "buyer" ? firstAt : lastAt,
        sellerLastReadAt: waitingSide === "seller" ? firstAt : lastAt,
      }),
      ...(waitingSide === "seller" && { sellerUnreadCount: { increment: 1 } }),
      ...(waitingSide === "buyer" && { buyerUnreadCount: { increment: 1 } }),
    },
  });
};

/*
 * Three negotiations, each in a state the UI must handle:
 *   buyer  ↔ seller  open offer waiting for the seller
 *   buyer2 ↔ dealer  buyer offered, dealer countered (waiting for the buyer);
 *                    a seller listing when the dealer has no negotiable one
 *   buyer2 ↔ seller  accepted after one counter
 */
export const seedDemoOffers = async (users: TDemoUsers) => {
  const negotiableOf = (sellerId: string) =>
    prisma.listing.findMany({
      where: {
        sellerId,
        status: ListingStatus.APPROVED,
        isDeleted: false,
        isNegotiable: true,
      },
      orderBy: { createdAt: "asc" },
      select: { id: true, price: true, sellerId: true },
    });

  const [sellerListings, dealerListings] = await Promise.all([
    negotiableOf(users.seller.id),
    negotiableOf(users.dealer.id),
  ]);

  const plans = [
    {
      listing: sellerListings[0],
      buyerId: users.buyer.id,
      finalStatus: OfferStatus.PENDING,
      steps: [
        {
          from: "buyer" as const,
          percent: 90,
          message: "I can pay cash this weekend.",
          hoursAgo: 6,
        },
      ],
    },
    {
      // the demo dealer sells at fixed prices; fall back to a seller listing
      listing: dealerListings[0] ?? sellerListings[2],
      buyerId: users.buyer2.id,
      finalStatus: OfferStatus.PENDING,
      steps: [
        { from: "buyer" as const, percent: 85, hoursAgo: 20 },
        {
          from: "seller" as const,
          percent: 95,
          message: "Includes a free first service.",
          hoursAgo: 4,
        },
      ],
    },
    {
      listing: sellerListings[1],
      buyerId: users.buyer2.id,
      finalStatus: OfferStatus.ACCEPTED,
      steps: [
        { from: "buyer" as const, percent: 88, hoursAgo: 30 },
        { from: "seller" as const, percent: 94, hoursAgo: 28 },
      ],
    },
  ];

  let created = 0;

  for (const plan of plans) {
    if (!plan.listing) continue;

    const exists = await prisma.offer.count({
      where: { listingId: plan.listing.id, buyerId: plan.buyerId },
    });

    if (exists) continue;

    await seedOfferThread({
      listing: plan.listing,
      buyerId: plan.buyerId,
      steps: plan.steps,
      finalStatus: plan.finalStatus,
    });
    created++;
  }

  console.log(
    `Demo offer negotiations created: ${created} (others already existed)`,
  );
};

// ============================================
// Test rides (Phase 2 · Part 1)
// ============================================

// Bangladesh weekend is Friday: Saturday (6) to Thursday (4)
const WORK_DAYS = [6, 0, 1, 2, 3, 4];

/*
 * Weekly hours for the seller (10:00–18:00, one ride at a time) and the
 * dealer (10:00–20:00, two at once), then two bookings:
 *   buyer  ↔ seller  REQUESTED, waiting for the seller
 *   buyer2 ↔ dealer  CONFIRMED with a meeting note
 * Times are the next working days after today, so they are always upcoming.
 */
export const seedDemoTestRides = async (users: TDemoUsers) => {
  const hours = [
    { sellerId: users.seller.id, endTime: "18:00", capacity: 1 },
    { sellerId: users.dealer.id, endTime: "20:00", capacity: 2 },
  ];

  for (const plan of hours) {
    const exists = await prisma.testRideAvailability.count({
      where: { sellerId: plan.sellerId },
    });

    if (exists) continue;

    await prisma.testRideAvailability.createMany({
      data: WORK_DAYS.map((dayOfWeek) => ({
        sellerId: plan.sellerId,
        dayOfWeek,
        startTime: "10:00",
        endTime: plan.endTime,
        slotMinutes: 30,
        capacity: plan.capacity,
      })),
    });
  }

  const exists = await prisma.testRide.count({
    where: { buyerId: { in: [users.buyer.id, users.buyer2.id] } },
  });

  if (exists) {
    console.log("Demo test rides already exist!");
    return;
  }

  // the n-th working day after today, at a local time
  const workingDayAt = (nth: number, time: string) => {
    let dateKey = toLocalDateKey(new Date());
    let found = 0;

    while (found < nth) {
      dateKey = shiftDateKey(dateKey, 1);
      if (WORK_DAYS.includes(dayOfWeekOf(dateKey))) found++;
    }

    return localTimeToUtc(dateKey, time);
  };

  const [sellerListing] = await liveListingsOf(users.seller.id);
  const [dealerListing] = await liveListingsOf(users.dealer.id);

  const bookings = [
    {
      listing: sellerListing,
      sellerId: users.seller.id,
      buyerId: users.buyer.id,
      startsAt: workingDayAt(1, "11:00"),
      status: TestRideStatus.REQUESTED,
      buyerNote: "I'd like to check the brakes and the gearbox.",
      sellerNote: "",
    },
    {
      listing: dealerListing,
      sellerId: users.dealer.id,
      buyerId: users.buyer2.id,
      startsAt: workingDayAt(2, "16:30"),
      status: TestRideStatus.CONFIRMED,
      buyerNote: "",
      sellerNote: "Ask for Rafiq at the front desk. Bring your licence.",
    },
  ];

  let created = 0;

  for (const booking of bookings) {
    if (!booking.listing) continue;

    const conversation =
      (await prisma.conversation.findUnique({
        where: {
          listingId_buyerId: {
            listingId: booking.listing.id,
            buyerId: booking.buyerId,
          },
        },
      })) ??
      (await prisma.conversation.create({
        data: {
          listingId: booking.listing.id,
          buyerId: booking.buyerId,
          sellerId: booking.sellerId,
        },
      }));

    const requestedAt = new Date(Date.now() - 3 * 60 * 60 * 1000);

    const ride = await prisma.testRide.create({
      data: {
        listingId: booking.listing.id,
        conversationId: conversation.id,
        buyerId: booking.buyerId,
        sellerId: booking.sellerId,
        startsAt: booking.startsAt,
        endsAt: new Date(booking.startsAt.getTime() + 30 * 60 * 1000),
        status: booking.status,
        buyerNote: booking.buyerNote,
        sellerNote: booking.sellerNote,
        confirmedAt:
          booking.status === TestRideStatus.CONFIRMED ? new Date() : null,
        createdAt: requestedAt,
      },
    });

    await prisma.message.create({
      data: {
        conversationId: conversation.id,
        senderId: booking.buyerId,
        type: MessageType.TEST_RIDE,
        body: booking.buyerNote,
        testRideId: ride.id,
        createdAt: requestedAt,
      },
    });

    let lastAt = requestedAt;
    let preview = testRidePreview(booking.startsAt);
    let lastSenderId: string | null = booking.buyerId;

    if (booking.status === TestRideStatus.CONFIRMED) {
      lastAt = new Date();
      preview = testRideNoticeText(
        "confirmed",
        booking.startsAt,
        booking.sellerNote,
      ).slice(0, 120);
      lastSenderId = null;

      await prisma.message.create({
        data: {
          conversationId: conversation.id,
          senderId: null,
          type: MessageType.SYSTEM,
          body: testRideNoticeText(
            "confirmed",
            booking.startsAt,
            booking.sellerNote,
          ),
          testRideId: ride.id,
          createdAt: lastAt,
        },
      });
    }

    await prisma.conversation.update({
      where: { id: conversation.id },
      data: {
        lastMessageAt: lastAt,
        lastMessagePreview: preview,
        lastMessageSenderId: lastSenderId,
        // a request waits for the seller; a confirmation is news for the buyer
        ...(booking.status === TestRideStatus.REQUESTED
          ? { sellerUnreadCount: { increment: 1 } }
          : { buyerUnreadCount: { increment: 1 } }),
      },
    });

    created++;
  }

  console.log(`Demo test rides created: ${created}`);
};

/*
 * Prints every demo login (password from DEMO_USER_PASSWORD, never printed).
 */
const printDemoCredentials = () => {
  console.table([
    {
      role: "SUPER_ADMIN",
      email: config.super_admin_email,
      password: "SUPER_ADMIN_PASSWORD",
    },
    ...DEMO_USERS.map((user) => ({
      role: user.role,
      email: user.email,
      password: "DEMO_USER_PASSWORD",
      note: user.isDeleted
        ? "soft-deleted (cannot log in)"
        : user.status === UserStatus.BLOCKED
          ? "blocked (cannot log in)"
          : "",
    })),
  ]);
};

// ============================================
// Demo Saved Searches (Phase 2 · Part 2b)
// ============================================

type TDemoSavedSearch = {
  user: "buyer" | "buyer2";
  query: Record<string, string>;
  alertFrequency: SavedSearchAlertFrequency;
  // matches already announced (instant) or still waiting (daily digest)
  pending: boolean;
};

const DEMO_SAVED_SEARCHES: TDemoSavedSearch[] = [
  {
    user: "buyer",
    query: {
      vehicleType: "bike",
      brand: "yamaha",
      model: "r15-v4",
      maxPrice: "500000",
      condition: "USED",
    },
    alertFrequency: SavedSearchAlertFrequency.INSTANT,
    pending: false,
  },
  {
    user: "buyer",
    query: {
      vehicleType: "bike",
      brand: "bajaj",
      model: "pulsar-n160",
      division: "Dhaka",
    },
    alertFrequency: SavedSearchAlertFrequency.DAILY,
    pending: true,
  },
  {
    user: "buyer2",
    query: { vehicleType: "bike", "spec.bikeCategory": "scooter" },
    alertFrequency: SavedSearchAlertFrequency.OFF,
    pending: false,
  },
];

/*
 * Saved searches for the demo buyers, with matches found by the real
 * matcher SQL. The buyer's R15 search has 2 "new" matches (after
 * lastViewedAt) and one price drop; the Pulsar search has matches
 * waiting for the daily digest. Idempotent per user + query.
 */
const seedDemoSavedSearches = async (users: TDemoUsers) => {
  let created = 0;

  for (const demo of DEMO_SAVED_SEARCHES) {
    const userId = users[demo.user].id;
    const query = canonicalizeSearchQuery(demo.query);
    const queryHash = hashSearchQuery(query);

    const exists = await prisma.savedSearch.findUnique({
      where: { userId_queryHash: { userId, queryHash } },
      select: { id: true },
    });

    if (exists) continue;

    const { filters } = await resolveSearchFilters(query);

    if (!filters) {
      console.log("Skipping demo saved search: filters not found", query);
      continue;
    }

    const [brands, models, vehicleType] = await Promise.all([
      prisma.brand.findMany({ select: { slug: true, name: true } }),
      prisma.vehicleModel.findMany({ select: { slug: true, name: true } }),
      prisma.vehicleType.findFirst({
        where: { slug: query.vehicleType ?? "" },
        select: { slug: true, name: true, attributes: true },
      }),
    ]);

    const name = buildSavedSearchName(
      describeSearchQuery(query, {
        vehicleTypes: new Map(
          vehicleType
            ? [
                [
                  vehicleType.slug,
                  {
                    name: vehicleType.name,
                    attributes: parseAttributes(vehicleType.attributes),
                  },
                ],
              ]
            : [],
        ),
        brands: new Map(brands.map((brand) => [brand.slug, brand.name])),
        models: new Map(models.map((model) => [model.slug, model.name])),
      }),
    );

    const savedSearch = await prisma.savedSearch.create({
      data: {
        userId,
        name,
        query,
        queryHash,
        vehicleTypeId: filters.vehicleTypeId ?? null,
        alertFrequency: demo.alertFrequency,
        // matches from the last 2 days count as "new"
        lastViewedAt: daysAgo(2),
        lastAlertedAt: demo.pending ? null : daysAgo(1),
      },
    });

    const candidates = await prisma.listing.findMany({
      where: {
        status: ListingStatus.APPROVED,
        isDeleted: false,
        sellerId: { not: userId },
      },
      orderBy: { approvedAt: "desc" },
      select: { id: true, price: true },
    });

    const matching: { id: string; price: unknown }[] = [];

    for (const candidate of candidates) {
      if (await listingMatchesFilters(filters, candidate.id)) {
        matching.push(candidate);
      }

      if (matching.length === 4) break;
    }

    for (const [index, listing] of matching.entries()) {
      // two fresh matches, the rest older than lastViewedAt
      const matchedAt = index < 2 ? daysAgo(index * 0.5) : daysAgo(3 + index);

      await prisma.savedSearchMatch.create({
        data: {
          savedSearchId: savedSearch.id,
          listingId: listing.id,
          kind: SavedSearchMatchKind.NEW_LISTING,
          matchedAt,
          notifiedAt: demo.pending ? null : matchedAt,
        },
      });
    }

    // one price drop on the oldest match of the instant search
    const dropped = matching[matching.length - 1];

    if (
      !demo.pending &&
      demo.alertFrequency === SavedSearchAlertFrequency.INSTANT &&
      dropped
    ) {
      const newPrice = Number(dropped.price);

      await prisma.savedSearchMatch.create({
        data: {
          savedSearchId: savedSearch.id,
          listingId: dropped.id,
          kind: SavedSearchMatchKind.PRICE_DROP,
          oldPrice: newPrice + 15000,
          newPrice,
          matchedAt: daysAgo(1),
          notifiedAt: daysAgo(1),
        },
      });
    }

    created += 1;
  }

  console.log(`Demo saved searches created: ${created}`);
};

// ============================================
// Finance partners + loan leads (Phase 2 · Part 3)
// ============================================

// made-up lenders for the demo; contact addresses go nowhere real
const DEMO_FINANCE_PARTNERS = [
  {
    name: "Swift Wheels Finance",
    slug: "swift-wheels-finance",
    description: "Quick two-wheeler loans with same-week approval.",
    contactEmail: "leads@swiftwheels.demo",
    contactPhone: "+8801700000101",
    interestRateMin: 9.5,
    interestRateMax: 13,
    minDownPaymentPercent: 20,
    maxTenureMonths: 36,
    isActive: true,
  },
  {
    name: "Green Road Credit",
    slug: "green-road-credit",
    description: "Low down payments for salaried riders.",
    contactEmail: "partners@greenroad.demo",
    contactPhone: "+8801700000102",
    interestRateMin: 11,
    interestRateMax: 15.5,
    minDownPaymentPercent: 10,
    maxTenureMonths: 48,
    isActive: true,
  },
  {
    name: "Harbor Motor Loans",
    slug: "harbor-motor-loans",
    description: "Paused: not taking new leads.",
    contactEmail: "loans@harbormotor.demo",
    contactPhone: null,
    interestRateMin: 10,
    interestRateMax: 14,
    minDownPaymentPercent: 25,
    maxTenureMonths: 24,
    isActive: false,
  },
];

export const seedFinancePartners = async () => {
  let created = 0;

  for (const partner of DEMO_FINANCE_PARTNERS) {
    const exists = await prisma.financePartner.findUnique({
      where: { slug: partner.slug },
      select: { id: true },
    });

    if (exists) continue;

    await prisma.financePartner.create({ data: partner });
    created += 1;
  }

  console.log(`Demo finance partners created: ${created}`);
};

export const seedDemoLoanLeads = async (users: TDemoUsers) => {
  const existing = await prisma.loanLead.count({
    where: { buyerId: users.buyer.id },
  });

  if (existing > 0) {
    console.log("Demo loan leads already exist. Skipping.");
    return;
  }

  const [partner, listings] = await Promise.all([
    prisma.financePartner.findUnique({
      where: { slug: "swift-wheels-finance" },
    }),
    prisma.listing.findMany({
      where: {
        status: ListingStatus.APPROVED,
        isDeleted: false,
        sellerId: { not: users.buyer.id },
      },
      orderBy: { approvedAt: "desc" },
      take: 2,
      select: { id: true, price: true },
    }),
  ]);

  if (!partner || listings.length < 2) {
    console.log("Demo loan leads skipped: partner or listings missing.");
    return;
  }

  const demoLeads = [
    // fresh request, waiting for an admin
    {
      listing: listings[0],
      status: LoanLeadStatus.NEW,
      downPercent: 25,
      tenureMonths: 24,
      interestRate: 12,
      createdAt: daysAgo(0.2),
    },
    // already with the partner, who has called the buyer
    {
      listing: listings[1],
      status: LoanLeadStatus.CONTACTED,
      downPercent: 30,
      tenureMonths: 18,
      interestRate: 11,
      createdAt: daysAgo(3),
    },
  ];

  for (const demo of demoLeads) {
    const listingPrice = Number(demo.listing.price);
    const downPayment = Math.round((listingPrice * demo.downPercent) / 100);
    const terms = buildLoanTerms({
      listingPrice,
      downPayment,
      tenureMonths: demo.tenureMonths,
      interestRate: demo.interestRate,
    });
    const isSent = demo.status !== LoanLeadStatus.NEW;

    await prisma.loanLead.create({
      data: {
        listingId: demo.listing.id,
        buyerId: users.buyer.id,
        preferredPartnerId: isSent ? partner.id : null,
        partnerId: isSent ? partner.id : null,
        listingPrice,
        downPayment,
        loanAmount: terms.loanAmount,
        tenureMonths: demo.tenureMonths,
        interestRate: demo.interestRate,
        estimatedEmi: terms.estimatedEmi,
        fullName: users.buyer.name,
        phone: "+8801700000201",
        email: DEMO_EMAILS.buyer,
        district: "Dhaka",
        monthlyIncome: 65000,
        employmentType: EmploymentType.SALARIED,
        note: isSent ? "Best time to call is after 6 pm." : "",
        consentAt: demo.createdAt,
        status: demo.status,
        adminNote: isSent ? "Salaried, stable income. Good fit." : null,
        partnerReference: isSent ? "SWF-2026-0412" : null,
        sentAt: isSent ? daysAgo(2.5) : null,
        contactedAt: isSent ? daysAgo(1) : null,
        createdAt: demo.createdAt,
      },
    });
  }

  console.log(`Demo loan leads created: ${demoLeads.length}`);
};

// ============================================
// Dealers: storefronts, staff, followers, imports and leads (Phase 2 · Part 4)
// ============================================

const DEALER_HOURS = [0, 1, 2, 3, 4, 6].map((dayOfWeek) => ({
  dayOfWeek,
  open: "10:00",
  close: "20:00",
}));

/*
 * Demo Motors (dealer@ridex.demo): a public storefront with a sales and a
 * manager account, three followers, one finished CSV import and a lead in
 * every stage. Northside Bikes (dealer2) is public but has no verified
 * badge yet: its dealer verification request is still pending.
 */
export const seedDemoDealers = async (users: TDemoUsers) => {
  const existing = await prisma.dealer.findUnique({
    where: { ownerId: users.dealer.id },
  });

  if (existing) {
    console.log("Demo dealer storefronts already exist. Skipping.");
    return;
  }

  const [salesUser, managerUser, bikeType] = await Promise.all([
    prisma.user.findUnique({ where: { email: "dealer.staff@ridex.demo" } }),
    prisma.user.findUnique({ where: { email: "dealer.manager@ridex.demo" } }),
    prisma.vehicleType.findUnique({ where: { slug: BIKE_VEHICLE_TYPE.slug } }),
  ]);

  if (!salesUser || !managerUser || !bikeType) {
    console.log("Demo dealers skipped: staff users or bike type missing.");
    return;
  }

  const dhaka = findDistrict("Dhaka", "Dhaka");
  const sylhet = findDistrict("Sylhet", "Sylhet");

  const demoMotors = await prisma.dealer.create({
    data: {
      ownerId: users.dealer.id,
      slug: "demo-motors",
      businessName: "Demo Motors",
      tagline: "Certified pre-owned bikes with 6 months' service",
      description:
        "Family-run showroom in Tejgaon since 2012. Every bike is checked on a 120-point list, serviced and sold with its papers ready for transfer. Test rides on request, financing through our partner banks.",
      phone: "+8801711000300",
      email: "sales@demo-motors.example",
      website: "https://demo-motors.example",
      address: "House 12, Road 3, Tejgaon Industrial Area",
      division: "Dhaka",
      district: "Dhaka",
      area: "Tejgaon",
      latitude: dhaka?.lat ?? null,
      longitude: dhaka?.lng ?? null,
      openingHours: DEALER_HOURS,
      followersCount: 3,
    },
  });

  await prisma.dealer.create({
    data: {
      ownerId: users.dealer2.id,
      slug: "northside-bikes",
      businessName: "Northside Bikes",
      tagline: "New and reconditioned bikes in Sylhet",
      description: "Opening soon. Our dealer verification is in review.",
      division: "Sylhet",
      district: "Sylhet",
      latitude: sylhet?.lat ?? null,
      longitude: sylhet?.lng ?? null,
      openingHours: DEALER_HOURS,
    },
  });

  await prisma.dealerStaff.createMany({
    data: [
      {
        dealerId: demoMotors.id,
        userId: salesUser.id,
        staffRole: DealerStaffRole.SALES,
        createdById: users.dealer.id,
      },
      {
        dealerId: demoMotors.id,
        userId: managerUser.id,
        staffRole: DealerStaffRole.MANAGER,
        createdById: users.dealer.id,
      },
    ],
  });

  await prisma.user.updateMany({
    where: { id: { in: [salesUser.id, managerUser.id] } },
    data: {
      createdById: users.dealer.id,
      division: "Dhaka",
      district: "Dhaka",
    },
  });

  await prisma.dealerFollower.createMany({
    data: [users.buyer, users.buyer2, users.seller].map((user, index) => ({
      dealerId: demoMotors.id,
      userId: user.id,
      createdAt: daysAgo(20 - index * 6),
    })),
  });

  // ---- one finished CSV import (the drafts themselves come from WORKFLOW_LISTINGS) ----
  const drafts = await prisma.listing.findMany({
    where: { sellerId: users.dealer.id, status: ListingStatus.DRAFT },
    take: 2,
    select: { id: true },
  });

  await prisma.inventoryImport.create({
    data: {
      dealerId: demoMotors.id,
      createdById: managerUser.id,
      vehicleTypeId: bikeType.id,
      fileName: "november-stock.csv",
      status: InventoryImportStatus.COMPLETED,
      totalRows: 3,
      validCount: 2,
      createdCount: drafts.length,
      failedCount: 0,
      rowErrors: [
        {
          row: 4,
          field: "brand",
          message: '"Hondaa" is not a brand for this vehicle type',
        },
      ],
      rowWarnings: [
        {
          row: 3,
          message:
            "Image 2 could not be fetched: https://img.example.com/fz-side.jpg",
        },
      ],
      createdListingIds: drafts.map((draft) => draft.id),
      startedAt: daysAgo(4),
      finishedAt: daysAgo(4),
      createdAt: daysAgo(4),
    },
  });

  // ---- leads: one per stage ----
  const listings = await liveListingsOf(users.dealer.id);
  const conversations = await prisma.conversation.findMany({
    where: { sellerId: users.dealer.id },
    select: { id: true, buyerId: true, listingId: true },
  });
  const threadOf = (buyerId: string, listingId?: string) =>
    conversations.find(
      (item) => item.buyerId === buyerId && item.listingId === listingId,
    )?.id ?? null;

  if (listings.length < 2) {
    console.log("Demo leads skipped: the dealer has no live listings.");
    return;
  }

  const [first, second, third] = [
    listings[0],
    listings[1],
    listings[2] ?? listings[0],
  ];

  type TDemoLead = {
    fullName: string;
    phone?: string;
    email?: string;
    buyerId?: string;
    listing?: { id: string; title: string };
    source: LeadSource;
    status: LeadStatus;
    assignedToId?: string;
    createdAt: Date;
    nextFollowUpAt?: Date;
    lostReason?: string;
    soldPrice?: number;
    activities: { type: LeadActivityType; body: string; actorId?: string }[];
  };

  const demoLeads: TDemoLead[] = [
    {
      fullName: users.buyer2.name,
      email: "buyer2@ridex.demo",
      buyerId: users.buyer2.id,
      listing: first,
      source: LeadSource.CHAT,
      status: LeadStatus.TEST_RIDE,
      assignedToId: salesUser.id,
      createdAt: daysAgo(3),
      activities: [
        {
          type: LeadActivityType.SYSTEM,
          body: `Started a chat about "${first.title}"`,
        },
        {
          type: LeadActivityType.CALL,
          body: "Called back. Wants to see it this weekend.",
          actorId: salesUser.id,
        },
        { type: LeadActivityType.SYSTEM, body: "Asked for a test ride" },
      ],
    },
    {
      fullName: users.buyer.name,
      phone: "+8801700000201",
      email: "buyer@ridex.demo",
      buyerId: users.buyer.id,
      listing: second,
      source: LeadSource.OFFER,
      status: LeadStatus.NEW,
      createdAt: daysAgo(0.3),
      activities: [{ type: LeadActivityType.SYSTEM, body: "Made an offer" }],
    },
    {
      fullName: "Tanvir Hasan",
      phone: "+8801811223344",
      listing: third,
      source: LeadSource.PHONE,
      status: LeadStatus.NEW,
      createdAt: daysAgo(1),
      // overdue: shows in "Follow-ups due"
      nextFollowUpAt: daysAgo(0.1),
      activities: [
        {
          type: LeadActivityType.NOTE,
          body: "Called about the price. Call back after 5 pm.",
          actorId: managerUser.id,
        },
      ],
    },
    {
      fullName: "Nusrat Jahan",
      phone: "+8801922334455",
      email: "nusrat@example.com",
      listing: second,
      source: LeadSource.WALK_IN,
      status: LeadStatus.CONTACTED,
      assignedToId: salesUser.id,
      createdAt: daysAgo(5),
      nextFollowUpAt: new Date(Date.now() + DAY_MS),
      activities: [
        {
          type: LeadActivityType.NOTE,
          body: "Visited the showroom with her brother. Comparing with a Pulsar.",
          actorId: salesUser.id,
        },
      ],
    },
    {
      fullName: "Arif Chowdhury",
      phone: "+8801555667788",
      listing: third,
      source: LeadSource.WALK_IN,
      status: LeadStatus.SOLD,
      assignedToId: managerUser.id,
      createdAt: daysAgo(12),
      soldPrice: 455000,
      activities: [
        {
          type: LeadActivityType.STATUS_CHANGE,
          body: "Test ride → Sold. Sold for BDT 4,55,000",
          actorId: managerUser.id,
        },
      ],
    },
    {
      fullName: "Sabbir Ahmed",
      phone: "+8801633445566",
      listing: first,
      source: LeadSource.PHONE,
      status: LeadStatus.LOST,
      createdAt: daysAgo(9),
      lostReason: "Bought a new bike from another showroom",
      activities: [
        {
          type: LeadActivityType.STATUS_CHANGE,
          body: "Contacted → Lost. Reason: Bought a new bike from another showroom",
          actorId: users.dealer.id,
        },
      ],
    },
  ];

  for (const demo of demoLeads) {
    const isClosed =
      demo.status === LeadStatus.SOLD || demo.status === LeadStatus.LOST;
    const PAST_CONTACT: LeadStatus[] = [
      LeadStatus.CONTACTED,
      LeadStatus.TEST_RIDE,
      LeadStatus.SOLD,
      LeadStatus.LOST,
    ];
    const wasContacted = PAST_CONTACT.includes(demo.status);
    const stepAt = (fraction: number) =>
      new Date(
        demo.createdAt.getTime() +
          (Date.now() - demo.createdAt.getTime()) * fraction,
      );

    await prisma.lead.create({
      data: {
        dealerId: demoMotors.id,
        listingId: demo.listing?.id ?? null,
        buyerId: demo.buyerId ?? null,
        conversationId: demo.buyerId
          ? threadOf(demo.buyerId, demo.listing?.id)
          : null,
        fullName: demo.fullName,
        phone: demo.phone ?? null,
        email: demo.email ?? null,
        source: demo.source,
        status: demo.status,
        assignedToId: demo.assignedToId ?? null,
        nextFollowUpAt: demo.nextFollowUpAt ?? null,
        lostReason: demo.lostReason ?? null,
        soldPrice: demo.soldPrice ?? null,
        contactedAt: wasContacted ? stepAt(0.3) : null,
        testRideAt:
          demo.status === LeadStatus.TEST_RIDE ||
          demo.status === LeadStatus.SOLD
            ? stepAt(0.6)
            : null,
        closedAt: isClosed ? stepAt(0.9) : null,
        lastActivityAt: stepAt(isClosed ? 0.9 : 0.8),
        createdAt: demo.createdAt,
        activities: {
          create: demo.activities.map((activity, index) => ({
            type: activity.type,
            body: activity.body,
            actorId: activity.actorId ?? null,
            createdAt: stepAt((index + 1) / (demo.activities.length + 1)),
          })),
        },
      },
    });
  }

  console.log(
    `Demo dealers created: 2 storefronts, 2 staff, 3 followers, 1 import, ${demoLeads.length} leads`,
  );
};

// ============================================
// Demo billing (Phase 2 · Part 5)
// ============================================

const DEMO_REFERRAL_CODES = { seller: "SELLER01", dealer: "DEALER01" };

/*
 * One paid invoice + MOCK payment, fulfilled through the same helpers the
 * payment service uses (so subscriptions and boost windows stay consistent).
 */
const seedPaidInvoice = async (
  tx: Prisma.TransactionClient,
  input: {
    userId: string;
    purpose: InvoicePurpose;
    paidAt: Date;
    line: {
      type: InvoiceItemType;
      description: string;
      amount: number;
      refId: string;
      metadata: Record<string, string | number>;
    };
    planId?: string;
    billingCycle?: BillingCycle;
    listingId?: string;
    boostPackageId?: string;
    discount?: number;
    couponCode?: string;
    couponId?: string;
  },
) => {
  const user = await tx.user.findUniqueOrThrow({
    where: { id: input.userId },
    select: { name: true, email: true, phone: true },
  });

  const [{ nextval }] = await tx.$queryRaw<{ nextval: bigint }[]>`
    SELECT nextval(pg_get_serial_sequence('invoices', 'number')) AS nextval
  `;
  const number = Number(nextval);
  const discount = input.discount ?? 0;
  const total = input.line.amount - discount;

  const invoice = await tx.invoice.create({
    data: {
      number,
      invoiceNumber: formatInvoiceNumber(number, input.paidAt),
      userId: input.userId,
      purpose: input.purpose,
      status: InvoiceStatus.PAID,
      currency: config.currency,
      subtotal: input.line.amount,
      discount,
      tax: 0,
      total,
      couponId: input.couponId ?? null,
      couponCode: input.couponCode ?? null,
      billingName: user.name,
      billingEmail: user.email,
      billingPhone: user.phone,
      planId: input.planId ?? null,
      billingCycle: input.billingCycle ?? null,
      listingId: input.listingId ?? null,
      boostPackageId: input.boostPackageId ?? null,
      expiresAt: new Date(input.paidAt.getTime() + 24 * 60 * 60 * 1000),
      paidAt: input.paidAt,
      createdAt: input.paidAt,
      items: {
        create: {
          type: input.line.type,
          description: input.line.description,
          unitPrice: input.line.amount,
          amount: input.line.amount,
          refId: input.line.refId,
          metadata: input.line.metadata,
        },
      },
    },
  });

  const payment = await tx.payment.create({
    data: {
      transactionId: `PAY-${input.paidAt.getTime()}-${String(number).padStart(4, "0").slice(-4)}`,
      invoiceId: invoice.id,
      userId: input.userId,
      amount: total,
      currency: config.currency,
      gateway: PaymentGateway.MOCK,
      method: PaymentMethod.MOBILE_WALLET,
      status: PaymentStatus.COMPLETED,
      gatewayReference: `MOCK-DEMO-${invoice.id}`,
      gatewayTransactionId: `MOCKTRX-${String(number).padStart(6, "0")}`,
      paidAt: input.paidAt,
      createdAt: input.paidAt,
      metadata: { seeded: true },
    },
  });

  await tx.invoice.update({
    where: { id: invoice.id },
    data: { paidPaymentId: payment.id },
  });

  return { invoice, payment };
};

export const seedDemoBilling = async (users: TDemoUsers) => {
  const existing = await prisma.invoice.count({
    where: { userId: { in: [users.seller.id, users.dealer.id] } },
  });

  if (existing > 0) {
    console.log("Demo billing already exists. Skipping.");
    return;
  }

  const [pro, dealerPlan, featured7] = await Promise.all([
    prisma.plan.findUnique({ where: { code: "PRO" } }),
    prisma.plan.findUnique({ where: { code: "DEALER" } }),
    prisma.boostPackage.findFirst({
      where: { type: BoostType.FEATURED, durationDays: 7 },
    }),
  ]);

  if (!pro || !dealerPlan || !featured7) {
    console.log(
      "Default plans or boost packages are missing. Skipping demo billing.",
    );
    return;
  }

  const [sellerListings, dealerListings] = await Promise.all([
    liveListingsOf(users.seller.id),
    liveListingsOf(users.dealer.id),
  ]);

  const now = new Date();
  const daysAgo = (days: number) =>
    new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

  const welcome = await prisma.coupon.upsert({
    where: { code: "WELCOME10" },
    update: {},
    create: {
      code: "WELCOME10",
      description: "10% off your first plan or boost",
      discountType: CouponDiscountType.PERCENT,
      value: 10,
      maxDiscount: 500,
      appliesTo: CouponScope.ALL,
      maxRedemptions: 500,
      perUserLimit: 1,
      source: CouponSource.ADMIN,
    },
  });

  await prisma.$transaction(
    async (tx) => {
      // ---- seller: Pro monthly, bought 10 days ago with WELCOME10 ----
      const proPrice = Number(pro.priceMonthly);
      const proDiscount = Math.round(proPrice * 0.1 * 100) / 100;
      const proStart = daysAgo(10);

      const sellerPlan = await seedPaidInvoice(tx, {
        userId: users.seller.id,
        purpose: InvoicePurpose.SUBSCRIPTION,
        paidAt: proStart,
        planId: pro.id,
        billingCycle: BillingCycle.MONTHLY,
        discount: proDiscount,
        couponCode: welcome.code,
        couponId: welcome.id,
        line: {
          type: InvoiceItemType.PLAN,
          description: `${pro.name} plan, 1 month`,
          amount: proPrice,
          refId: pro.id,
          metadata: { billingCycle: BillingCycle.MONTHLY, kind: "new" },
        },
      });

      await tx.couponRedemption.create({
        data: {
          couponId: welcome.id,
          userId: users.seller.id,
          invoiceId: sellerPlan.invoice.id,
          amount: proDiscount,
          status: CouponRedemptionStatus.REDEEMED,
          redeemedAt: proStart,
        },
      });

      await tx.coupon.update({
        where: { id: welcome.id },
        data: { redemptionsCount: { increment: 1 } },
      });

      const sellerSub = await SubscriptionService.activateSubscriptionInTx(
        tx,
        {
          userId: users.seller.id,
          planId: pro.id,
          billingCycle: BillingCycle.MONTHLY,
          kind: "new",
          pricePaid: proPrice - proDiscount,
          startsAt: proStart,
          endsAt: addMonths(proStart, 1),
        },
        proStart,
      );

      await tx.invoice.update({
        where: { id: sellerPlan.invoice.id },
        data: {
          subscriptionId: sellerSub.subscription.id,
          fulfilment: sellerSub.fulfilment,
        },
      });

      // ---- dealer: Dealer yearly, bought 40 days ago ----
      const dealerStart = daysAgo(40);
      const dealerPrice = Number(dealerPlan.priceYearly);

      const dealerInvoice = await seedPaidInvoice(tx, {
        userId: users.dealer.id,
        purpose: InvoicePurpose.SUBSCRIPTION,
        paidAt: dealerStart,
        planId: dealerPlan.id,
        billingCycle: BillingCycle.YEARLY,
        line: {
          type: InvoiceItemType.PLAN,
          description: `${dealerPlan.name} plan, 12 months`,
          amount: dealerPrice,
          refId: dealerPlan.id,
          metadata: { billingCycle: BillingCycle.YEARLY, kind: "new" },
        },
      });

      const dealerSub = await SubscriptionService.activateSubscriptionInTx(
        tx,
        {
          userId: users.dealer.id,
          planId: dealerPlan.id,
          billingCycle: BillingCycle.YEARLY,
          kind: "new",
          pricePaid: dealerPrice,
          startsAt: dealerStart,
          endsAt: addMonths(dealerStart, 12),
        },
        dealerStart,
      );

      await tx.invoice.update({
        where: { id: dealerInvoice.invoice.id },
        data: {
          subscriptionId: dealerSub.subscription.id,
          fulfilment: dealerSub.fulfilment,
        },
      });

      // this month's credits were refilled 10 days ago; one was spent below
      await tx.subscription.update({
        where: { id: dealerSub.subscription.id },
        data: {
          creditsResetAt: nextCreditReset(dealerStart, now),
          topSearchCreditsLeft: Math.max(0, dealerPlan.topSearchCredits - 1),
        },
      });

      // ---- seller: a paid Featured boost on the first live listing ----
      const sellerListing = sellerListings[0];

      if (sellerListing) {
        const boughtAt = daysAgo(2);
        const boostInvoice = await seedPaidInvoice(tx, {
          userId: users.seller.id,
          purpose: InvoicePurpose.BOOST,
          paidAt: boughtAt,
          listingId: sellerListing.id,
          boostPackageId: featured7.id,
          line: {
            type: InvoiceItemType.BOOST,
            description: `Featured boost, 7 days: "${sellerListing.title}"`,
            amount: Number(featured7.price),
            refId: featured7.id,
            metadata: { boostType: BoostType.FEATURED, durationDays: 7 },
          },
        });

        const boost = await BoostService.createBoostInTx(
          tx,
          {
            listingId: sellerListing.id,
            type: BoostType.FEATURED,
            days: 7,
            source: BoostSource.PURCHASE,
            purchasedById: users.seller.id,
            packageId: featured7.id,
            invoiceId: boostInvoice.invoice.id,
          },
          boughtAt,
        );

        await tx.invoice.update({
          where: { id: boostInvoice.invoice.id },
          data: { fulfilment: { kind: "boost", boostId: boost.id } },
        });
      }

      // ---- dealer: Top of search from a plan credit ----
      const dealerListing = dealerListings[0];

      if (dealerListing) {
        await BoostService.createBoostInTx(
          tx,
          {
            listingId: dealerListing.id,
            type: BoostType.TOP_SEARCH,
            days: config.boost_credit_days,
            source: BoostSource.PLAN_CREDIT,
            purchasedById: users.dealer.id,
            subscriptionId: dealerSub.subscription.id,
          },
          daysAgo(1),
        );
      }

      // ---- referrals: seller invited buyer2 (rewarded) and buyer (pending) ----
      await tx.user.update({
        where: { id: users.seller.id },
        data: { referralCode: DEMO_REFERRAL_CODES.seller },
      });

      await tx.user.update({
        where: { id: users.dealer.id },
        data: { referralCode: DEMO_REFERRAL_CODES.dealer },
      });

      const rewardCoupon = await tx.coupon.create({
        data: {
          code: "REWARD-DEMO2026",
          description: "Referral reward: Demo Buyer Two joined",
          discountType: CouponDiscountType.FIXED,
          value: config.referral_reward_amount,
          appliesTo: CouponScope.ALL,
          maxRedemptions: 1,
          perUserLimit: 1,
          endsAt: new Date(
            now.getTime() + config.referral_coupon_days * 24 * 60 * 60 * 1000,
          ),
          source: CouponSource.REFERRAL,
          ownerUserId: users.seller.id,
        },
      });

      await tx.referral.create({
        data: {
          referrerId: users.seller.id,
          refereeId: users.buyer2.id,
          code: DEMO_REFERRAL_CODES.seller,
          status: ReferralStatus.REWARDED,
          qualifiedAt: daysAgo(3),
          rewardedAt: daysAgo(3),
          rewardCouponId: rewardCoupon.id,
          createdAt: daysAgo(20),
        },
      });

      await tx.referral.create({
        data: {
          referrerId: users.seller.id,
          refereeId: users.buyer.id,
          code: DEMO_REFERRAL_CODES.seller,
          status: ReferralStatus.PENDING,
          createdAt: daysAgo(5),
        },
      });
    },
    { maxWait: 10000, timeout: 30000 },
  );

  // (the seed has no Redis connection: the homepage cache refreshes within HOME_CACHE_SECONDS)
  console.log(
    "Demo billing created: Pro (seller) + Dealer (yearly) plans, 3 paid invoices, 2 boosts, WELCOME10, 2 referrals",
  );
};

// ============================================
// Analytics (Phase 2 · Part 6)
// ============================================

/*
 * 90 days of view history for the demo seller's and dealer's live and sold
 * listings (deterministic per listing: a base level, a weekend bump and a
 * slow upward trend), then the backfill for saves, chats, offers and test rides.
 * Real views are only tracked from deploy, so without this the demo charts are flat.
 * Idempotent: views only go up (GREATEST), re-running writes the same numbers.
 */
export const seedDemoListingStats = async (users: TDemoUsers) => {
  const listings = await prisma.listing.findMany({
    where: {
      sellerId: { in: [users.seller.id, users.dealer.id] },
      status: { in: [ListingStatus.APPROVED, ListingStatus.SOLD] },
      isDeleted: false,
    },
    select: { id: true, approvedAt: true, createdAt: true, soldAt: true },
  });

  const historyDays = 90;
  const todayKey = toLocalDateKey(new Date(), config.timezone);
  const listingIds: string[] = [];
  const dayKeys: string[] = [];
  const views: number[] = [];

  for (const listing of listings) {
    // stable per-listing numbers from the id
    let hash = 0;
    for (const char of listing.id)
      hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
    const base = 4 + (hash % 22);

    const startKey = toLocalDateKey(
      listing.approvedAt ?? listing.createdAt,
      config.timezone,
    );
    const endKey = listing.soldAt
      ? toLocalDateKey(listing.soldAt, config.timezone)
      : todayKey;

    for (let offset = historyDays - 1; offset >= 0; offset--) {
      const dayKey = shiftDateKey(todayKey, -offset);
      if (dayKey < startKey || dayKey > endKey) continue;

      const weekday = dayOfWeekOf(dayKey);
      const weekend = weekday === 5 || weekday === 6 ? 1.4 : 1;
      const trend = 1 + (historyDays - offset) / (historyDays * 2);
      const noise = ((hash >>> (offset % 16)) % 7) - 3;

      listingIds.push(listing.id);
      dayKeys.push(dayKey);
      views.push(Math.max(0, Math.round(base * weekend * trend + noise)));
    }
  }

  if (listingIds.length) {
    await prisma.$executeRaw`
      INSERT INTO listing_daily_stats ("id", "listingId", "day", "views", "createdAt", "updatedAt")
      SELECT gen_random_uuid(), x.listing_id, x.day::date, x.views,
        (now() AT TIME ZONE 'UTC'), (now() AT TIME ZONE 'UTC')
      FROM unnest(${listingIds}::text[], ${dayKeys}::text[], ${views}::int[]) AS x(listing_id, day, views)
      ON CONFLICT ("listingId", "day") DO UPDATE SET
        "views" = GREATEST(listing_daily_stats."views", EXCLUDED."views")
    `;

    // lifetime counter at least the demo history (raw: must not bump updatedAt)
    await prisma.$executeRaw`
      UPDATE listings l SET "viewsCount" = GREATEST(l."viewsCount", s.total)
      FROM (
        SELECT "listingId", SUM("views")::int AS total
        FROM listing_daily_stats
        WHERE "listingId" = ANY(${[...new Set(listingIds)]}::text[])
        GROUP BY 1
      ) s
      WHERE l."id" = s."listingId"
    `;
  }

  const backfilled = await AnalyticsService.backfillListingStats();

  console.log(
    `Demo analytics created: ${listingIds.length} daily view rows for ${listings.length} listings, ${backfilled} engagement rows backfilled`,
  );
};

// ============================================
// CMS & blog (Phase 2 · Part 7)
// ============================================

const withBrand = (text: string) =>
  text.replaceAll("{{brand}}", config.app_name);

/*
 * Static pages, blog categories and posts (one scheduled), three generated
 * banners and two homepage sections (hand-picked + a saved filter).
 * Idempotent: pages, categories and posts by slug; banners and sections
 * only when none exist yet (so admin edits are never overwritten).
 */
export const seedDemoContent = async (users: TDemoUsers) => {
  const now = new Date();
  let pages = 0;
  let posts = 0;

  for (const page of SEED_PAGES) {
    const exists = await prisma.cmsPage.findUnique({
      where: { slug: page.slug },
    });
    if (exists) continue;

    await prisma.cmsPage.create({
      data: {
        slug: page.slug,
        title: withBrand(page.title),
        body: withBrand(page.body),
        status: ContentStatus.PUBLISHED,
        showInFooter: page.showInFooter,
        sortOrder: page.sortOrder,
        metaDescription: withBrand(page.metaDescription),
        publishedAt: now,
      },
    });
    pages += 1;
  }

  const categoryIds = new Map<string, string>();
  for (const category of SEED_CATEGORIES) {
    const saved = await prisma.blogCategory.upsert({
      where: { slug: category.slug },
      update: {},
      create: category,
    });
    categoryIds.set(category.slug, saved.id);
  }

  for (const post of SEED_POSTS) {
    const exists = await prisma.blogPost.findUnique({
      where: { slug: post.slug },
    });
    if (exists) continue;

    const body = withBrand(post.body);
    await prisma.blogPost.create({
      data: {
        slug: post.slug,
        title: withBrand(post.title),
        body,
        excerpt: buildExcerpt(body),
        readingMinutes: computeReadingMinutes(body),
        categoryId: categoryIds.get(post.categorySlug) ?? null,
        tags: post.tags,
        status: ContentStatus.PUBLISHED,
        publishedAt: new Date(now.getTime() + post.publishOffsetDays * DAY_MS),
        isFeatured: post.isFeatured,
        metaDescription: withBrand(post.metaDescription),
        authorId: users.admin.id,
      },
    });
    posts += 1;
  }

  let banners = 0;
  if ((await prisma.banner.count()) === 0) {
    const designs = [
      {
        title: "Find your next ride",
        subtitle:
          "Thousands of verified bikes from owners and dealers near you",
        ctaLabel: "Browse bikes",
        ctaUrl: "/listings",
        placement: BannerPlacement.HOME_TOP,
        colours: [
          [234, 88, 12],
          [124, 45, 18],
        ] as const,
      },
      {
        title: "Sell faster with Pro",
        subtitle: "More listings and monthly boosts that put your bike on top",
        ctaLabel: "See plans",
        ctaUrl: "/pricing",
        placement: BannerPlacement.HOME_TOP,
        colours: [
          [14, 116, 144],
          [30, 41, 59],
        ] as const,
      },
      {
        title: "New to buying used?",
        subtitle: "Our 10-minute inspection checklist keeps you safe",
        ctaLabel: "Read the guide",
        ctaUrl: "/blog/used-bike-inspection-checklist",
        placement: BannerPlacement.HOME_MIDDLE,
        colours: [
          [67, 56, 202],
          [15, 23, 42],
        ] as const,
      },
    ];

    for (const [index, design] of designs.entries()) {
      const { colours, ...data } = design;
      const image = await uploadToCloudinary(
        {
          buffer: createSampleBannerPng([...colours[0]], [...colours[1]]),
          mimetype: "image/png",
          originalname: `banner-${index + 1}.png`,
          size: 0,
        } as Express.Multer.File,
        { folder: `${config.app_name.toLowerCase()}/banners` },
      );

      await prisma.banner.create({
        data: {
          ...data,
          sortOrder: index,
          imageUrl: image.secure_url,
          imagePublicId: image.public_id,
        },
      });
      banners += 1;
    }
  }

  let sections = 0;
  if ((await prisma.homeSection.count()) === 0) {
    const picks = await prisma.listing.findMany({
      where: {
        sellerId: { in: [users.seller.id, users.dealer.id] },
        status: ListingStatus.APPROVED,
        isDeleted: false,
      },
      orderBy: { viewsCount: "desc" },
      take: 6,
      select: { id: true },
    });

    if (picks.length) {
      await prisma.homeSection.create({
        data: {
          title: "Editor's picks",
          subtitle: "Hand-picked bikes in great condition",
          type: HomeSectionType.MANUAL,
          listingIds: picks.map((pick) => pick.id),
          itemLimit: 6,
          sortOrder: 0,
        },
      });
      sections += 1;
    }

    await prisma.homeSection.create({
      data: {
        title: "Under ৳2 lakh",
        subtitle: "Great first bikes and daily commuters",
        type: HomeSectionType.QUERY,
        query: { maxPrice: 200000, sortBy: "newest" },
        itemLimit: 8,
        sortOrder: 1,
      },
    });
    sections += 1;
  }

  console.log(
    `Demo content created: ${pages} pages, ${posts} blog posts, ${banners} banners, ${sections} home sections`,
  );
};

// ============================================
// Community (Phase 3 · Part 1)
// ============================================

// Cloudinary's public sample clip; skipped if it can't be fetched
const DEMO_VIDEO_URL = "https://res.cloudinary.com/demo/video/upload/dog.mp4";

const uploadDemoPostImage = async (
  name: string,
  colours: [[number, number, number], [number, number, number]],
) => {
  const image = await uploadToCloudinary(
    {
      buffer: createSampleBannerPng(colours[0], colours[1]),
      mimetype: "image/png",
      originalname: `${name}.png`,
      size: 0,
    } as Express.Multer.File,
    { folder: postImageFolder() },
  );

  return {
    type: PostMediaType.IMAGE,
    url: image.secure_url,
    publicId: image.public_id,
    width: image.width,
    height: image.height,
  };
};

const uploadDemoPostVideo = async (authorId: string) => {
  try {
    const video = await cloudinary.uploader.upload(DEMO_VIDEO_URL, {
      resource_type: "video",
      folder: postVideoFolder(authorId),
      timeout: 60_000,
    });

    return {
      type: PostMediaType.VIDEO,
      url: video.secure_url,
      publicId: video.public_id,
      width: video.width ?? null,
      height: video.height ?? null,
      durationSeconds:
        typeof video.duration === "number" ? Math.round(video.duration) : null,
      posterUrl: cloudinary.url(video.public_id, {
        resource_type: "video",
        format: "jpg",
        secure: true,
        transformation: [{ start_offset: 0 }],
      }),
    };
  } catch (error) {
    console.log("Demo video upload failed, posting without it:", error);
    return null;
  }
};

/*
 * A small feed: a question with a nested reply thread, two shoppable posts,
 * a photo post, a video post (when Cloudinary can fetch the sample) and one
 * removed post for the moderation page. Skipped once any demo post exists.
 * Counters are recalculated from the rows at the end.
 */
export const seedDemoCommunity = async (users: TDemoUsers) => {
  const demoAuthorIds = [
    users.seller.id,
    users.dealer.id,
    users.buyer.id,
    users.buyer2.id,
  ];

  if (await prisma.post.count({ where: { authorId: { in: demoAuthorIds } } })) {
    return;
  }

  const hasCloudinary = Boolean(
    config.cloudinary_cloud_name && config.cloudinary_api_key,
  );

  const [sellerListing] = await liveListingsOf(users.seller.id);
  const [dealerListing] = await liveListingsOf(users.dealer.id);

  const createPost = (data: {
    authorId: string;
    body: string;
    listingId?: string | null;
    media?: Prisma.PostMediaCreateWithoutPostInput[];
    daysOld: number;
    status?: PostStatus;
    removedReason?: string;
  }) =>
    prisma.post.create({
      data: {
        authorId: data.authorId,
        body: data.body,
        listingId: data.listingId ?? null,
        createdAt: daysAgo(data.daysOld),
        status: data.status ?? PostStatus.PUBLISHED,
        ...(data.status === PostStatus.REMOVED && {
          removedAt: daysAgo(data.daysOld - 0.5),
          removedById: users.moderator.id,
          removedReason: data.removedReason ?? null,
        }),
        ...(data.media?.length && {
          media: {
            create: data.media.map((item, index) => ({
              ...item,
              sortOrder: index,
            })),
          },
        }),
      },
    });

  const question = await createPost({
    authorId: users.buyer.id,
    body: "Buying my first bike under ৳2 lakh for daily office rides in Dhaka. Yamaha FZ or Suzuki Gixxer? Mileage matters most to me.",
    daysOld: 3,
  });

  const sellerMedia = hasCloudinary
    ? [
        await uploadDemoPostImage("post-seller-1", [
          [234, 88, 12],
          [124, 45, 18],
        ]),
        await uploadDemoPostImage("post-seller-2", [
          [14, 116, 144],
          [30, 41, 59],
        ]),
      ]
    : [];

  const sellerPost = await createPost({
    authorId: users.seller.id,
    body: "Fresh service done, new tyres fitted. Single owner, all papers clear. Message me for a test ride this weekend!",
    listingId: sellerListing?.id,
    media: sellerMedia,
    daysOld: 2,
  });

  const dealerMedia = hasCloudinary
    ? [
        await uploadDemoPostImage("post-dealer-1", [
          [67, 56, 202],
          [15, 23, 42],
        ]),
      ]
    : [];

  const dealerPost = await createPost({
    authorId: users.dealer.id,
    body: "New stock in the showroom 🏍️ Inspected, serviced and ready. Easy financing available.",
    listingId: dealerListing?.id,
    media: dealerMedia,
    daysOld: 1,
  });

  const video = hasCloudinary
    ? await uploadDemoPostVideo(users.buyer2.id)
    : null;

  const ridePost = await createPost({
    authorId: users.buyer2.id,
    body: "Sunday morning ride to Gazipur. Roads were empty before 7 am. Who's joining next week?",
    media: video ? [video] : [],
    daysOld: 0.5,
  });

  await createPost({
    authorId: users.buyer2.id,
    body: "DM me for cheap parts, no questions asked. Cash only.",
    daysOld: 4,
    status: PostStatus.REMOVED,
    removedReason: "Selling parts of unclear origin is not allowed",
  });

  // a thread: comment → reply → reply to the reply (all under one root)
  const comment = async (data: {
    postId: string;
    authorId: string;
    body: string;
    hoursAfter: number;
    postCreatedAt: Date;
    parent?: { id: string; rootId: string | null };
    status?: CommentStatus;
  }) =>
    prisma.postComment.create({
      data: {
        postId: data.postId,
        authorId: data.authorId,
        body: data.status === CommentStatus.DELETED ? "" : data.body,
        parentId: data.parent?.id ?? null,
        rootId: data.parent ? (data.parent.rootId ?? data.parent.id) : null,
        status: data.status ?? CommentStatus.VISIBLE,
        createdAt: new Date(
          data.postCreatedAt.getTime() + data.hoursAfter * 60 * 60 * 1000,
        ),
      },
    });

  const sellerAnswer = await comment({
    postId: question.id,
    postCreatedAt: question.createdAt,
    authorId: users.seller.id,
    body: "FZ for mileage, around 45 km/l in city traffic. Gixxer is quicker but drinks a little more.",
    hoursAfter: 1,
  });

  const buyerReply = await comment({
    postId: question.id,
    postCreatedAt: question.createdAt,
    authorId: users.buyer.id,
    body: "Thanks! Is servicing cheaper for the FZ too?",
    hoursAfter: 2,
    parent: sellerAnswer,
  });

  await comment({
    postId: question.id,
    postCreatedAt: question.createdAt,
    authorId: users.dealer.id,
    body: "Yes, parts are easy to find everywhere. Drop by the showroom and we'll show you both side by side.",
    hoursAfter: 3,
    parent: buyerReply,
  });

  await comment({
    postId: question.id,
    postCreatedAt: question.createdAt,
    authorId: users.buyer2.id,
    body: "I ride a Gixxer daily: about 40 km/l for me. Both are good choices.",
    hoursAfter: 5,
  });

  await comment({
    postId: sellerPost.id,
    postCreatedAt: sellerPost.createdAt,
    authorId: users.buyer.id,
    body: "Is the price negotiable?",
    hoursAfter: 4,
  });

  await comment({
    postId: dealerPost.id,
    postCreatedAt: dealerPost.createdAt,
    authorId: users.buyer2.id,
    body: "What's the down payment on financing?",
    hoursAfter: 2,
  });

  await comment({
    postId: ridePost.id,
    postCreatedAt: ridePost.createdAt,
    authorId: users.seller.id,
    body: "Count me in!",
    hoursAfter: 1,
  });

  const likes: [string, string][] = [
    [question.id, users.seller.id],
    [question.id, users.buyer2.id],
    [sellerPost.id, users.buyer.id],
    [sellerPost.id, users.buyer2.id],
    [dealerPost.id, users.buyer.id],
    [ridePost.id, users.buyer.id],
    [ridePost.id, users.seller.id],
    [ridePost.id, users.dealer.id],
  ];

  await prisma.postLike.createMany({
    data: likes.map(([postId, userId]) => ({ postId, userId })),
    skipDuplicates: true,
  });

  await prisma.postCommentLike.create({
    data: { commentId: sellerAnswer.id, userId: users.buyer.id },
  });

  await prisma.postSave.createMany({
    data: [
      { postId: sellerPost.id, userId: users.buyer.id },
      { postId: dealerPost.id, userId: users.buyer.id },
    ],
    skipDuplicates: true,
  });

  // counters from the rows, so they always match
  const posts = await prisma.post.findMany({
    where: { authorId: { in: demoAuthorIds } },
    select: { id: true },
  });

  for (const post of posts) {
    const [likeCount, saveCount, commentCount] = await Promise.all([
      prisma.postLike.count({ where: { postId: post.id } }),
      prisma.postSave.count({ where: { postId: post.id } }),
      prisma.postComment.count({
        where: { postId: post.id, status: CommentStatus.VISIBLE },
      }),
    ]);

    await prisma.post.update({
      where: { id: post.id },
      data: {
        likeCount,
        saveCount,
        commentCount,
        shareCount: likeCount * 2,
      },
    });
  }

  const roots = await prisma.postComment.findMany({
    where: { postId: { in: posts.map((post) => post.id) }, parentId: null },
    select: { id: true },
  });

  for (const root of roots) {
    const [replyCount, likeCount] = await Promise.all([
      prisma.postComment.count({
        where: { rootId: root.id, status: CommentStatus.VISIBLE },
      }),
      prisma.postCommentLike.count({ where: { commentId: root.id } }),
    ]);

    await prisma.postComment.update({
      where: { id: root.id },
      data: { replyCount, likeCount },
    });
  }

  console.log(
    `Demo community created: ${posts.length} posts${video ? " (one with video)" : ""}, ${roots.length} comment threads`,
  );
};

// ============================================
// Runner
// ============================================

const runSeed = async () => {
  try {
    await prisma.$connect();

    await seedSuperAdmin();
    await seedDemoUsers();

    await seedVehicleTypes();
    await seedBrandsAndModels();
    await seedSampleListings();
    await seedDemoConversations();
    await seedFinancePartners();
    await seedBillingCatalog();

    const users = await loadDemoUsers();

    if (users) {
      await seedDemoTrust(users);
      await seedModerationHistory(users);
      await seedVerificationRequests(users);
      await seedDemoEngagement(users);
      await seedDemoReviews(users);
      await seedDemoReports(users);
      await seedDemoOffers(users);
      await seedDemoTestRides(users);
      await seedDemoSavedSearches(users);
      await seedDemoLoanLeads(users);
      await seedDemoDealers(users);
      await seedDemoBilling(users);
      await seedDemoListingStats(users);
      await seedDemoContent(users);
      await seedDemoCommunity(users);
    } else {
      console.log("Some demo users are missing. Skipping demo activity.");
    }

    printDemoCredentials();

    console.log("Demo seeding completed successfully.");
  } catch (error) {
    console.error("Error running demo seed:", error);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
};

runSeed();
