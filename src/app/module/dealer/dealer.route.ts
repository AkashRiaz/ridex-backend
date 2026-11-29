import { Router } from "express";
import { Role } from "../../../generated/prisma/enums";
import { upload, uploadCsv } from "../../lib/multer";
import { auth } from "../../middleware/checkAuth";
import { optionalAuth } from "../../middleware/optionalAuth";
import { validateRequest } from "../../middleware/validateRequest";
import { DealerController } from "./dealer.controller";
import {
  DEALER_ADMIN_ROLES,
  DEALER_SIDE_ROLES,
  DEALER_STAFF_VIEW_ROLES,
} from "./dealer.utils";
import {
  CreateDealerStaffZodSchema,
  CreateDealerZodSchema,
  CreateInventoryImportZodSchema,
  UpdateDealerStaffZodSchema,
  UpdateDealerStatusZodSchema,
  UpdateDealerZodSchema,
} from "./dealer.validation";

const router = Router();

const dealerImages = upload.fields([
  { name: "logo", maxCount: 1 },
  { name: "cover", maxCount: 1 },
]);

/*
 * Static paths (/me…, /admin) come before /:slug.
 * Manager-vs-sales checks happen in the service (helper/dealerContext.ts).
 */

// ============================================
// Storefront (dealer)
// ============================================

router.post(
  "/me",
  auth(Role.DEALER),
  dealerImages,
  validateRequest(CreateDealerZodSchema),
  DealerController.createMyDealer,
);

router.get("/me", auth(...DEALER_SIDE_ROLES), DealerController.getMyDealer);

router.patch(
  "/me",
  auth(Role.DEALER),
  dealerImages,
  validateRequest(UpdateDealerZodSchema),
  DealerController.updateMyDealer,
);

router.get("/me/following", auth(), DealerController.getMyFollowing);

router.get(
  "/me/followers",
  auth(...DEALER_SIDE_ROLES),
  DealerController.getMyFollowers,
);

// ============================================
// Staff (dealer; managers can read)
// ============================================

router.get(
  "/me/staff",
  auth(...DEALER_SIDE_ROLES),
  DealerController.getMyStaff,
);

router.post(
  "/me/staff",
  auth(Role.DEALER),
  validateRequest(CreateDealerStaffZodSchema),
  DealerController.createStaff,
);

router.patch(
  "/me/staff/:id",
  auth(Role.DEALER),
  validateRequest(UpdateDealerStaffZodSchema),
  DealerController.updateStaff,
);

router.delete("/me/staff/:id", auth(Role.DEALER), DealerController.deleteStaff);

// ============================================
// Inventory & CSV import (dealer + managers)
// ============================================

router.get(
  "/me/inventory",
  auth(...DEALER_SIDE_ROLES),
  DealerController.getMyInventory,
);

router.get(
  "/me/imports/template",
  auth(...DEALER_SIDE_ROLES),
  DealerController.getImportTemplate,
);

router.get(
  "/me/imports/columns",
  auth(...DEALER_SIDE_ROLES),
  DealerController.getImportColumns,
);

router.post(
  "/me/imports",
  auth(...DEALER_SIDE_ROLES),
  uploadCsv.fields([{ name: "file", maxCount: 1 }]),
  validateRequest(CreateInventoryImportZodSchema),
  DealerController.createImport,
);

router.get(
  "/me/imports",
  auth(...DEALER_SIDE_ROLES),
  DealerController.getImports,
);

router.get(
  "/me/imports/:id",
  auth(...DEALER_SIDE_ROLES),
  DealerController.getImportById,
);

router.post(
  "/me/imports/:id/confirm",
  auth(...DEALER_SIDE_ROLES),
  DealerController.confirmImport,
);

// ============================================
// Admin
// ============================================

router.get(
  "/admin",
  auth(...DEALER_STAFF_VIEW_ROLES),
  DealerController.getAllDealers,
);

router.patch(
  "/:id/admin/status",
  auth(...DEALER_ADMIN_ROLES),
  validateRequest(UpdateDealerStatusZodSchema),
  DealerController.updateDealerStatus,
);

// ============================================
// Public storefront
// ============================================

router.get("/", DealerController.getDealers);

router.get("/:slug", optionalAuth(), DealerController.getDealerBySlug);

router.get(
  "/:slug/listings",
  optionalAuth(),
  DealerController.getDealerListings,
);

router.get("/:slug/reviews", optionalAuth(), DealerController.getDealerReviews);

router.post("/:slug/follow", auth(), DealerController.followDealer);

router.delete("/:slug/follow", auth(), DealerController.unfollowDealer);

export const DealerRoutes = router;
