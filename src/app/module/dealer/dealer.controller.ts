import { Request, Response } from "express";
import httpStatus from "http-status";
import { RequestUser } from "../../middleware/checkAuth";
import { getAuditActor } from "../../utils/auditLogger";
import { catchAsync } from "../../utils/catchAsync";
import { sendResponse } from "../../utils/sendResponse";
import { IDealerFiles } from "./dealer.interface";
import { DealerService } from "./dealer.service";

const getDealerFiles = (req: Request): IDealerFiles => {
  const files = req.files as
    | { logo?: Express.Multer.File[]; cover?: Express.Multer.File[] }
    | undefined;

  return { logo: files?.logo?.[0] ?? null, cover: files?.cover?.[0] ?? null };
};

const getCsvFile = (req: Request) => {
  const files = req.files as { file?: Express.Multer.File[] } | undefined;

  return files?.file?.[0] ?? null;
};

// ============================================
// Storefront (dealer)
// ============================================

const createMyDealer = catchAsync(async (req: Request, res: Response) => {
  const result = await DealerService.createMyDealer(
    getAuditActor(req),
    req.body,
    getDealerFiles(req),
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.CREATED,
    message: "Storefront created successfully",
    data: result,
  });
});

const getMyDealer = catchAsync(async (req: Request, res: Response) => {
  const result = await DealerService.getMyDealer(req.user as RequestUser);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: result
      ? "Storefront retrieved successfully"
      : "You have not set up a storefront yet",
    data: result,
  });
});

const updateMyDealer = catchAsync(async (req: Request, res: Response) => {
  const result = await DealerService.updateMyDealer(
    getAuditActor(req),
    req.user as RequestUser,
    req.body,
    getDealerFiles(req),
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Storefront updated successfully",
    data: result,
  });
});

// ============================================
// Public storefront
// ============================================

const getDealers = catchAsync(async (req: Request, res: Response) => {
  const result = await DealerService.getDealers(req.query);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Dealers retrieved successfully",
    data: result.data,
    meta: result.meta,
  });
});

const getDealerBySlug = catchAsync(async (req: Request, res: Response) => {
  const result = await DealerService.getDealerBySlug(
    req.params.slug as string,
    req.user,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Dealer retrieved successfully",
    data: result,
  });
});

const getDealerListings = catchAsync(async (req: Request, res: Response) => {
  const result = await DealerService.getDealerListings(
    req.params.slug as string,
    req.query,
    req.user,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Dealer listings retrieved successfully",
    data: result.data,
    meta: result.meta,
  });
});

const getDealerReviews = catchAsync(async (req: Request, res: Response) => {
  const result = await DealerService.getDealerReviews(
    req.params.slug as string,
    req.query,
    req.user,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Dealer reviews retrieved successfully",
    data: result.data,
    meta: result.meta,
  });
});

// ============================================
// Followers
// ============================================

const followDealer = catchAsync(async (req: Request, res: Response) => {
  const result = await DealerService.followDealer(
    req.user as RequestUser,
    req.params.slug as string,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "You are following this dealer",
    data: result,
  });
});

const unfollowDealer = catchAsync(async (req: Request, res: Response) => {
  const result = await DealerService.unfollowDealer(
    req.user as RequestUser,
    req.params.slug as string,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "You unfollowed this dealer",
    data: result,
  });
});

const getMyFollowing = catchAsync(async (req: Request, res: Response) => {
  const result = await DealerService.getMyFollowing(
    req.user as RequestUser,
    req.query,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Followed dealers retrieved successfully",
    data: result.data,
    meta: result.meta,
  });
});

const getMyFollowers = catchAsync(async (req: Request, res: Response) => {
  const result = await DealerService.getMyFollowers(
    req.user as RequestUser,
    req.query,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Followers retrieved successfully",
    data: result.data,
    meta: result.meta,
  });
});

// ============================================
// Staff
// ============================================

const getMyStaff = catchAsync(async (req: Request, res: Response) => {
  const result = await DealerService.getMyStaff(
    req.user as RequestUser,
    req.query,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Staff retrieved successfully",
    data: result.data,
    meta: result.meta,
  });
});

