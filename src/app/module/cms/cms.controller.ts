import { Request, Response } from "express";
import httpStatus from "http-status";
import { IQuery } from "../../interfaces";
import { getAuditActor } from "../../utils/auditLogger";
import { catchAsync } from "../../utils/catchAsync";
import { sendResponse } from "../../utils/sendResponse";
import { IBannerFiles } from "./cms.interface";
import { CmsService } from "./cms.service";

const getBannerFiles = (req: Request): IBannerFiles => {
  const files = req.files as
    | { image?: Express.Multer.File[]; mobileImage?: Express.Multer.File[] }
    | undefined;

  return {
    image: files?.image?.[0] ?? null,
    mobileImage: files?.mobileImage?.[0] ?? null,
  };
};

const getCmsHome = catchAsync(async (_req: Request, res: Response) => {
  const result = await CmsService.getCmsHome();

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Homepage content retrieved successfully",
    data: result,
  });
});

const createBanner = catchAsync(async (req: Request, res: Response) => {
  const result = await CmsService.createBanner(
    req.body,
    getBannerFiles(req),
    getAuditActor(req),
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.CREATED,
    message: "Banner created successfully",
    data: result,
  });
});

const getAllBanners = catchAsync(async (req: Request, res: Response) => {
  const result = await CmsService.getAllBanners(req.query as IQuery);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Banners retrieved successfully",
    data: result.data,
    meta: result.meta,
  });
});

const getBannerById = catchAsync(async (req: Request, res: Response) => {
  const result = await CmsService.getBannerById(req.params.id as string);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Banner retrieved successfully",
    data: result,
  });
});

const updateBanner = catchAsync(async (req: Request, res: Response) => {
  const result = await CmsService.updateBanner(
    req.params.id as string,
    req.body,
    getBannerFiles(req),
    getAuditActor(req),
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Banner updated successfully",
    data: result,
  });
});

const deleteBanner = catchAsync(async (req: Request, res: Response) => {
  const result = await CmsService.deleteBanner(
    req.params.id as string,
    getAuditActor(req),
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Banner deleted successfully",
    data: result,
  });
});

const reorderBanners = catchAsync(async (req: Request, res: Response) => {
  const result = await CmsService.reorderBanners(
    req.body.ids,
    getAuditActor(req),
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Banner order saved",
    data: result,
  });
});

const createHomeSection = catchAsync(async (req: Request, res: Response) => {
  const result = await CmsService.createHomeSection(
    req.body,
    getAuditActor(req),
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.CREATED,
    message: "Home section created successfully",
    data: result,
  });
});

const getAllHomeSections = catchAsync(async (req: Request, res: Response) => {
  const result = await CmsService.getAllHomeSections(req.query as IQuery);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Home sections retrieved successfully",
    data: result.data,
    meta: result.meta,
  });
});

const getHomeSectionById = catchAsync(async (req: Request, res: Response) => {
  const result = await CmsService.getHomeSectionById(req.params.id as string);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Home section retrieved successfully",
    data: result,
  });
});

const updateHomeSection = catchAsync(async (req: Request, res: Response) => {
  const result = await CmsService.updateHomeSection(
    req.params.id as string,
    req.body,
    getAuditActor(req),
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Home section updated successfully",
    data: result,
  });
});

const deleteHomeSection = catchAsync(async (req: Request, res: Response) => {
  const result = await CmsService.deleteHomeSection(
    req.params.id as string,
    getAuditActor(req),
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Home section deleted successfully",
    data: result,
  });
});

const createCmsPage = catchAsync(async (req: Request, res: Response) => {
  const result = await CmsService.createCmsPage(req.body, getAuditActor(req));

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.CREATED,
    message: "Page created successfully",
    data: result,
  });
});

const getAllCmsPages = catchAsync(async (req: Request, res: Response) => {
  const result = await CmsService.getAllCmsPages(req.query as IQuery);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Pages retrieved successfully",
    data: result.data,
    meta: result.meta,
  });
});

const getCmsPageById = catchAsync(async (req: Request, res: Response) => {
  const result = await CmsService.getCmsPageById(req.params.id as string);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Page retrieved successfully",
    data: result,
  });
});

const getPublicCmsPages = catchAsync(async (_req: Request, res: Response) => {
  const result = await CmsService.getPublicCmsPages();

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Pages retrieved successfully",
    data: result,
  });
});

const getCmsPageBySlug = catchAsync(async (req: Request, res: Response) => {
  const result = await CmsService.getCmsPageBySlug(req.params.slug as string);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Page retrieved successfully",
    data: result,
  });
});

const updateCmsPage = catchAsync(async (req: Request, res: Response) => {
  const result = await CmsService.updateCmsPage(
    req.params.id as string,
    req.body,
    getAuditActor(req),
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Page updated successfully",
    data: result,
  });
});

const deleteCmsPage = catchAsync(async (req: Request, res: Response) => {
  const result = await CmsService.deleteCmsPage(
    req.params.id as string,
    getAuditActor(req),
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Page deleted successfully",
    data: result,
  });
});

export const CmsController = {
  getCmsHome,
  createBanner,
  getAllBanners,
  getBannerById,
  updateBanner,
  deleteBanner,
  reorderBanners,
  createHomeSection,
  getAllHomeSections,
  getHomeSectionById,
  updateHomeSection,
  deleteHomeSection,
  createCmsPage,
  getAllCmsPages,
  getCmsPageById,
  getPublicCmsPages,
  getCmsPageBySlug,
  updateCmsPage,
  deleteCmsPage,
};
