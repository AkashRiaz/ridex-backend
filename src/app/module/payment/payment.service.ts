import httpStatus from "http-status";
import { Prisma } from "../../../generated/prisma/client";
import {
  AuditAction,
  BoostType,
  InvoiceStatus,
  PaymentGateway,
  PaymentMethod,
  PaymentStatus,
  WebhookEventStatus,
} from "../../../generated/prisma/enums";
import { PaymentWhereInput } from "../../../generated/prisma/models";
import { config } from "../../config";
import { appEvents } from "../../events/appEvents";
import { isUuid } from "../../helper/isUuid";
import { isSameAmount, toNumber } from "../../helper/money";
import { queryBuilder } from "../../helper/queryBuilder";
import { IQuery } from "../../interfaces";
import { prisma } from "../../lib/prisma";
import { QUEUE_NAMES, enqueueJob } from "../../lib/queue";
import { redisClient } from "../../lib/redis";
import { RequestUser } from "../../middleware/checkAuth";
import { AppError } from "../../utils/AppError";
import { TAuditActor, createAuditLog } from "../../utils/auditLogger";
import { BoostService } from "../boost/boost.service";
import { CouponService } from "../coupon/coupon.service";
import { TInvoiceFulfilment } from "../invoice/invoice.interface";
import {
  InvoiceService,
  canAccessInvoice,
  myInvoiceScope,
} from "../invoice/invoice.service";
import { invalidateHomeCache } from "../search/search.service";
import { SubscriptionService } from "../subscription/subscription.service";
import { getEnabledAdapters, getPaymentAdapter } from "./adapters";
import {
  ICallbackData,
  IVerifyResult,
  PaymentGatewayError,
} from "./adapters/paymentGateway.interface";
import {
  ICreateCheckoutPayload,
  IInvoicePaidEmailJob,
  IPaymentRef,
  IRefundPaymentPayload,
} from "./payment.interface";
import {
  GATEWAY_SLUGS,
  IDEMPOTENCY_KEY_REGEX,
  OPEN_PAYMENT_STATUSES,
  PAYMENT_ADMIN_ROLES,
  decidePaymentCompletion,
  gatewayCallbackUrl,
  gatewayWebhookUrl,
  generatePaymentTransactionId,
  isSameCheckoutRequest,
  outcomeForStatus,
  paymentRedirectUrl,
  toPaymentStatus,
} from "./payment.utils";

const MINUTE_MS = 60 * 1000;

const CHECKOUT_LOCK_SECONDS = 30;

// ============================================
// Shapes
// ============================================

const paymentInclude = {
  invoice: {
    select: {
      id: true,
      invoiceNumber: true,
      purpose: true,
      status: true,
      total: true,
      userId: true,
    },
  },
} satisfies Prisma.PaymentInclude;

type TPaymentRow = Prisma.PaymentGetPayload<{ include: typeof paymentInclude }>;

const toPayment = (payment: TPaymentRow, admin = false) => ({
  id: payment.id,
  transactionId: payment.transactionId,
  invoiceId: payment.invoiceId,
  amount: toNumber(payment.amount),
  currency: payment.currency,
  gateway: payment.gateway,
  method: payment.method,
  status: payment.status,
  gatewayTransactionId: payment.gatewayTransactionId,
  failureReason: payment.failureReason,
  paidAt: payment.paidAt,
  refundedAt: payment.refundedAt,
  refundAmount:
    payment.refundAmount === null ? null : toNumber(payment.refundAmount),
  refundReason: payment.refundReason,
  createdAt: payment.createdAt,
  updatedAt: payment.updatedAt,
  invoice: {
    id: payment.invoice.id,
    invoiceNumber: payment.invoice.invoiceNumber,
    purpose: payment.invoice.purpose,
    status: payment.invoice.status,
    total: toNumber(payment.invoice.total),
  },
  ...(admin && {
    userId: payment.userId,
    gatewayReference: payment.gatewayReference,
    idempotencyKey: payment.idempotencyKey,
    needsReview: payment.needsReview,
    refundReference: payment.refundReference,
    metadata: payment.metadata,
  }),
});

const toPaymentRef = (payment: TPaymentRow): IPaymentRef => ({
  paymentId: payment.id,
  invoiceId: payment.invoiceId,
  invoiceNumber: payment.invoice.invoiceNumber,
  userId: payment.userId,
  amount: toNumber(payment.amount),
  currency: payment.currency,
  gateway: payment.gateway,
  purpose: payment.invoice.purpose,
});

const findPaymentWithInvoice = (id: string) =>
  prisma.payment.findUnique({ where: { id }, include: paymentInclude });