const createStaff = catchAsync(async (req: Request, res: Response) => {
  const result = await DealerService.createStaff(
    getAuditActor(req),
    req.user as RequestUser,
    req.body,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.CREATED,
    message: "Staff account created. Sign-in details were emailed.",
    data: result,
  });
});

const updateStaff = catchAsync(async (req: Request, res: Response) => {
  const result = await DealerService.updateStaff(
    getAuditActor(req),
    req.user as RequestUser,
    req.params.id as string,
    req.body,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Staff member updated successfully",
    data: result,
  });
});

const deleteStaff = catchAsync(async (req: Request, res: Response) => {
  await DealerService.deleteStaff(
    getAuditActor(req),
    req.user as RequestUser,
    req.params.id as string,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Staff member removed",
    data: null,
  });
});

// ============================================
// Inventory & CSV import
// ============================================

const getMyInventory = catchAsync(async (req: Request, res: Response) => {
  const result = await DealerService.getMyInventory(
    req.user as RequestUser,
    req.query,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Inventory retrieved successfully",
    data: result.data,
    meta: result.meta,
  });
});

// a file download, not the JSON envelope
const getImportTemplate = catchAsync(async (req: Request, res: Response) => {
  const result = await DealerService.getImportTemplate(
    req.user as RequestUser,
    String(req.query.vehicleTypeId ?? ""),
  );

  res
    .status(httpStatus.OK)
    .type("text/csv; charset=utf-8")
    .attachment(result.fileName)
    .send(result.csv);
});

const getImportColumns = catchAsync(async (req: Request, res: Response) => {
  const result = await DealerService.getImportColumns(
    req.user as RequestUser,
    String(req.query.vehicleTypeId ?? ""),
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Import columns retrieved successfully",
    data: result,
  });
});

const createImport = catchAsync(async (req: Request, res: Response) => {
  const result = await DealerService.createImport(
    req.user as RequestUser,
    req.body,
    getCsvFile(req),
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.CREATED,
    message:
      result.validCount === result.totalRows
        ? `All ${result.totalRows} rows are ready to import`
        : `${result.validCount} of ${result.totalRows} rows are ready. Fix the others and upload again, or import the valid rows.`,
    data: result,
  });
});

const getImports = catchAsync(async (req: Request, res: Response) => {
  const result = await DealerService.getImports(
    req.user as RequestUser,
    req.query,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Imports retrieved successfully",
    data: result.data,
    meta: result.meta,
  });
});

const getImportById = catchAsync(async (req: Request, res: Response) => {
  const result = await DealerService.getImportById(
    req.user as RequestUser,
    req.params.id as string,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Import retrieved successfully",
    data: result,
  });
});

const confirmImport = catchAsync(async (req: Request, res: Response) => {
  const result = await DealerService.confirmImport(
    getAuditActor(req),
    req.user as RequestUser,
    req.params.id as string,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: `Importing ${result.validCount} listing(s) as drafts. You will be notified when it finishes.`,
    data: result,
  });
});

// ============================================
// Admin
// ============================================

const getAllDealers = catchAsync(async (req: Request, res: Response) => {
  const result = await DealerService.getAllDealers(req.query);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Dealers retrieved successfully",
    data: result.data,
    meta: result.meta,
  });
});

const updateDealerStatus = catchAsync(async (req: Request, res: Response) => {
  const result = await DealerService.updateDealerStatus(
    getAuditActor(req),
    req.params.id as string,
    req.body,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: result.isActive ? "Storefront restored" : "Storefront suspended",
    data: result,
  });
});

export const DealerController = {
  createMyDealer,
  getMyDealer,
  updateMyDealer,
  getDealers,
  getDealerBySlug,
  getDealerListings,
  getDealerReviews,
  followDealer,
  unfollowDealer,
  getMyFollowing,
  getMyFollowers,
  getMyStaff,
  createStaff,
  updateStaff,
  deleteStaff,
  getMyInventory,
  getImportTemplate,
  getImportColumns,
  createImport,
  getImports,
  getImportById,
  confirmImport,
  getAllDealers,
  updateDealerStatus,
};
