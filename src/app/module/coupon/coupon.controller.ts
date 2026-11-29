import { Request, Response } from "express";
import httpStatus from "http-status";
import { RequestUser } from "../../middleware/checkAuth";
import { getAuditActor } from "../../utils/auditLogger";
import { catchAsync } from "../../utils/catchAsync";
import { sendResponse } from "../../utils/sendResponse";
import { InvoiceService } from "../invoice/invoice.service";
import { CouponService } from "./coupon.service";

// the full price quote for a purchase with the code applied (nothing reserved)
const validateCoupon = catchAsync(async (req: Request, res: Response) => {
  const result = await InvoiceService.quoteInvoice(
    req.user as RequestUser,
    req.body,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: result.coupon?.valid
      ? "Coupon applied"
      : (result.coupon?.reason ?? "Price calculated"),
    data: result,
  });
});

const getAllCoupons = catchAsync(async (req: Request, res: Response) => {
  const result = await CouponService.getAllCoupons(req.query);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Coupons retrieved successfully",
    data: result.data,
    meta: result.meta,
  });
});

const getCouponById = catchAsync(async (req: Request, res: Response) => {
  const result = await CouponService.getCouponById(req.params.id as string);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Coupon retrieved successfully",
    data: result,
  });
});

const getCouponRedemptions = catchAsync(async (req: Request, res: Response) => {
  const result = await CouponService.getCouponRedemptions(
    req.params.id as string,
    req.query,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Coupon uses retrieved successfully",
    data: result.data,
    meta: result.meta,
  });
});

const createCoupon = catchAsync(async (req: Request, res: Response) => {
  const result = await CouponService.createCoupon(getAuditActor(req), req.body);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.CREATED,
    message: "Coupon created successfully",
    data: result,
  });
});

const updateCoupon = catchAsync(async (req: Request, res: Response) => {
  const result = await CouponService.updateCoupon(
    getAuditActor(req),
    req.params.id as string,
    req.body,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Coupon updated successfully",
    data: result,
  });
});

const deleteCoupon = catchAsync(async (req: Request, res: Response) => {
  const result = await CouponService.deleteCoupon(
    getAuditActor(req),
    req.params.id as string,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Coupon deleted successfully",
    data: result,
  });
});

export const CouponController = {
  validateCoupon,
  getAllCoupons,
  getCouponById,
  getCouponRedemptions,
  createCoupon,
  updateCoupon,
  deleteCoupon,
};