// what the client needs to continue a checkout
const toCheckout = (payment: TPaymentRow) => ({
  paymentId: payment.id,
  transactionId: payment.transactionId,
  invoiceId: payment.invoiceId,
  gateway: payment.gateway,
  method: payment.method,
  status: payment.status,
  amount: toNumber(payment.amount),
  currency: payment.currency,
  paymentURL:
    payment.status === PaymentStatus.PROCESSING ? payment.checkoutUrl : null,
  redirectURL:
    payment.status === PaymentStatus.PROCESSING
      ? null
      : paymentRedirectUrl(outcomeForStatus(payment.status), {
          invoiceId: payment.invoiceId,
          paymentId: payment.id,
        }),
});

const metadataOf = (value: Prisma.JsonValue | null) =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const asJson = (value: unknown) =>
  JSON.parse(JSON.stringify(value ?? null)) as Prisma.InputJsonValue;

// ============================================
// Completion (idempotent: callbacks, webhooks and sweeps may all arrive)
// ============================================

/*
 * The gateway confirmed the money. In one transaction (one invoice at a time):
 * payment COMPLETED, invoice PAID, coupon redeemed, plan/boost delivered.
 * If the money cannot be applied (duplicate, amount mismatch, invoice gone)
 * the payment is still recorded as COMPLETED and flagged for a refund review.
 */
