import crypto from "node:crypto";
import {
  InvoiceStatus,
  PaymentGateway,
  PaymentStatus,
  Role,
} from "../../../generated/prisma/enums";
import { config } from "../../config";

// ============================================
// Constants
// ============================================

export const PAYMENT_ADMIN_ROLES: Role[] = [Role.SUPER_ADMIN, Role.ADMIN];

// money leaves the business: super admin only
export const PAYMENT_REFUND_ROLES: Role[] = [Role.SUPER_ADMIN];

export const IDEMPOTENCY_KEY_REGEX = /^[A-Za-z0-9_\-:.]{8,100}$/;

// URL segment → gateway (/payments/callback/:gateway, /payments/webhooks/:gateway)
export const GATEWAY_SLUGS: Record<string, PaymentGateway> = {
  bkash: PaymentGateway.BKASH,
  sslcommerz: PaymentGateway.SSLCOMMERZ,
  mock: PaymentGateway.MOCK,
};

export const gatewaySlug = (gateway: PaymentGateway) => gateway.toLowerCase();

// statuses a gateway can still move forward
export const OPEN_PAYMENT_STATUSES: PaymentStatus[] = [
  PaymentStatus.PENDING,
  PaymentStatus.PROCESSING,
];

// ============================================
// Ids and dates (from the reference payment.utils)
// ============================================

export const generatePaymentTransactionId = (): string => {
  const timestamp = Date.now();
  const random = crypto.randomInt(1000, 10000);
  return `PAY-${timestamp}-${random}`;
};

export const parseBkashPaymentDate = (dateString?: string): Date => {
  if (!dateString) {
    return new Date();
  }

  // bKash sometimes returns:
  // 2026-09-05T17:49:14:517 GMT+0600
  //
  // JavaScript expects:
  // 2026-09-05T17:49:14.517+06:00
  //
  // (the reference only fixed the milliseconds; V8 cannot parse the
  // " GMT+0600" suffix either and fell back to "now")

  const normalizedDate = dateString
    .trim()
    .replace(/(\d{2}:\d{2}:\d{2}):(\d{3})/, "$1.$2")
    .replace(/\s*GMT([+-]\d{2})(\d{2})$/, "$1:$2");

  const parsedDate = new Date(normalizedDate);

  if (Number.isNaN(parsedDate.getTime())) {
    return new Date();
  }

  return parsedDate;
};

// ============================================
// Gateway statuses (pure, unit-tested)
// ============================================

export type TGatewayStatus = "COMPLETED" | "PENDING" | "FAILED" | "CANCELLED";

export const mapBkashStatus = (transactionStatus?: string): TGatewayStatus => {
  switch ((transactionStatus ?? "").toLowerCase()) {
    case "completed":
      return "COMPLETED";
    case "cancelled":
      return "CANCELLED";
    case "failed":
    case "expired":
    case "declined":
      return "FAILED";
    default:
      // Initiated, Authorized, unknown: not final yet
      return "PENDING";
  }
};

export const mapSslcommerzStatus = (status?: string): TGatewayStatus => {
  switch ((status ?? "").toUpperCase()) {
    case "VALID":
    case "VALIDATED":
      return "COMPLETED";
    case "CANCELLED":
      return "CANCELLED";
    case "FAILED":
    case "EXPIRED":
    case "INVALID_TRANSACTION":
      return "FAILED";
    default:
      // PENDING, UNATTEMPTED, unknown
      return "PENDING";
  }
};

export const toPaymentStatus = (status: TGatewayStatus): PaymentStatus =>
  ({
    COMPLETED: PaymentStatus.COMPLETED,
    PENDING: PaymentStatus.PROCESSING,
    FAILED: PaymentStatus.FAILED,
    CANCELLED: PaymentStatus.CANCELLED,
  })[status];

// ============================================
// Signatures (pure, unit-tested)
// ============================================

const md5 = (value: string) =>
  crypto.createHash("md5").update(value).digest("hex");

const safeEqual = (a: string, b: string) => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);

  return left.length === right.length && crypto.timingSafeEqual(left, right);
};

/*
 * SSLCommerz IPN / redirect POST: md5 over the fields named in verify_key
 * plus md5(store password), sorted by key, joined as key=value&...
 */
export const verifySslcommerzSignature = (
  body: Record<string, unknown>,
  storePassword: string,
) => {
  const verifySign =
    typeof body.verify_sign === "string" ? body.verify_sign : "";
  const verifyKey = typeof body.verify_key === "string" ? body.verify_key : "";

  if (!verifySign || !verifyKey || !storePassword) return false;

  const fields: Record<string, string> = {};

  for (const key of verifyKey.split(",")) {
    const name = key.trim();
    if (!name) continue;
    fields[name] = body[name] === undefined ? "" : String(body[name]);
  }

  fields.store_passwd = md5(storePassword);

  const hashString = Object.keys(fields)
    .sort()
    .map((key) => `${key}=${fields[key]}`)
    .join("&");

  return safeEqual(md5(hashString), verifySign.toLowerCase());
};

