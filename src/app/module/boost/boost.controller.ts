import { Request, Response } from "express";
import httpStatus from "http-status";
import { RequestUser } from "../../middleware/checkAuth";
import { getAuditActor } from "../../utils/auditLogger";
import { catchAsync } from "../../utils/catchAsync";
import { sendResponse } from "../../utils/sendResponse";
import { BoostService } from "./boost.service";

const getBoostPackages = catchAsync(async (req: Request, res: Response) => {
  const result = await BoostService.getBoostPackages(req.query);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Boost packages retrieved successfully",
    data: result,
  });
});

const getBoostPackagesForAdmin = catchAsync(
  async (req: Request, res: Response) => {
    const result = await BoostService.getBoostPackagesForAdmin(req.query);

    sendResponse(res, {
      success: true,
      statusCode: httpStatus.OK,
      message: "Boost packages retrieved successfully",
      data: result.data,
      meta: result.meta,
    });
  },
);

const createBoostPackage = catchAsync(async (req: Request, res: Response) => {
  const result = await BoostService.createBoostPackage(
    getAuditActor(req),
    req.body,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.CREATED,
    message: "Boost package created successfully",
    data: result,
  });
});

const updateBoostPackage = catchAsync(async (req: Request, res: Response) => {
  const result = await BoostService.updateBoostPackage(
    getAuditActor(req),
    req.params.id as string,
    req.body,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Boost package updated successfully",
    data: result,
  });
});

const deleteBoostPackage = catchAsync(async (req: Request, res: Response) => {
  const result = await BoostService.deleteBoostPackage(
    getAuditActor(req),
    req.params.id as string,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Boost package deleted successfully",
    data: result,
  });
});

const applyBoostCredit = catchAsync(async (req: Request, res: Response) => {
  const result = await BoostService.applyBoostCredit(
    req.user as RequestUser,
    req.body,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.CREATED,
    message: "Boost applied from your plan credits",
    data: result,
  });
});

const getMyBoosts = catchAsync(async (req: Request, res: Response) => {
  const result = await BoostService.getMyBoosts(
    req.user as RequestUser,
    req.query,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Boosts retrieved successfully",
    data: result.data,
    meta: result.meta,
  });
});

const getListingBoosts = catchAsync(async (req: Request, res: Response) => {
  const result = await BoostService.getListingBoosts(
    req.user as RequestUser,
    req.params.listingId as string,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Listing boosts retrieved successfully",
    data: result,
  });
});

const getAllBoosts = catchAsync(async (req: Request, res: Response) => {
  const result = await BoostService.getAllBoosts(req.query);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Boosts retrieved successfully",
    data: result.data,
    meta: result.meta,
  });
});

const cancelBoostByAdmin = catchAsync(async (req: Request, res: Response) => {
  const result = await BoostService.cancelBoostByAdmin(
    getAuditActor(req),
    req.params.id as string,
    req.body,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Boost cancelled",
    data: result,
  });
});

export const BoostController = {
  getBoostPackages,
  getBoostPackagesForAdmin,
  createBoostPackage,
  updateBoostPackage,
  deleteBoostPackage,
  applyBoostCredit,
  getMyBoosts,
  getListingBoosts,
  getAllBoosts,
  cancelBoostByAdmin,
};
