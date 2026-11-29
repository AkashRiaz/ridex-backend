import { Router } from "express";
import { auth } from "../../middleware/checkAuth";
import { validateRequest } from "../../middleware/validateRequest";
import { BoostController } from "./boost.controller";
import {
  BOOST_ADMIN_ROLES,
  BOOST_OWNER_ROLES,
  BOOST_VIEW_ADMIN_ROLES,
} from "./boost.utils";
import {
  ApplyBoostCreditZodSchema,
  CancelBoostZodSchema,
  CreateBoostPackageZodSchema,
  UpdateBoostPackageZodSchema,
} from "./boost.validation";

const router = Router();

// ============================================
// Packages (catalog)
// ============================================

router.post(
  "/packages",
  auth(...BOOST_ADMIN_ROLES),
  validateRequest(CreateBoostPackageZodSchema),
  BoostController.createBoostPackage,
);

router.get("/packages", BoostController.getBoostPackages);

router.get(
  "/packages/admin",
  auth(...BOOST_ADMIN_ROLES),
  BoostController.getBoostPackagesForAdmin,
);

router.patch(
  "/packages/:id",
  auth(...BOOST_ADMIN_ROLES),
  validateRequest(UpdateBoostPackageZodSchema),
  BoostController.updateBoostPackage,
);

router.delete(
  "/packages/:id",
  auth(...BOOST_ADMIN_ROLES),
  BoostController.deleteBoostPackage,
);

// ============================================
// Listing boosts
// ============================================

router.get("/", auth(...BOOST_VIEW_ADMIN_ROLES), BoostController.getAllBoosts);

// buying a boost goes through POST /invoices (purpose BOOST) + /payments/checkout
router.post(
  "/apply-credit",
  auth(...BOOST_OWNER_ROLES),
  validateRequest(ApplyBoostCreditZodSchema),
  BoostController.applyBoostCredit,
);

router.get("/me", auth(...BOOST_OWNER_ROLES), BoostController.getMyBoosts);

router.get(
  "/listing/:listingId",
  auth(...BOOST_OWNER_ROLES),
  BoostController.getListingBoosts,
);

router.patch(
  "/:id/admin/cancel",
  auth(...BOOST_ADMIN_ROLES),
  validateRequest(CancelBoostZodSchema),
  BoostController.cancelBoostByAdmin,
);

export const BoostRoutes = router;
