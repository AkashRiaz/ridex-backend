import { Router } from "express";
import { auth } from "../../middleware/checkAuth";
import { validateRequest } from "../../middleware/validateRequest";
import { ReferralController } from "./referral.controller";
import { REFERRAL_ADMIN_ROLES } from "./referral.utils";
import { RejectReferralZodSchema } from "./referral.validation";

const router = Router();

router.get(
  "/",
  auth(...REFERRAL_ADMIN_ROLES),
  ReferralController.getAllReferrals,
);

// any signed-in user can invite people
router.get("/me", auth(), ReferralController.getMyReferrals);

router.patch(
  "/:id/admin/reject",
  auth(...REFERRAL_ADMIN_ROLES),
  validateRequest(RejectReferralZodSchema),
  ReferralController.rejectReferral,
);

export const ReferralRoutes = router;