const completePayment = async (
  paymentId: string,
  verification: IVerifyResult,
) => {
  const result = await prisma.$transaction(
    async (tx) => {
      const first = await tx.payment.findUniqueOrThrow({
        where: { id: paymentId },
        select: { invoiceId: true },
      });

      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`invoice:${first.invoiceId}`}::text))`;

      const payment = await tx.payment.findUniqueOrThrow({
        where: { id: paymentId },
        include: { invoice: true },
      });

      const decision = decidePaymentCompletion({
        paymentId: payment.id,
        paymentStatus: payment.status,
        invoiceStatus: payment.invoice.status,
        invoicePaidPaymentId: payment.invoice.paidPaymentId,
        amountMatches:
          verification.amount === null ||
          isSameAmount(verification.amount, payment.amount),
      });

      if (decision.action === "already") {
        return {
          status: payment.status,
          applied: false,
          review: null,
          fulfil: null,
        };
      }

      const now = new Date();
      const metadata = metadataOf(payment.metadata);
      const paid = {
        status: PaymentStatus.COMPLETED,
        paidAt: verification.paidAt ?? now,
        gatewayTransactionId:
          verification.gatewayTransactionId ?? payment.gatewayTransactionId,
        metadata: asJson({ ...metadata, verification: verification.raw }),
      };

      if (decision.action === "review") {
        await tx.payment.update({
          where: { id: payment.id },
          data: { ...paid, needsReview: true, failureReason: decision.reason },
        });

        return {
          status: PaymentStatus.COMPLETED,
          applied: false,
          review: decision.reason,
          fulfil: null,
        };
      }

      await tx.payment.update({
        where: { id: payment.id },
        data: { ...paid, failureReason: null },
      });

      await tx.invoice.update({
        where: { id: payment.invoiceId },
        data: {
          status: InvoiceStatus.PAID,
          paidAt: paid.paidAt,
          paidPaymentId: payment.id,
        },
      });

      // other open checkouts for this invoice can no longer be used
      await tx.payment.updateMany({
        where: {
          invoiceId: payment.invoiceId,
          id: { not: payment.id },
          status: { in: OPEN_PAYMENT_STATUSES },
        },
        data: {
          status: PaymentStatus.CANCELLED,
          failureReason: "The invoice was paid with another payment",
        },
      });

      await CouponService.redeemCouponForInvoice(tx, payment.invoiceId);

      const startedById =
        typeof metadata.startedById === "string"
          ? metadata.startedById
          : payment.userId;

      const fulfil = await InvoiceService.fulfilPaidInvoiceInTx(
        tx,
        payment.invoiceId,
        startedById,
        now,
      );

      if (fulfil.needsReview) {
        await tx.payment.update({
          where: { id: payment.id },
          data: { needsReview: true, failureReason: fulfil.needsReview },
        });
      }

      await createAuditLog(
        {
          userId: startedById,
          action: AuditAction.PAYMENT,
          entity: "Payment",
          entityId: payment.id,
          newData: {
            status: PaymentStatus.COMPLETED,
            invoiceId: payment.invoiceId,
            amount: toNumber(payment.amount),
            gateway: payment.gateway,
          },
        },
        tx,
      );

      return {
        status: PaymentStatus.COMPLETED,
        applied: true,
        review: fulfil.needsReview,
        fulfil,
      };
    },
    { maxWait: 10000, timeout: 20000 },
  );

  // Side effects AFTER commit
  if (result.applied || result.review) {
    const payment = await findPaymentWithInvoice(paymentId);

    if (payment) {
      const ref = toPaymentRef(payment);

      if (result.applied) {
        appEvents.emit("payment.completed", ref);
        await enqueueJob<IInvoicePaidEmailJob>(
          QUEUE_NAMES.notificationEmail,
          "invoice-paid",
          { invoiceId: payment.invoiceId },
        );
      }

      if (result.review) {
        appEvents.emit("payment.needsReview", {
          ...ref,
          reason: result.review,
        });
      }
    }
  }

  if (result.fulfil?.subscription) {
    appEvents.emit("subscription.activated", result.fulfil.subscription);
  }

  if (result.fulfil?.boost) {
    await BoostService.announceBoost(result.fulfil.boost);
  }

  return result.status;
};

/*
 * Apply what the gateway said. Final failures only move open payments;
 * a "still pending" answer changes nothing.
 */
const applyVerification = async (
  paymentId: string,
  verification: IVerifyResult,
): Promise<PaymentStatus> => {
  if (verification.status === "COMPLETED") {
    return completePayment(paymentId, verification);
  }

  if (verification.status === "PENDING") {
    const payment = await prisma.payment.findUniqueOrThrow({
      where: { id: paymentId },
      select: { status: true },
    });

    return payment.status;
  }

  const status = toPaymentStatus(verification.status);

  const { count } = await prisma.payment.updateMany({
    where: { id: paymentId, status: { in: OPEN_PAYMENT_STATUSES } },
    data: {
      status,
      failureReason:
        verification.failureReason ??
        (status === PaymentStatus.CANCELLED
          ? "Cancelled at the gateway"
          : "The payment did not go through"),
    },
  });

  const payment = await findPaymentWithInvoice(paymentId);

  if (count > 0 && payment) {
    appEvents.emit("payment.failed", {
      ...toPaymentRef(payment),
      status,
      reason: payment.failureReason,
    });
  }

  return payment?.status ?? status;
};

/*
 * Ask the gateway (server-to-server) and apply the answer.
 * A gateway error leaves the payment as it is; the sweep retries later.
 */
const syncPaymentWithGateway = async (
  payment: {
    id: string;
    gateway: PaymentGateway;
    gatewayReference: string | null;
    transactionId: string;
    status: PaymentStatus;
  },
  callback?: ICallbackData,
) => {
  const adapter = getPaymentAdapter(payment.gateway, { requireEnabled: false });

  let verification: IVerifyResult;

  try {
    verification = await adapter.verifyPayment({
      gatewayReference: payment.gatewayReference,
      transactionId: payment.transactionId,
      callback,
    });
  } catch (error) {
    console.error(
      `Payment ${payment.transactionId}: ${adapter.label} verification failed:`,
      error instanceof Error ? error.message : error,
    );

    return payment.status;
  }

  return applyVerification(payment.id, verification);
};

// ============================================
// Checkout
// ============================================

const checkoutLockKey = (invoiceId: string) =>
  `payment-checkout-lock:${invoiceId}`;

// Redis down → no lock; the DB constraints still stop duplicates
const takeCheckoutLock = async (invoiceId: string) => {
  try {
    const taken = await redisClient.set(checkoutLockKey(invoiceId), "1", {
      condition: "NX",
      expiration: { type: "EX", value: CHECKOUT_LOCK_SECONDS },
    });

    return taken === "OK";
  } catch (error) {
    console.error("Checkout lock unavailable:", error);
    return true;
  }
};

const releaseCheckoutLock = async (invoiceId: string) => {
  try {
    await redisClient.del(checkoutLockKey(invoiceId));
  } catch {
    // expires by itself
  }
};

/*
 * POST /payments/checkout (Idempotency-Key header recommended)
 * - same key + same request → the same checkout again
 * - an unfinished checkout on the same gateway is resumed
 * - nothing to pay (100% coupon) → completed at once, no gateway
 */
const createCheckout = async (
  user: RequestUser,
  payload: ICreateCheckoutPayload,
  idempotencyKey?: string,
) => {
  if (
    idempotencyKey !== undefined &&
    !IDEMPOTENCY_KEY_REGEX.test(idempotencyKey)
  ) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Idempotency-Key must be 8-100 characters: letters, digits, - _ : .",
    );
  }

  const invoice = isUuid(payload.invoiceId)
    ? await prisma.invoice.findUnique({
        where: { id: payload.invoiceId },
        include: { items: { take: 1, orderBy: { createdAt: "asc" } } },
      })
    : null;

  if (!invoice || !(await canAccessInvoice(user, invoice))) {
    throw new AppError(httpStatus.NOT_FOUND, "Invoice not found");
  }

  if (idempotencyKey) {
    const existing = await prisma.payment.findUnique({
      where: {
        userId_idempotencyKey: { userId: invoice.userId, idempotencyKey },
      },
      include: paymentInclude,
    });

    if (existing) {
      if (!isSameCheckoutRequest(existing, payload)) {
        throw new AppError(
          httpStatus.UNPROCESSABLE_ENTITY,
          "This Idempotency-Key was already used for a different payment",
        );
      }

      return toCheckout(existing);
    }
  }

  if (invoice.status !== InvoiceStatus.ISSUED) {
    throw new AppError(
      httpStatus.CONFLICT,
      invoice.status === InvoiceStatus.PAID
        ? "This invoice is already paid"
        : "This invoice can no longer be paid",
    );
  }

  const now = new Date();

  if (invoice.expiresAt.getTime() <= now.getTime()) {
    throw new AppError(
      httpStatus.CONFLICT,
      "This invoice has expired. Start the purchase again.",
    );
  }

  const total = toNumber(invoice.total);

  const adapter = total > 0 ? getPaymentAdapter(payload.gateway) : null;

  if (adapter && !adapter.methods.includes(payload.method)) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      `${adapter.label} does not support this payment method`,
    );
  }

  if (!(await takeCheckoutLock(invoice.id))) {
    throw new AppError(
      httpStatus.CONFLICT,
      "A checkout for this invoice is already starting. Try again in a moment.",
    );
  }

  try {
    // resume an unfinished checkout on the same gateway and method
    const resumable = await prisma.payment.findFirst({
      where: {
        invoiceId: invoice.id,
        gateway: payload.gateway,
        method: payload.method,
        status: PaymentStatus.PROCESSING,
        checkoutUrl: { not: null },
        createdAt: {
          gt: new Date(
            now.getTime() - config.payment_pending_timeout_minutes * MINUTE_MS,
          ),
        },
      },
      include: paymentInclude,
      orderBy: { createdAt: "desc" },
    });

    // (also with a new Idempotency-Key: two live sessions could both be paid)
    if (resumable) return toCheckout(resumable);

    // ==========================================
    // Nothing to charge
    // ==========================================

    if (!adapter) {
      const payment = await prisma.payment.create({
        data: {
          transactionId: generatePaymentTransactionId(),
          invoiceId: invoice.id,
          userId: invoice.userId,
          amount: 0,
          currency: invoice.currency,
          gateway: PaymentGateway.INTERNAL,
          method: PaymentMethod.NONE,
          status: PaymentStatus.PROCESSING,
          idempotencyKey: idempotencyKey ?? null,
          metadata: { startedById: user.userId },
        },
      });

      await completePayment(payment.id, {
        status: "COMPLETED",
        amount: "0",
        gatewayTransactionId: null,
        paidAt: now,
        failureReason: null,
        raw: { reason: "Nothing to charge" },
      });

      return toCheckout(
        (await findPaymentWithInvoice(payment.id)) as TPaymentRow,
      );
    }

    // ==========================================
    // Gateway checkout (reference pattern: PENDING → PROCESSING | FAILED)
    // ==========================================

    const payment = await prisma.payment.create({
      data: {
        transactionId: generatePaymentTransactionId(),
        invoiceId: invoice.id,
        userId: invoice.userId,
        amount: invoice.total,
        currency: invoice.currency,
        gateway: adapter.gateway,
        method: payload.method,
        status: PaymentStatus.PENDING,
        idempotencyKey: idempotencyKey ?? null,
        metadata: { startedById: user.userId },
      },
    });

    try {
      const checkout = await adapter.createCheckout({
        payment: {
          id: payment.id,
          transactionId: payment.transactionId,
          amount: total.toFixed(2),
          currency: payment.currency,
        },
        invoice: {
          id: invoice.id,
          invoiceNumber: invoice.invoiceNumber,
          description: invoice.items[0]?.description ?? invoice.invoiceNumber,
        },
        customer: {
          name: invoice.billingName,
          email: invoice.billingEmail,
          phone: invoice.billingPhone,
        },
        method: payload.method,
        callbackUrl: gatewayCallbackUrl(adapter.gateway),
        webhookUrl: gatewayWebhookUrl(adapter.gateway),
      });

      const started = await prisma.payment.update({
        where: { id: payment.id },
        data: {
          status: PaymentStatus.PROCESSING,
          gatewayReference: checkout.gatewayReference,
          checkoutUrl: checkout.checkoutUrl,
          metadata: asJson({
            startedById: user.userId,
            checkout: checkout.raw,
          }),
        },
        include: paymentInclude,
      });

      return toCheckout(started);
    } catch (error) {
      await prisma.payment.update({
        where: { id: payment.id },
        data: {
          status: PaymentStatus.FAILED,
          failureReason:
            error instanceof Error
              ? error.message.slice(0, 300)
              : "Unknown error",
          metadata: asJson({
            startedById: user.userId,
            error:
              error instanceof PaymentGatewayError ? error.raw : String(error),
          }),
        },
      });

      throw new AppError(
        httpStatus.BAD_GATEWAY,
        `Unable to start the ${adapter.label} payment. Try again or choose another method.`,
      );
    }
  } finally {
    await releaseCheckoutLock(invoice.id);
  }
};

// ============================================
// Gateway → us
// ============================================

// own keys only: "/callback/constructor" must not match Object.prototype
const gatewayFromSlug = (slug: string) => {
  const key = slug.toLowerCase();
  return Object.hasOwn(GATEWAY_SLUGS, key) ? GATEWAY_SLUGS[key] : undefined;
};

const findPaymentForCallback = (
  gateway: PaymentGateway,
  callback: ICallbackData,
) => {
  if (callback.gatewayReference) {
    return prisma.payment.findUnique({
      where: {
        gateway_gatewayReference: {
          gateway,
          gatewayReference: callback.gatewayReference,
        },
      },
    });
  }

  if (callback.transactionId) {
    return prisma.payment.findFirst({
      where: { gateway, transactionId: callback.transactionId },
    });
  }

  return Promise.resolve(null);
};

/*
 * GET|POST /payments/callback/:gateway — the customer's browser comes back.
 * Never throws: the customer is always redirected to a result page.
 */
const paymentCallback = async (
  slug: string,
  query: Record<string, unknown>,
  body: Record<string, unknown>,
) => {
  try {
    const gateway = gatewayFromSlug(slug);
    if (!gateway) return paymentRedirectUrl("failed");

    const adapter = getPaymentAdapter(gateway, { requireEnabled: false });
    const callback = adapter.parseCallback({ query, body: body ?? {} });
    const payment = await findPaymentForCallback(gateway, callback);

    if (!payment) return paymentRedirectUrl("failed");

    const status = await syncPaymentWithGateway(payment, callback);

    return paymentRedirectUrl(outcomeForStatus(status), {
      invoiceId: payment.invoiceId,
      paymentId: payment.id,
    });
  } catch (error) {
    console.error("Payment callback failed:", error);
    return paymentRedirectUrl("failed");
  }
};

/*
 * POST /payments/webhooks/:gateway — server-to-server notification.
 * Signature checked, each event stored once (redeliveries are skipped),
 * then the payment is verified with the gateway like a callback.
 */
const paymentWebhook = async (
  slug: string,
  input: {
    headers: Record<string, string | string[] | undefined>;
    body: Record<string, unknown>;
    rawBody?: Buffer;
  },
) => {
  const gateway = gatewayFromSlug(slug);
  const adapter = gateway
    ? getPaymentAdapter(gateway, { requireEnabled: false })
    : null;

  if (!gateway || !adapter?.parseWebhook) {
    throw new AppError(httpStatus.NOT_FOUND, "Unknown payment webhook");
  }

  const parsed = await adapter.parseWebhook({
    headers: input.headers,
    body: input.body ?? {},
    rawBody: input.rawBody,
  });

  if (!parsed.eventId) {
    throw new AppError(httpStatus.BAD_REQUEST, "Webhook event has no ID");
  }

  let event = await prisma.paymentWebhookEvent.findUnique({
    where: { gateway_eventId: { gateway, eventId: parsed.eventId } },
  });

  // a forged (unsigned) event must not claim the ID of the real, signed one
  const replacesForgery =
    event?.status === WebhookEventStatus.IGNORED &&
    !event.signatureValid &&
    parsed.signatureValid;

  if (
    event &&
    !replacesForgery &&
    (event.status === WebhookEventStatus.PROCESSED ||
      event.status === WebhookEventStatus.IGNORED)
  ) {
    return { received: true, duplicate: true, status: event.status };
  }

  if (event && replacesForgery) {
    event = await prisma.paymentWebhookEvent.update({
      where: { id: event.id },
      data: {
        payload: asJson(parsed.payload),
        signatureValid: true,
        status: WebhookEventStatus.RECEIVED,
        error: null,
        processedAt: null,
      },
    });
  }

  if (!event) {
    try {
      event = await prisma.paymentWebhookEvent.create({
        data: {
          gateway,
          eventId: parsed.eventId,
          payload: asJson(parsed.payload),
          signatureValid: parsed.signatureValid,
        },
      });
    } catch (error) {
      // the same event arrived twice at once: the other request handles it
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        return { received: true, duplicate: true, status: "RECEIVED" };
      }

      throw error;
    }
  }

  const finish = (
    status: WebhookEventStatus,
    data: Prisma.PaymentWebhookEventUncheckedUpdateInput = {},
  ) =>
    prisma.paymentWebhookEvent.update({
      where: { id: (event as { id: string }).id },
      data: { status, processedAt: new Date(), ...data },
    });

  if (!parsed.signatureValid) {
    await finish(WebhookEventStatus.IGNORED, { error: "Invalid signature" });
    throw new AppError(httpStatus.UNAUTHORIZED, "Invalid webhook signature");
  }

  const payment = await findPaymentForCallback(gateway, parsed.callback);

  if (!payment) {
    await finish(WebhookEventStatus.IGNORED, { error: "Unknown payment" });
    return { received: true, duplicate: false, status: "IGNORED" };
  }

  try {
    const status = await syncPaymentWithGateway(payment, parsed.callback);

    await finish(WebhookEventStatus.PROCESSED, { paymentId: payment.id });

    return { received: true, duplicate: false, status };
  } catch (error) {
    await finish(WebhookEventStatus.FAILED, {
      paymentId: payment.id,
      error:
        error instanceof Error ? error.message.slice(0, 500) : "Unknown error",
    });

    // non-2xx: the gateway retries later
    throw error;
  }
};

/*
 * POST /payments/mock/:paymentId/complete — the test gateway's "pay" button.
 */
const completeMockPayment = async (
  user: RequestUser,
  paymentId: string,
  outcome: "success" | "failure" | "cancel",
) => {
  const payment = isUuid(paymentId)
    ? await findPaymentWithInvoice(paymentId)
    : null;

  if (
    !payment ||
    payment.gateway !== PaymentGateway.MOCK ||
    !(await canAccessInvoice(user, payment.invoice))
  ) {
    throw new AppError(httpStatus.NOT_FOUND, "Payment not found");
  }

  // only while the test gateway is on (never in production)
  getPaymentAdapter(PaymentGateway.MOCK);

  const status = await syncPaymentWithGateway(payment, {
    gatewayReference: payment.gatewayReference,
    transactionId: payment.transactionId,
    outcome,
  });

  return {
    status,
    redirectURL: paymentRedirectUrl(outcomeForStatus(status), {
      invoiceId: payment.invoiceId,
      paymentId: payment.id,
    }),
  };
};

// ============================================
// History
// ============================================

const parsePaymentFilters = (query: IQuery) => {
  const andConditions: PaymentWhereInput[] = [];

  if (Object.values(PaymentStatus).includes(query.status)) {
    andConditions.push({ status: query.status as PaymentStatus });
  }

  if (Object.values(PaymentGateway).includes(query.gateway)) {
    andConditions.push({ gateway: query.gateway as PaymentGateway });
  }

  if (Object.values(PaymentMethod).includes(query.method)) {
    andConditions.push({ method: query.method as PaymentMethod });
  }

  if (query.invoiceId && isUuid(query.invoiceId)) {
    andConditions.push({ invoiceId: query.invoiceId });
  }

  return andConditions;
};

const PAYMENT_SORT_FIELDS = ["amount", "status", "paidAt", "createdAt"];

const getMyPayments = async (user: RequestUser, query: IQuery) => {
  const { page, limit, skip } = queryBuilder.buildPagination(query, 10);
  const orderBy = queryBuilder.buildSort(query, PAYMENT_SORT_FIELDS);

  const andConditions: PaymentWhereInput[] = [
    { invoice: await myInvoiceScope(user) },
    // INTERNAL zero-amount payments are bookkeeping, not money
    { gateway: { not: PaymentGateway.INTERNAL } },
    ...parsePaymentFilters(query),
  ];

  const search = queryBuilder.buildSearch(query.searchTerm, [
    "transactionId",
    "gatewayTransactionId",
    "invoice.invoiceNumber",
  ]);
  if (search) andConditions.push(search as PaymentWhereInput);

  const where = { AND: andConditions };

  const [payments, total] = await Promise.all([
    prisma.payment.findMany({
      where,
      orderBy,
      take: limit,
      skip,
      include: paymentInclude,
    }),
    prisma.payment.count({ where }),
  ]);

  return {
    data: payments.map((payment) => toPayment(payment)),
    meta: queryBuilder.buildMeta(page, limit, total),
  };
};

const getAllPayments = async (query: IQuery) => {
  const { page, limit, skip } = queryBuilder.buildPagination(query, 20);
  const orderBy = queryBuilder.buildSort(query, PAYMENT_SORT_FIELDS);

  const andConditions = parsePaymentFilters(query);

  if (query.needsReview === "true") andConditions.push({ needsReview: true });

  if (query.userId && isUuid(query.userId)) {
    andConditions.push({ userId: query.userId });
  }

  const search = queryBuilder.buildSearch(query.searchTerm, [
    "transactionId",
    "gatewayReference",
    "gatewayTransactionId",
    "invoice.invoiceNumber",
    "user.name",
    "user.email",
  ]);
  if (search) andConditions.push(search as PaymentWhereInput);

  const where = { AND: andConditions };

  const [payments, total, collected] = await Promise.all([
    prisma.payment.findMany({
      where,
      orderBy,
      take: limit,
      skip,
      include: {
        ...paymentInclude,
        user: { select: { id: true, name: true, email: true, phone: true } },
      },
    }),
    prisma.payment.count({ where }),
    prisma.payment.aggregate({
      where: { AND: [...andConditions, { status: PaymentStatus.COMPLETED }] },
      _sum: { amount: true },
    }),
  ]);

  return {
    data: payments.map((payment) => ({
      ...toPayment(payment, true),
      user: payment.user,
    })),
    meta: {
      ...queryBuilder.buildMeta(page, limit, total),
      collectedTotal: toNumber(collected._sum.amount),
    },
  };
};

const getPaymentById = async (user: RequestUser, id: string) => {
  const payment = isUuid(id) ? await findPaymentWithInvoice(id) : null;

  if (!payment || !(await canAccessInvoice(user, payment.invoice))) {
    throw new AppError(httpStatus.NOT_FOUND, "Payment not found");
  }

  return toPayment(payment, PAYMENT_ADMIN_ROLES.includes(user.role));
};

const getPaymentGateways = () => ({
  currency: config.currency,
  gateways: getEnabledAdapters().map((adapter) => ({
    gateway: adapter.gateway,
    label: adapter.label,
    methods: adapter.methods,
  })),
});

// ============================================
// Refunds (super admin)
// ============================================

/*
 * Full refund through the gateway. With revokeBenefits the purchase is
 * undone too (plan period taken back, boost cancelled). A duplicate or
 * review payment is refunded without touching the invoice it didn't pay.
 */
const refundPayment = async (
  actor: TAuditActor,
  id: string,
  payload: IRefundPaymentPayload,
) => {
  const found = isUuid(id) ? await findPaymentWithInvoice(id) : null;

  if (!found) {
    throw new AppError(httpStatus.NOT_FOUND, "Payment not found");
  }

  if (found.gateway === PaymentGateway.INTERNAL) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Nothing was charged for this payment. Cancel the plan or boost instead.",
    );
  }

  const adapter = getPaymentAdapter(found.gateway, { requireEnabled: false });

  if (!adapter.refund) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      `${adapter.label} refunds are not supported. Refund it in the gateway's dashboard.`,
    );
  }

  const refund = adapter.refund;

  const result = await prisma.$transaction(
    async (tx) => {
      // one refund attempt per payment at a time
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`payment-refund:${id}`}::text))`;

      const payment = await tx.payment.findUniqueOrThrow({
        where: { id },
        include: { invoice: true },
      });

      if (payment.status !== PaymentStatus.COMPLETED) {
        throw new AppError(
          httpStatus.CONFLICT,
          payment.status === PaymentStatus.REFUNDED
            ? "This payment was already refunded"
            : "Only completed payments can be refunded",
        );
      }

      const amount = toNumber(payment.amount).toFixed(2);

      let refunded: Awaited<ReturnType<typeof refund>>;

      try {
        refunded = await refund({
          gatewayReference: payment.gatewayReference,
          gatewayTransactionId: payment.gatewayTransactionId,
          transactionId: payment.transactionId,
          amount,
          reason: payload.reason,
        });
      } catch (error) {
        throw new AppError(
          httpStatus.BAD_GATEWAY,
          `Refund failed: ${error instanceof Error ? error.message : "gateway error"}`,
        );
      }

      const now = new Date();

      await tx.payment.update({
        where: { id },
        data: {
          status: PaymentStatus.REFUNDED,
          refundedAt: now,
          refundAmount: payment.amount,
          refundReference: refunded.refundReference,
          refundReason: payload.reason,
          needsReview: false,
          metadata: asJson({
            ...metadataOf(payment.metadata),
            refund: refunded.raw,
          }),
        },
      });

      const paidTheInvoice = payment.invoice.paidPaymentId === payment.id;
      let revokedBoostType: BoostType | null = null;
      let revoked = false;

      if (paidTheInvoice) {
        await tx.invoice.update({
          where: { id: payment.invoiceId },
          data: { status: InvoiceStatus.REFUNDED, refundedAt: now },
        });

        const fulfilment = payment.invoice
          .fulfilment as TInvoiceFulfilment | null;

        if (payload.revokeBenefits && fulfilment) {
          const reason = `Refunded: ${payload.reason}`;

          if (fulfilment.kind === "boost") {
            const boost = await BoostService.cancelBoostInTx(
              tx,
              fulfilment.boostId,
              reason,
              now,
            );
            revokedBoostType = boost?.type ?? null;
          } else {
            await SubscriptionService.revokeSubscriptionFulfilment(
              tx,
              fulfilment,
              reason,
              now,
            );
          }

          revoked = true;
        }
      }

      await createAuditLog(
        {
          ...actor,
          action: AuditAction.REFUND,
          entity: "Payment",
          entityId: id,
          oldData: { status: payment.status },
          newData: {
            status: PaymentStatus.REFUNDED,
            amount: toNumber(payment.amount),
            reason: payload.reason,
            revoked,
            refundReference: refunded.refundReference,
          },
        },
        tx,
      );

      return { revoked, revokedBoostType };
    },
    // the gateway call runs inside the lock
    { maxWait: 10000, timeout: 30000 },
  );

  const payment = (await findPaymentWithInvoice(id)) as TPaymentRow;

  // Side effects AFTER commit
  appEvents.emit("payment.refunded", {
    ...toPaymentRef(payment),
    refundAmount: toNumber(payment.refundAmount),
    revoked: result.revoked,
    reason: payload.reason,
  });

  if (result.revokedBoostType === BoostType.FEATURED) {
    await invalidateHomeCache();
  }

  return toPayment(payment, true);
};

// ============================================
// Sweeps (cron)
// ============================================

const GIVE_UP_AFTER_MS = 24 * 60 * MINUTE_MS;

/*
 * Checkouts the customer never came back from: ask the gateway.
 * - PENDING with no checkout (crashed before the gateway answered) → FAILED
 * - PROCESSING older than PAYMENT_PENDING_TIMEOUT_MINUTES → verify
 * - still not final after 24h → FAILED
 */
const reconcilePayments = async (now = new Date()) => {
  const timeout = config.payment_pending_timeout_minutes * MINUTE_MS;

  const abandoned = await prisma.payment.updateMany({
    where: {
      status: PaymentStatus.PENDING,
      gatewayReference: null,
      createdAt: { lt: new Date(now.getTime() - 15 * MINUTE_MS) },
    },
    data: {
      status: PaymentStatus.FAILED,
      failureReason: "The checkout was not started",
    },
  });

  const stale = await prisma.payment.findMany({
    where: {
      status: PaymentStatus.PROCESSING,
      gateway: { not: PaymentGateway.INTERNAL },
      createdAt: { lt: new Date(now.getTime() - timeout) },
    },
    orderBy: { createdAt: "asc" },
    take: 50,
  });

  let settled = 0;

  for (const payment of stale) {
    const status = await syncPaymentWithGateway(payment);

    if (status !== PaymentStatus.PROCESSING) {
      settled += 1;
      continue;
    }

    if (payment.createdAt.getTime() < now.getTime() - GIVE_UP_AFTER_MS) {
      const { count } = await prisma.payment.updateMany({
        where: { id: payment.id, status: PaymentStatus.PROCESSING },
        data: {
          status: PaymentStatus.FAILED,
          failureReason: "The checkout timed out",
        },
      });

      settled += count;
    }
  }

  return { abandoned: abandoned.count, checked: stale.length, settled };
};

// ============================================
// Dashboard
// ============================================

const sumCollected = async (since: Date) => {
  const [collected, refunded] = await Promise.all([
    prisma.payment.aggregate({
      where: {
        status: { in: [PaymentStatus.COMPLETED, PaymentStatus.REFUNDED] },
        paidAt: { gte: since },
        gateway: { not: PaymentGateway.INTERNAL },
      },
      _sum: { amount: true },
      _count: { _all: true },
    }),
    prisma.payment.aggregate({
      where: { status: PaymentStatus.REFUNDED, refundedAt: { gte: since } },
      _sum: { refundAmount: true },
    }),
  ]);

  return {
    collected: toNumber(collected._sum.amount),
    payments: collected._count._all,
    refunded: toNumber(refunded._sum.refundAmount),
  };
};

export const PaymentService = {
  createCheckout,
  paymentCallback,
  paymentWebhook,
  completeMockPayment,
  getMyPayments,
  getAllPayments,
  getPaymentById,
  getPaymentGateways,
  refundPayment,
  reconcilePayments,
  sumCollected,
};
