import { Request, Response } from "express";
import httpStatus from "http-status";
import { catchAsync } from "../../utils/catchAsync";
import { sendResponse } from "../../utils/sendResponse";
import { SeoService } from "./seo.service";

const getSitemapIndex = catchAsync(async (_req: Request, res: Response) => {
  const result = await SeoService.getSitemapIndex();

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Sitemap index retrieved successfully",
    data: result,
  });
});

const getSitemapEntries = catchAsync(async (req: Request, res: Response) => {
  const result = await SeoService.getSitemapEntries(
    req.params.type,
    req.query.page,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Sitemap entries retrieved successfully",
    data: result,
  });
});

export const SeoController = {
  getSitemapIndex,
  getSitemapEntries,
};
