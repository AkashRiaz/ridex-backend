import { Router } from "express";
import { auth } from "../../middleware/checkAuth";
import { validateRequest } from "../../middleware/validateRequest";
import { INVOICE_BUYER_ROLES } from "../invoice/invoice.utils";
import { PaymentController } from "./payment.controller";
import { PAYMENT_ADMIN_ROLES, PAYMENT_REFUND_ROLES } from "./payment.utils";
import {
  CreateCheckoutZodSchema,
  MockCompleteZodSchema,
  RefundPaymentZodSchema,
} from "./payment.validation";

const router = Router();

// send an Idempotency-Key header: retries return the same checkout
router.post(
  "/checkout",
  auth(...INVOICE_BUYER_ROLES),
  validateRequest(CreateCheckoutZodSchema),
  PaymentController.createCheckout,
);

// enabled gateways and their methods (checkout page)
router.get("/gateways", PaymentController.getPaymentGateways);

// bKash callback at the reference path (BKASH_CALLBACK_URL/payments/bkash/callback)
router.get("/bkash/callback", PaymentController.bkashPaymentCallback);

// the customer's browser returns here (bKash: GET, SSLCommerz: POST form)
router.get("/callback/:gateway", PaymentController.paymentCallback);

router.post("/callback/:gateway", PaymentController.paymentCallback);

// server-to-server notifications (signature checked in the adapter)
router.post("/webhooks/:gateway", PaymentController.paymentWebhook);

// test gateway only (PAYMENT_GATEWAYS=mock, never in production)
router.post(
  "/mock/:paymentId/complete",
  auth(...INVOICE_BUYER_ROLES),
  validateRequest(MockCompleteZodSchema),
  PaymentController.completeMockPayment,
);

router.get(
  "/my-payments",
  auth(...INVOICE_BUYER_ROLES),
  PaymentController.getMyPayments,
);

router.get(
  "/all-payments",
  auth(...PAYMENT_ADMIN_ROLES),
  PaymentController.getAllPayments,
);

router.get(
  "/:id",
  auth(...INVOICE_BUYER_ROLES, ...PAYMENT_ADMIN_ROLES),
  PaymentController.getPaymentById,
);

router.post(
  "/:id/refund",
  auth(...PAYMENT_REFUND_ROLES),
  validateRequest(RefundPaymentZodSchema),
  PaymentController.refundPayment,
);

export const PaymentRoutes = router;
