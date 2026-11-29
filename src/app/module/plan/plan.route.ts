import { Router } from "express";
import { auth } from "../../middleware/checkAuth";
import { validateRequest } from "../../middleware/validateRequest";
import { PlanController } from "./plan.controller";
import { PLAN_ADMIN_ROLES } from "./plan.utils";
import { CreatePlanZodSchema, UpdatePlanZodSchema } from "./plan.validation";

const router = Router();

router.post(
  "/",
  auth(...PLAN_ADMIN_ROLES),
  validateRequest(CreatePlanZodSchema),
  PlanController.createPlan,
);

// public pricing page (?audience=SELLER|DEALER)
router.get("/", PlanController.getPlans);

router.get(
  "/admin",
  auth(...PLAN_ADMIN_ROLES),
  PlanController.getPlansForAdmin,
);

router.get("/:id", PlanController.getPlanById);

router.patch(
  "/:id",
  auth(...PLAN_ADMIN_ROLES),
  validateRequest(UpdatePlanZodSchema),
  PlanController.updatePlan,
);

router.delete("/:id", auth(...PLAN_ADMIN_ROLES), PlanController.deletePlan);

export const PlanRoutes = router;
