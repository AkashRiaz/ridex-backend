import { Router } from "express";
import { auth } from "../../middleware/checkAuth";
import { validateRequest } from "../../middleware/validateRequest";
import { INVOICE_BUYER_ROLES } from "../invoice/invoice.utils";
import { CouponController } from "./coupon.controller";
import { COUPON_ADMIN_ROLES } from "./coupon.utils";
import {
  CreateCouponZodSchema,
  UpdateCouponZodSchema,
  ValidateCouponZodSchema,
} from "./coupon.validation";

const router = Router();

router.post(
  "/",
  auth(...COUPON_ADMIN_ROLES),
  validateRequest(CreateCouponZodSchema),
  CouponController.createCoupon,
);

router.get("/", auth(...COUPON_ADMIN_ROLES), CouponController.getAllCoupons);

// checkout: same body as POST /invoices plus couponCode
router.post(
  "/validate",
  auth(...INVOICE_BUYER_ROLES),
  validateRequest(ValidateCouponZodSchema),
  CouponController.validateCoupon,
);

router.get("/:id", auth(...COUPON_ADMIN_ROLES), CouponController.getCouponById);

router.get(
  "/:id/redemptions",
  auth(...COUPON_ADMIN_ROLES),
  CouponController.getCouponRedemptions,
);

router.patch(
  "/:id",
  auth(...COUPON_ADMIN_ROLES),
  validateRequest(UpdateCouponZodSchema),
  CouponController.updateCoupon,
);

router.delete(
  "/:id",
  auth(...COUPON_ADMIN_ROLES),
  CouponController.deleteCoupon,
);

export const CouponRoutes = router;
