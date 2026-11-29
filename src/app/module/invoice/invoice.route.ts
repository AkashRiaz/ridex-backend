import { Router } from "express";
import { auth } from "../../middleware/checkAuth";
import { validateRequest } from "../../middleware/validateRequest";
import { InvoiceController } from "./invoice.controller";
import { INVOICE_ADMIN_ROLES, INVOICE_BUYER_ROLES } from "./invoice.utils";
import {
  CancelInvoiceZodSchema,
  CreateInvoiceZodSchema,
} from "./invoice.validation";

const router = Router();

// step 1 of a purchase (step 2: POST /payments/checkout)
router.post(
  "/",
  auth(...INVOICE_BUYER_ROLES),
  validateRequest(CreateInvoiceZodSchema),
  InvoiceController.createInvoice,
);

// the price before buying (proration, coupon, VAT); nothing is reserved
router.post(
  "/quote",
  auth(...INVOICE_BUYER_ROLES),
  validateRequest(CreateInvoiceZodSchema),
  InvoiceController.quoteInvoice,
);

router.get("/", auth(...INVOICE_ADMIN_ROLES), InvoiceController.getAllInvoices);

router.get(
  "/me",
  auth(...INVOICE_BUYER_ROLES),
  InvoiceController.getMyInvoices,
);

// the billed account, a manager (boost invoices) or an admin
router.get(
  "/:id",
  auth(...INVOICE_BUYER_ROLES, ...INVOICE_ADMIN_ROLES),
  InvoiceController.getInvoiceById,
);

router.post(
  "/:id/cancel",
  auth(...INVOICE_BUYER_ROLES),
  validateRequest(CancelInvoiceZodSchema),
  InvoiceController.cancelMyInvoice,
);

export const InvoiceRoutes = router;
