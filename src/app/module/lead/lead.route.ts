import { Router } from "express";
import { Role } from "../../../generated/prisma/enums";
import { auth } from "../../middleware/checkAuth";
import { validateRequest } from "../../middleware/validateRequest";
import { LeadController } from "./lead.controller";
import { LEAD_ROLES } from "./lead.utils";
import {
  AssignLeadZodSchema,
  CreateLeadActivityZodSchema,
  CreateLeadZodSchema,
  UpdateLeadStatusZodSchema,
  UpdateLeadZodSchema,
} from "./lead.validation";

const router = Router();

/*
 * Dealer and staff only. Sales staff see their own leads; the owner and
 * managers see all (checked in the service, helper/dealerContext.ts).
 */

router.post(
  "/",
  auth(...LEAD_ROLES),
  validateRequest(CreateLeadZodSchema),
  LeadController.createLead,
);

router.get("/", auth(...LEAD_ROLES), LeadController.getLeads);

router.get("/board", auth(...LEAD_ROLES), LeadController.getLeadBoard);

router.get("/summary", auth(...LEAD_ROLES), LeadController.getLeadSummary);

router.get("/assignees", auth(...LEAD_ROLES), LeadController.getAssignees);

router.get("/:id", auth(...LEAD_ROLES), LeadController.getLeadById);

router.patch(
  "/:id",
  auth(...LEAD_ROLES),
  validateRequest(UpdateLeadZodSchema),
  LeadController.updateLead,
);

router.patch(
  "/:id/status",
  auth(...LEAD_ROLES),
  validateRequest(UpdateLeadStatusZodSchema),
  LeadController.updateLeadStatus,
);

router.patch(
  "/:id/assign",
  auth(...LEAD_ROLES),
  validateRequest(AssignLeadZodSchema),
  LeadController.assignLead,
);

router.post(
  "/:id/activities",
  auth(...LEAD_ROLES),
  validateRequest(CreateLeadActivityZodSchema),
  LeadController.addLeadActivity,
);

router.delete("/:id", auth(Role.DEALER), LeadController.deleteLead);

export const LeadRoutes = router;
