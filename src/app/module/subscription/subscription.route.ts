import { Router } from "express";
import { auth } from "../../middleware/checkAuth";
import { validateRequest } from "../../middleware/validateRequest";
import { SubscriptionController } from "./subscription.controller";
import {
  SUBSCRIBER_ROLES,
  SUBSCRIPTION_ADMIN_ROLES,
  SUBSCRIPTION_VIEW_ROLES,
} from "./subscription.utils";
import {
  CancelSubscriptionByAdminZodSchema,
  GrantSubscriptionZodSchema,
} from "./subscription.validation";

const router = Router();

router.get(
  "/",
  auth(...SUBSCRIPTION_ADMIN_ROLES),
  SubscriptionController.getAllSubscriptions,
);

// plan, usage and credits (dealer staff read their dealer's)
router.get(
  "/me",
  auth(...SUBSCRIPTION_VIEW_ROLES),
  SubscriptionController.getMySubscription,
);

router.get(
  "/me/history",
  auth(...SUBSCRIPTION_VIEW_ROLES),
  SubscriptionController.getMySubscriptionHistory,
);

router.post(
  "/me/cancel",
  auth(...SUBSCRIBER_ROLES),
  SubscriptionController.cancelMySubscription,
);

router.post(
  "/me/resume",
  auth(...SUBSCRIBER_ROLES),
  SubscriptionController.resumeMySubscription,
);

router.post(
  "/admin/grant",
  auth(...SUBSCRIPTION_ADMIN_ROLES),
  validateRequest(GrantSubscriptionZodSchema),
  SubscriptionController.grantSubscription,
);

router.get(
  "/:id",
  auth(...SUBSCRIPTION_ADMIN_ROLES),
  SubscriptionController.getSubscriptionById,
);

router.patch(
  "/:id/admin/cancel",
  auth(...SUBSCRIPTION_ADMIN_ROLES),
  validateRequest(CancelSubscriptionByAdminZodSchema),
  SubscriptionController.cancelSubscriptionByAdmin,
);

export const SubscriptionRoutes = router;
