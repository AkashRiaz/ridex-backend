import { Router } from "express";
import { Role } from "../../../generated/prisma/enums";
import { auth } from "../../middleware/checkAuth";
import { AnalyticsController } from "./analytics.controller";

const router = Router();

// dealer staff: managers only (checked in the service)
const SELLER_ROLES = [Role.SELLER, Role.DEALER, Role.DEALER_STAFF];

const ADMIN_ROLES = [Role.SUPER_ADMIN, Role.ADMIN];

/*
 * Every endpoint accepts ?range=7d|30d|90d|12m (default 30d).
 */

router.get(
  "/me/overview",
  auth(...SELLER_ROLES),
  AnalyticsController.getMyAnalyticsOverview,
);

// ?searchTerm, status, sortBy=views|saves|chats|offers|testRides|chatRate|viewsCount|price|createdAt, sortOrder, page, limit
router.get(
  "/me/listings",
  auth(...SELLER_ROLES),
  AnalyticsController.getMyListingAnalytics,
);

router.get(
  "/platform/overview",
  auth(...ADMIN_ROLES),
  AnalyticsController.getPlatformOverview,
);

router.get(
  "/platform/revenue",
  auth(...ADMIN_ROLES),
  AnalyticsController.getPlatformRevenue,
);

// ?searchTerm, vehicleTypeId, sortBy=views|saves|chats|liveListings|newListings|sold|medianPrice|name, sortOrder, page, limit
router.get(
  "/platform/brands",
  auth(...ADMIN_ROLES),
  AnalyticsController.getBrandAnalytics,
);

// the owner, their dealer's managers, or an admin
router.get(
  "/listings/:listingId",
  auth(...SELLER_ROLES, ...ADMIN_ROLES),
  AnalyticsController.getListingAnalytics,
);

export const AnalyticsRoutes = router;
