import { Request, Response } from "express";
import httpStatus from "http-status";
import { RequestUser } from "../../middleware/checkAuth";
import { getAuditActor } from "../../utils/auditLogger";
import { catchAsync } from "../../utils/catchAsync";
import { sendResponse } from "../../utils/sendResponse";
import { SubscriptionService } from "./subscription.service";

const getMySubscription = catchAsync(async (req: Request, res: Response) => {
  const result = await SubscriptionService.getMySubscription(
    req.user as RequestUser,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Your plan retrieved successfully",
    data: result,
  });
});

const getMySubscriptionHistory = catchAsync(
  async (req: Request, res: Response) => {
    const result = await SubscriptionService.getMySubscriptionHistory(
      req.user as RequestUser,
      req.query,
    );

    sendResponse(res, {
      success: true,
      statusCode: httpStatus.OK,
      message: "Plan history retrieved successfully",
      data: result.data,
      meta: result.meta,
    });
  },
);

const cancelMySubscription = catchAsync(async (req: Request, res: Response) => {
  const result = await SubscriptionService.cancelMySubscription(
    req.user as RequestUser,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Your plan will not be renewed. It stays active until it ends.",
    data: result,
  });
});

const resumeMySubscription = catchAsync(async (req: Request, res: Response) => {
  const result = await SubscriptionService.resumeMySubscription(
    req.user as RequestUser,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Renewal reminders are back on",
    data: result,
  });
});

const getAllSubscriptions = catchAsync(async (req: Request, res: Response) => {
  const result = await SubscriptionService.getAllSubscriptions(req.query);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Subscriptions retrieved successfully",
    data: result.data,
    meta: result.meta,
  });
});

const getSubscriptionById = catchAsync(async (req: Request, res: Response) => {
  const result = await SubscriptionService.getSubscriptionById(
    req.params.id as string,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Subscription retrieved successfully",
    data: result,
  });
});

const grantSubscription = catchAsync(async (req: Request, res: Response) => {
  const result = await SubscriptionService.grantSubscription(
    getAuditActor(req),
    req.body,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.CREATED,
    message: "Plan granted",
    data: result,
  });
});

const cancelSubscriptionByAdmin = catchAsync(
  async (req: Request, res: Response) => {
    const result = await SubscriptionService.cancelSubscriptionByAdmin(
      getAuditActor(req),
      req.params.id as string,
      req.body,
    );

    sendResponse(res, {
      success: true,
      statusCode: httpStatus.OK,
      message: "Subscription cancelled",
      data: result,
    });
  },
);

export const SubscriptionController = {
  getMySubscription,
  getMySubscriptionHistory,
  cancelMySubscription,
  resumeMySubscription,
  getAllSubscriptions,
  getSubscriptionById,
  grantSubscription,
  cancelSubscriptionByAdmin,
};