// mock gateway webhooks: HMAC-SHA256 of the raw body (header x-mock-signature)
export const signMockWebhook = (rawBody: string | Buffer, secret: string) =>
  crypto.createHmac("sha256", secret).update(rawBody).digest("hex");

export const verifyMockSignature = (
  rawBody: string | Buffer | undefined,
  signature: string | undefined,
  secret: string,
) =>
  Boolean(rawBody && signature) &&
  safeEqual(signMockWebhook(rawBody as Buffer, secret), String(signature));

// ============================================
// Completion (pure, unit-tested)
// ============================================

export type TCompletionDecision =
  | { action: "already" }
  | { action: "apply" }
  // the money is real but cannot be applied: keep it COMPLETED, flag for a refund review
  | { action: "review"; reason: string };

/*
 * The gateway says the money moved. What do we do with this payment?
 * - already applied (or refunded) → nothing (repeat callbacks and webhooks)
 * - amount differs from what we asked → review
 * - invoice paid by another payment, or cancelled meanwhile → review
 * - otherwise → apply (invoice PAID + fulfilment)
 * A payment we cancelled locally (replaced checkout) still counts if paid.
 */
export const decidePaymentCompletion = (input: {
  paymentId: string;
  paymentStatus: PaymentStatus;
  invoiceStatus: InvoiceStatus;
  invoicePaidPaymentId: string | null;
  amountMatches: boolean;
}): TCompletionDecision => {
  if (
    input.paymentStatus === PaymentStatus.COMPLETED ||
    input.paymentStatus === PaymentStatus.REFUNDED
  ) {
    return { action: "already" };
  }

  if (!input.amountMatches) {
    return {
      action: "review",
      reason: "The amount paid at the gateway does not match the invoice",
    };
  }

  if (input.invoiceStatus === InvoiceStatus.PAID) {
    return input.invoicePaidPaymentId === input.paymentId
      ? { action: "already" }
      : {
          action: "review",
          reason: "Duplicate payment: the invoice was already paid",
        };
  }

  if (input.invoiceStatus !== InvoiceStatus.ISSUED) {
    return {
      action: "review",
      reason: `The invoice was ${input.invoiceStatus.toLowerCase()} before the payment arrived`,
    };
  }

  return { action: "apply" };
};

/*
 * Same Idempotency-Key, same request → same checkout.
 * Same key, different request → 422 (the client reused a key by mistake).
 */
export const isSameCheckoutRequest = (
  existing: { invoiceId: string; gateway: PaymentGateway; method: string },
  request: { invoiceId: string; gateway: PaymentGateway; method: string },
) =>
  existing.invoiceId === request.invoiceId &&
  existing.gateway === request.gateway &&
  existing.method === request.method;

// ============================================
// Redirects (frontend /payment/<outcome>)
// ============================================

export type TPaymentOutcome = "success" | "failed" | "cancel" | "pending";

export const outcomeForStatus = (status: PaymentStatus): TPaymentOutcome => {
  if (status === PaymentStatus.COMPLETED) return "success";
  if (status === PaymentStatus.CANCELLED) return "cancel";
  if (status === PaymentStatus.FAILED) return "failed";
  return "pending";
};

export const paymentRedirectUrl = (
  outcome: TPaymentOutcome,
  params: { invoiceId?: string | null; paymentId?: string | null } = {},
) => {
  const query = new URLSearchParams();

  if (params.invoiceId) query.set("invoiceId", params.invoiceId);
  if (params.paymentId) query.set("paymentId", params.paymentId);

  const suffix = query.toString();

  return `${config.frontend_url}/payment/${outcome}${suffix ? `?${suffix}` : ""}`;
};

// where a gateway sends the customer back (BACKEND_URL/api/v1/payments/callback/<gateway>)
// bKash keeps the reference's path under BKASH_CALLBACK_URL (the URL registered with bKash)
export const gatewayCallbackUrl = (gateway: PaymentGateway) =>
  gateway === PaymentGateway.BKASH
    ? `${config.bkash_callback_url}/payments/bkash/callback`
    : `${config.backend_url}/api/v1/payments/callback/${gatewaySlug(gateway)}`;

export const gatewayWebhookUrl = (gateway: PaymentGateway) =>
  `${config.backend_url}/api/v1/payments/webhooks/${gatewaySlug(gateway)}`;
