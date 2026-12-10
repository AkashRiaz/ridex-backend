import { Request, Response } from "express";
import httpStatus from "http-status";
import { RequestUser } from "../../middleware/checkAuth";
import { getAuditActor } from "../../utils/auditLogger";
import { catchAsync } from "../../utils/catchAsync";
import { sendResponse } from "../../utils/sendResponse";
import { PaymentService } from "./payment.service";

const createCheckout = catchAsync(async (req: Request, res: Response) => {
  const result = await PaymentService.createCheckout(
    req.user as RequestUser,
    req.body,
    req.get("Idempotency-Key")?.trim() || undefined,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.CREATED,
    message: result.paymentURL
      ? "Checkout started. Continue to the payment page."
      : "Payment completed",
    data: result,
  });
});

const getPaymentGateways = catchAsync(async (_req: Request, res: Response) => {
  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Payment methods retrieved successfully",
    data: PaymentService.getPaymentGateways(),
  });
});

// same as the reference bkashPaymentCallback: the browser is redirected
const paymentCallback = catchAsync(async (req: Request, res: Response) => {
  const redirectURL = await PaymentService.paymentCallback(
    req.params.gateway as string,
    req.query,
    req.body ?? {},
  );

  return res.redirect(redirectURL);
});

// the reference route name and path: GET /payments/bkash/callback?paymentID=&status=
const bkashPaymentCallback = catchAsync(async (req: Request, res: Response) => {
  const redirectURL = await PaymentService.paymentCallback(
    "bkash",
    req.query,
    {},
  );

  return res.redirect(redirectURL);
});

const paymentWebhook = catchAsync(async (req: Request, res: Response) => {
  const result = await PaymentService.paymentWebhook(
    req.params.gateway as string,
    {
      headers: req.headers,
      body: req.body ?? {},
      rawBody: req.rawBody,
    },
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Webhook received",
    data: result,
  });
});

const completeMockPayment = catchAsync(async (req: Request, res: Response) => {
  const result = await PaymentService.completeMockPayment(
    req.user as RequestUser,
    req.params.paymentId as string,
    req.body.outcome,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Test payment finished",
    data: result,
  });
});

const getMyPayments = catchAsync(async (req: Request, res: Response) => {
  const result = await PaymentService.getMyPayments(
    req.user as RequestUser,
    req.query,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "My payments retrieved successfully",
    data: result.data,
    meta: result.meta,
  });
});

const getAllPayments = catchAsync(async (req: Request, res: Response) => {
  const result = await PaymentService.getAllPayments(req.query);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Payments retrieved successfully",
    data: result.data,
    meta: result.meta,
  });
});

const getPaymentById = catchAsync(async (req: Request, res: Response) => {
  const result = await PaymentService.getPaymentById(
    req.user as RequestUser,
    req.params.id as string,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Payment retrieved successfully",
    data: result,
  });
});

const refundPayment = catchAsync(async (req: Request, res: Response) => {
  const result = await PaymentService.refundPayment(
    getAuditActor(req),
    req.params.id as string,
    req.body,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Payment refunded",
    data: result,
  });
});

export const PaymentController = {
  createCheckout,
  getPaymentGateways,
  paymentCallback,
  bkashPaymentCallback,
  paymentWebhook,
  completeMockPayment,
  getMyPayments,
  getAllPayments,
  getPaymentById,
  refundPayment,
};
