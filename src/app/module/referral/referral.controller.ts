import { Request, Response } from "express";
import httpStatus from "http-status";
import { RequestUser } from "../../middleware/checkAuth";
import { getAuditActor } from "../../utils/auditLogger";
import { catchAsync } from "../../utils/catchAsync";
import { sendResponse } from "../../utils/sendResponse";
import { ReferralService } from "./referral.service";

const getMyReferrals = catchAsync(async (req: Request, res: Response) => {
  const result = await ReferralService.getMyReferrals(
    req.user as RequestUser,
    req.query,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Referrals retrieved successfully",
    data: result.data,
    meta: result.meta,
  });
});

const getAllReferrals = catchAsync(async (req: Request, res: Response) => {
  const result = await ReferralService.getAllReferrals(req.query);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Referrals retrieved successfully",
    data: result.data,
    meta: result.meta,
  });
});

const rejectReferral = catchAsync(async (req: Request, res: Response) => {
  const result = await ReferralService.rejectReferral(
    getAuditActor(req),
    req.params.id as string,
    req.body,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Referral rejected",
    data: result,
  });
});

export const ReferralController = {
  getMyReferrals,
  getAllReferrals,
  rejectReferral,
};
