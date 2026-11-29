import { Request, Response } from "express";
import httpStatus from "http-status";
import { getAuditActor } from "../../utils/auditLogger";
import { catchAsync } from "../../utils/catchAsync";
import { sendResponse } from "../../utils/sendResponse";
import { PlanService } from "./plan.service";

const getPlans = catchAsync(async (req: Request, res: Response) => {
  const result = await PlanService.getPlans(req.query);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Plans retrieved successfully",
    data: result,
  });
});

const getPlanById = catchAsync(async (req: Request, res: Response) => {
  const result = await PlanService.getPlanById(req.params.id as string);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Plan retrieved successfully",
    data: result,
  });
});

const getPlansForAdmin = catchAsync(async (req: Request, res: Response) => {
  const result = await PlanService.getPlansForAdmin(req.query);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Plans retrieved successfully",
    data: result.data,
    meta: result.meta,
  });
});

const createPlan = catchAsync(async (req: Request, res: Response) => {
  const result = await PlanService.createPlan(getAuditActor(req), req.body);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.CREATED,
    message: "Plan created successfully",
    data: result,
  });
});

const updatePlan = catchAsync(async (req: Request, res: Response) => {
  const result = await PlanService.updatePlan(
    getAuditActor(req),
    req.params.id as string,
    req.body,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Plan updated successfully",
    data: result,
  });
});

const deletePlan = catchAsync(async (req: Request, res: Response) => {
  const result = await PlanService.deletePlan(
    getAuditActor(req),
    req.params.id as string,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Plan deleted successfully",
    data: result,
  });
});

export const PlanController = {
  getPlans,
  getPlanById,
  getPlansForAdmin,
  createPlan,
  updatePlan,
  deletePlan,
};
