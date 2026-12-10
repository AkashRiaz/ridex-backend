import { Request, Response } from "express";
import httpStatus from "http-status";
import { IQuery } from "../../interfaces";
import { RequestUser } from "../../middleware/checkAuth";
import { catchAsync } from "../../utils/catchAsync";
import { sendResponse } from "../../utils/sendResponse";
import { AnalyticsService } from "./analytics.service";

// ============================================
// Seller / dealer
// ============================================

const getMyAnalyticsOverview = catchAsync(
  async (req: Request, res: Response) => {
    const result = await AnalyticsService.getMyAnalyticsOverview(
      req.user as RequestUser,
      req.query.range,
    );

    sendResponse(res, {
      success: true,
      statusCode: httpStatus.OK,
      message: "Analytics overview retrieved successfully",
      data: result,
    });
  },
);

const getMyListingAnalytics = catchAsync(
  async (req: Request, res: Response) => {
    const result = await AnalyticsService.getMyListingAnalytics(
      req.user as RequestUser,
      req.query as IQuery,
    );

    sendResponse(res, {
      success: true,
      statusCode: httpStatus.OK,
      message: "Listing analytics retrieved successfully",
      data: result.data,
      meta: result.meta,
    });
  },
);

const getListingAnalytics = catchAsync(async (req: Request, res: Response) => {
  const result = await AnalyticsService.getListingAnalytics(
    req.params.listingId as string,
    req.user as RequestUser,
    req.query.range,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Listing analytics retrieved successfully",
    data: result,
  });
});

// ============================================
// Platform
// ============================================

const getPlatformOverview = catchAsync(async (req: Request, res: Response) => {
  const result = await AnalyticsService.getPlatformOverview(req.query.range);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Platform analytics retrieved successfully",
    data: result,
  });
});

const getPlatformRevenue = catchAsync(async (req: Request, res: Response) => {
  const result = await AnalyticsService.getPlatformRevenue(req.query.range);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Revenue analytics retrieved successfully",
    data: result,
  });
});

const getBrandAnalytics = catchAsync(async (req: Request, res: Response) => {
  const result = await AnalyticsService.getBrandAnalytics(req.query as IQuery);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Brand analytics retrieved successfully",
    data: result.data,
    meta: result.meta,
  });
});

export const AnalyticsController = {
  getMyAnalyticsOverview,
  getMyListingAnalytics,
  getListingAnalytics,
  getPlatformOverview,
  getPlatformRevenue,
  getBrandAnalytics,
};
