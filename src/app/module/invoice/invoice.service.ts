import httpStatus from "http-status";
import { Prisma } from "../../../generated/prisma/client";
import {
  BillingCycle,
  DealerStaffRole,
  InvoiceItemType,
  InvoicePurpose,
  InvoiceStatus,
  PaymentStatus,
  Role,
} from "../../../generated/prisma/enums";
import { InvoiceWhereInput } from "../../../generated/prisma/models";
import { config } from "../../config";
import {
  isDealerManagerOf,
  resolveActingSellerId,
} from "../../helper/dealerContext";
import { formatPrice } from "../../helper/formatPrice";
import { isUuid } from "../../helper/isUuid";
import { toNumber } from "../../helper/money";
import { queryBuilder } from "../../helper/queryBuilder";
import { formatLocalDate } from "../../helper/timeZone";
import { dashboardLink } from "../../helper/dashboardPath";
import { sendEmail } from "../../utils/sendEmail";
import { IQuery } from "../../interfaces";
import { prisma } from "../../lib/prisma";
import { RequestUser } from "../../middleware/checkAuth";
import { AppError } from "../../utils/AppError";
import { BoostService, throwBoostRule } from "../boost/boost.service";
import { BOOST_TYPE_TEXT } from "../boost/boost.utils";
import { CouponService } from "../coupon/coupon.service";
import { audienceForRole, planPrice } from "../plan/plan.utils";
import {
  SubscriptionService,
  lockBilling,
} from "../subscription/subscription.service";
import {
  SUBSCRIBER_ROLES,
  daysBetween,
  prorationCredit,
} from "../subscription/subscription.utils";
import {
  ICancelInvoicePayload,
  ICreateInvoicePayload,
  IInvoiceLine,
  IPricedInvoice,
  TInvoiceFulfilment,
} from "./invoice.interface";
import {
  INVOICE_ADMIN_ROLES,
  buildInvoiceTotals,
  canCancelInvoice,
  formatInvoiceNumber,
} from "./invoice.utils";

type TDb = Prisma.TransactionClient | typeof prisma;

const HOUR_MS = 60 * 60 * 1000;

// ============================================
// Shapes
// ============================================

export const invoiceInclude = {
  items: { orderBy: { createdAt: "asc" } },
  plan: { select: { id: true, code: true, name: true } },
  listing: { select: { id: true, title: true, slug: true } },
  boostPackage: {
    select: { id: true, name: true, type: true, durationDays: true },
  },
} satisfies Prisma.InvoiceInclude;

type TInvoiceRow = Prisma.InvoiceGetPayload<{
  include: typeof invoiceInclude;
}>;

const toInvoiceItem = (item: TInvoiceRow["items"][number]) => ({
  id: item.id,
  type: item.type,
  description: item.description,
  quantity: item.quantity,
  unitPrice: toNumber(item.unitPrice),
  amount: toNumber(item.amount),
  refId: item.refId,
  metadata: item.metadata,
});

export const toInvoice = (invoice: TInvoiceRow, now = new Date()) => ({
  id: invoice.id,
  invoiceNumber: invoice.invoiceNumber,
  purpose: invoice.purpose,
  status: invoice.status,
  currency: invoice.currency,
  subtotal: toNumber(invoice.subtotal),
  discount: toNumber(invoice.discount),
  tax: toNumber(invoice.tax),
  total: toNumber(invoice.total),
  couponCode: invoice.couponCode,
  billingName: invoice.billingName,
  billingEmail: invoice.billingEmail,
  billingPhone: invoice.billingPhone,
  billingCycle: invoice.billingCycle,
  expiresAt: invoice.expiresAt,
  paidAt: invoice.paidAt,
  cancelledAt: invoice.cancelledAt,
  cancelReason: invoice.cancelReason,
  refundedAt: invoice.refundedAt,
  createdAt: invoice.createdAt,
  updatedAt: invoice.updatedAt,
  canPay:
    invoice.status === InvoiceStatus.ISSUED &&
    invoice.expiresAt.getTime() > now.getTime(),
  canCancel: canCancelInvoice(invoice.status),
  items: invoice.items.map(toInvoiceItem),
  plan: invoice.plan,
  listing: invoice.listing,
  boostPackage: invoice.boostPackage,
});

// ============================================
// Pricing
// ============================================

const monthsText = (cycle: BillingCycle) =>
  cycle === BillingCycle.YEARLY ? "12 months" : "1 month";

const periodText = (start: Date, end: Date) =>
  `${formatLocalDate(start)} – ${formatLocalDate(end)}`;

/*
 * What a purchase costs right now and what it will do. The client only
 * says what it wants; every amount comes from the database.
 */
const priceInvoice = async (
  db: TDb,
  user: RequestUser,
  payload: ICreateInvoicePayload,
  now = new Date(),
): Promise<IPricedInvoice> => {
  if (payload.purpose === "SUBSCRIPTION") {
    if (!SUBSCRIBER_ROLES.includes(user.role)) {
      throw new AppError(
        httpStatus.FORBIDDEN,
        user.role === Role.DEALER_STAFF
          ? "Only the dealer can change the plan"
          : "Plans are for sellers and dealers",
      );
    }

    const plan = await db.plan.findUnique({ where: { id: payload.planId } });

    if (!plan?.isActive || plan.isDefault) {
      throw new AppError(httpStatus.NOT_FOUND, "This plan is not available");
    }

    if (audienceForRole(user.role) !== plan.audience) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        plan.audience === "DEALER"
          ? "This plan is for dealers"
          : "This plan is for private sellers",
      );
    }

    const prices = {
      priceMonthly: toNumber(plan.priceMonthly),
      priceYearly: toNumber(plan.priceYearly),
    };
    const price = planPrice(prices, payload.billingCycle);

    if (price <= 0) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        payload.billingCycle === BillingCycle.YEARLY
          ? "This plan is not sold yearly"
          : "This plan is not sold monthly",
      );
    }

    const change = await SubscriptionService.describePlanChange(db, {
      userId: user.userId,
      plan: { id: plan.id, ...prices },
      cycle: payload.billingCycle,
      now,
    });

    if (!change.result.allowed || !change.period) {
      throw new AppError(
        httpStatus.CONFLICT,
        change.result.allowed
          ? "This plan cannot be bought right now"
          : change.result.reason,
      );
    }

    const lines: IInvoiceLine[] = [
      {
        type: InvoiceItemType.PLAN,
        description: `${plan.name} plan, ${monthsText(payload.billingCycle)} (${periodText(change.period.start, change.period.end)})`,
        quantity: 1,
        unitPrice: price,
        amount: price,
        refId: plan.id,
        metadata: {
          billingCycle: payload.billingCycle,
          kind: change.result.kind,
          startsAt: change.period.start.toISOString(),
          endsAt: change.period.end.toISOString(),
        },
      },
    ];

    let credit = 0;

    if (change.result.kind === "upgrade" && change.current) {
      credit = Math.min(
        price,
        prorationCredit({
          pricePaid: toNumber(change.current.pricePaid),
          periodStart: change.current.currentPeriodStart,
          periodEnd: change.current.currentPeriodEnd,
          now,
        }),
      );

      if (credit > 0) {
        lines.push({
          type: InvoiceItemType.PRORATION_CREDIT,
          description: `Unused time on ${change.current.plan.name} (${daysBetween(now, change.current.currentPeriodEnd)} days)`,
          quantity: 1,
          unitPrice: -credit,
          amount: -credit,
          refId: change.current.id,
          metadata: null,
        });
      }
    }

    return {
      billedUserId: user.userId,
      purpose: "SUBSCRIPTION",
      lines,
      planId: plan.id,
      billingCycle: payload.billingCycle,
      listingId: null,
      boostPackageId: null,
      change: {
        kind: change.result.kind,
        startsAt: change.period.start,
        endsAt: change.period.end,
      },
      boost: null,
      discountBase: price - credit,
    };
  }

  // BOOST: the seller, the dealer, or a dealer manager acting for the dealer
  const sellerId = await resolveActingSellerId(user);

  const boostPackage = await db.boostPackage.findUnique({
    where: { id: payload.boostPackageId },
  });

  if (!boostPackage?.isActive) {
    throw new AppError(
      httpStatus.NOT_FOUND,
      "This boost package is not available",
    );
  }

  const preview = await BoostService.previewBoost(db, {
    listingId: payload.listingId,
    type: boostPackage.type,
    days: boostPackage.durationDays,
    actingSellerId: sellerId,
    now,
  });

  if (!preview.rule.allowed) throwBoostRule(preview.rule);

  const price = toNumber(boostPackage.price);
  const label = BOOST_TYPE_TEXT[boostPackage.type];

  return {
    billedUserId: sellerId,
    purpose: "BOOST",
    lines: [
      {
        type: InvoiceItemType.BOOST,
        description: `${label} boost, ${boostPackage.durationDays} days: "${preview.listing?.title}" (${periodText(preview.window.startsAt, preview.window.endsAt)})`,
        quantity: 1,
        unitPrice: price,
        amount: price,
        refId: boostPackage.id,
        metadata: {
          boostType: boostPackage.type,
          durationDays: boostPackage.durationDays,
          startsAt: preview.window.startsAt.toISOString(),
          endsAt: preview.window.endsAt.toISOString(),
        },
      },
    ],
    planId: null,
    billingCycle: null,
    listingId: payload.listingId,
    boostPackageId: boostPackage.id,
    change: null,
    boost: {
      type: boostPackage.type,
      startsAt: preview.window.startsAt,
      endsAt: preview.window.endsAt,
    },
    discountBase: price,
  };
};

/*
 * POST /coupons/validate — the full price quote with the coupon applied.
 * Nothing is reserved: the coupon is checked again when the invoice is made.
 */
const quoteInvoice = async (
  user: RequestUser,
  payload: ICreateInvoicePayload,
) => {
  const now = new Date();
  const priced = await priceInvoice(prisma, user, payload, now);

  const check = payload.couponCode
    ? await CouponService.checkCoupon(prisma, {
        code: payload.couponCode,
        userId: priced.billedUserId,
        purpose: priced.purpose,
        planId: priced.planId,
        amount: priced.discountBase,
      })
    : null;

  const totals = buildInvoiceTotals({
    lineAmounts: priced.lines.map((line) => line.amount),
    discount: check?.discount ?? 0,
    vatPercent: config.vat_percent,
  });

  return {
    purpose: priced.purpose,
    currency: config.currency,
    items: priced.lines,
    ...totals,
    vatPercent: config.vat_percent,
    change: priced.change,
    boost: priced.boost,
    coupon: payload.couponCode
      ? {
          code: payload.couponCode,
          valid: Boolean(check?.result.allowed),
          reason: check && !check.result.allowed ? check.result.reason : null,
          discount: check?.discount ?? 0,
        }
      : null,
  };
};

// ============================================
// Internal: cancel, fulfil
// ============================================

/*
 * An invoice stops being payable: its coupon use is released and
 * unfinished checkouts are closed on our side.
 */
const cancelInvoiceInTx = async (
  tx: Prisma.TransactionClient,
  invoiceId: string,
  reason: string,
  now = new Date(),
) => {
  const { count } = await tx.invoice.updateMany({
    where: { id: invoiceId, status: InvoiceStatus.ISSUED },
    data: {
      status: InvoiceStatus.CANCELLED,
      cancelledAt: now,
      cancelReason: reason,
    },
  });

  if (count === 0) return false;

  await CouponService.releaseCouponForInvoice(tx, invoiceId);

  await tx.payment.updateMany({
    where: {
      invoiceId,
      status: { in: [PaymentStatus.PENDING, PaymentStatus.PROCESSING] },
    },
    data: { status: PaymentStatus.CANCELLED, failureReason: reason },
  });

  return true;
};

// a checkout that may still be paid at the gateway right now
const hasLivePayment = (db: TDb, invoiceId: string, now: Date) =>
  db.payment
    .count({
      where: {
        invoiceId,
        status: PaymentStatus.PROCESSING,
        createdAt: {
          gt: new Date(
            now.getTime() - config.payment_pending_timeout_minutes * 60 * 1000,
          ),
        },
      },
    })
    .then((count) => count > 0);

/*
 * Paid → deliver what it bought, inside the payment transaction.
 * Returns what to announce after commit, or why admins must review it.
 */
const fulfilPaidInvoiceInTx = async (
  tx: Prisma.TransactionClient,
  invoiceId: string,
  payerUserId: string,
  now = new Date(),
) => {
  const invoice = await tx.invoice.findUniqueOrThrow({
    where: { id: invoiceId },
    include: { items: true },
  });

  if (invoice.purpose === InvoicePurpose.SUBSCRIPTION) {
    const result = await SubscriptionService.fulfilSubscriptionInvoice(
      tx,
      invoice,
      now,
    );

    if (result.subscription && result.fulfilment) {
      await tx.invoice.update({
        where: { id: invoice.id },
        data: {
          subscriptionId: result.subscription.id,
          fulfilment: result.fulfilment as Prisma.InputJsonValue,
        },
      });
    }

    return {
      needsReview: result.needsReview,
      subscription:
        result.ref && result.kind ? { ...result.ref, kind: result.kind } : null,
      boost: null,
    };
  }

  const result = await BoostService.fulfilBoostInvoice(
    tx,
    invoice,
    payerUserId,
    now,
  );

  const fulfilment: TInvoiceFulfilment = {
    kind: "boost",
    boostId: result.boost.id,
  };

  await tx.invoice.update({
    where: { id: invoice.id },
    data: { fulfilment: fulfilment as Prisma.InputJsonValue },
  });

  return {
    needsReview: result.needsReview
      ? "The listing was no longer live when the boost was paid"
      : null,
    subscription: null,
    boost: result.ref,
  };
};

// ============================================
// Access
// ============================================

const isInvoiceAdmin = (user: RequestUser) =>
  INVOICE_ADMIN_ROLES.includes(user.role);

/*
 * The billed account, admins, or a manager of the billed dealer
 * (boost invoices only: plans are the owner's business).
 */
export const canAccessInvoice = async (
  user: RequestUser,
  invoice: { userId: string; purpose: InvoicePurpose },
) => {
  if (isInvoiceAdmin(user) || invoice.userId === user.userId) return true;

  return (
    user.role === Role.DEALER_STAFF &&
    invoice.purpose === InvoicePurpose.BOOST &&
    (await isDealerManagerOf(user.userId, invoice.userId))
  );
};

export const findAccessibleInvoice = async (user: RequestUser, id: string) => {
  const invoice = isUuid(id)
    ? await prisma.invoice.findUnique({
        where: { id },
        include: invoiceInclude,
      })
    : null;

  // 404 rather than 403: invoice ids are not something to probe
  if (!invoice || !(await canAccessInvoice(user, invoice))) {
    throw new AppError(httpStatus.NOT_FOUND, "Invoice not found");
  }

  return invoice;
};

// whose invoices a user lists as "mine"
export const myInvoiceScope = async (
  user: RequestUser,
): Promise<InvoiceWhereInput> => {
  if (user.role !== Role.DEALER_STAFF) return { userId: user.userId };

  const membership = await prisma.dealerStaff.findUnique({
    where: { userId: user.userId },
    select: {
      isActive: true,
      staffRole: true,
      dealer: { select: { ownerId: true } },
    },
  });

  if (
    !membership?.isActive ||
    membership.staffRole !== DealerStaffRole.MANAGER
  ) {
    return { id: { in: [] } };
  }

  return {
    userId: membership.dealer.ownerId,
    purpose: InvoicePurpose.BOOST,
  };
};

// ============================================
// Buyers of plans and boosts
// ============================================

/*
 * POST /invoices — price the purchase, reserve the coupon, issue the invoice.
 * Starting a new checkout for the same thing replaces the older unpaid
 * invoice (unless a payment for it may still be going through).
 */
const createInvoice = async (
  user: RequestUser,
  payload: ICreateInvoicePayload,
) => {
  // friendly errors before taking any lock
  await priceInvoice(prisma, user, payload);

  const invoice = await prisma.$transaction(
    async (tx) => {
      const now = new Date();
      const priced = await priceInvoice(tx, user, payload, now);

      await lockBilling(tx, priced.billedUserId);

      const sameTarget = await tx.invoice.findMany({
        where: {
          userId: priced.billedUserId,
          status: InvoiceStatus.ISSUED,
          ...(priced.purpose === "SUBSCRIPTION"
            ? { purpose: InvoicePurpose.SUBSCRIPTION }
            : { purpose: InvoicePurpose.BOOST, listingId: priced.listingId }),
        },
        select: { id: true },
      });

      for (const old of sameTarget) {
        if (await hasLivePayment(tx, old.id, now)) {
          throw new AppError(
            httpStatus.CONFLICT,
            `A payment for this purchase is still in progress. Finish it, or try again in ${config.payment_pending_timeout_minutes} minutes.`,
          );
        }

        await cancelInvoiceInTx(
          tx,
          old.id,
          "Replaced by a newer checkout",
          now,
        );
      }

      const openCount = await tx.invoice.count({
        where: {
          userId: priced.billedUserId,
          status: InvoiceStatus.ISSUED,
          expiresAt: { gt: now },
        },
      });

      if (openCount >= config.invoice_max_open) {
        throw new AppError(
          httpStatus.CONFLICT,
          `You have ${openCount} unpaid invoices. Pay or cancel one first.`,
        );
      }

      const check = payload.couponCode
        ? await CouponService.checkCoupon(
            tx,
            {
              code: payload.couponCode,
              userId: priced.billedUserId,
              purpose: priced.purpose,
              planId: priced.planId,
              amount: priced.discountBase,
            },
            true,
          )
        : null;

      if (check && !check.result.allowed) {
        throw new AppError(httpStatus.BAD_REQUEST, check.result.reason);
      }

      const totals = buildInvoiceTotals({
        lineAmounts: priced.lines.map((line) => line.amount),
        discount: check?.discount ?? 0,
        vatPercent: config.vat_percent,
      });

      const billedUser = await tx.user.findUniqueOrThrow({
        where: { id: priced.billedUserId },
        select: { name: true, email: true, phone: true },
      });

      // the number is drawn first so invoiceNumber can be written with it
      const [{ nextval }] = await tx.$queryRaw<{ nextval: bigint }[]>`
        SELECT nextval(pg_get_serial_sequence('invoices', 'number')) AS nextval
      `;
      const number = Number(nextval);

      const created = await tx.invoice.create({
        data: {
          number,
          invoiceNumber: formatInvoiceNumber(number, now),
          userId: priced.billedUserId,
          purpose: priced.purpose,
          status: InvoiceStatus.ISSUED,
          currency: config.currency,
          ...totals,
          couponId: check?.coupon?.id ?? null,
          couponCode: check?.coupon?.code ?? null,
          billingName: billedUser.name,
          billingEmail: billedUser.email,
          billingPhone: billedUser.phone,
          planId: priced.planId,
          billingCycle: priced.billingCycle,
          listingId: priced.listingId,
          boostPackageId: priced.boostPackageId,
          expiresAt: new Date(
            now.getTime() + config.invoice_expiry_hours * HOUR_MS,
          ),
          items: {
            create: priced.lines.map((line) => ({
              type: line.type,
              description: line.description,
              quantity: line.quantity,
              unitPrice: line.unitPrice,
              amount: line.amount,
              refId: line.refId,
              metadata: line.metadata ?? Prisma.JsonNull,
            })),
          },
        },
        include: invoiceInclude,
      });

      if (check?.coupon && totals.discount > 0) {
        await CouponService.reserveCoupon(tx, {
          couponId: check.coupon.id,
          userId: priced.billedUserId,
          invoiceId: created.id,
          amount: totals.discount,
        });
      }

      return created;
    },
    { maxWait: 10000, timeout: 15000 },
  );

  return toInvoice(invoice);
};

const getMyInvoices = async (user: RequestUser, query: IQuery) => {
  const { page, limit, skip } = queryBuilder.buildPagination(query, 10);

  const andConditions: InvoiceWhereInput[] = [await myInvoiceScope(user)];

  if (Object.values(InvoiceStatus).includes(query.status)) {
    andConditions.push({ status: query.status as InvoiceStatus });
  }

  if (query.purpose === "SUBSCRIPTION" || query.purpose === "BOOST") {
    andConditions.push({ purpose: query.purpose });
  }

  if (query.searchTerm?.trim()) {
    andConditions.push({
      invoiceNumber: { contains: query.searchTerm.trim(), mode: "insensitive" },
    });
  }

  const where = { AND: andConditions };

  const [invoices, total] = await Promise.all([
    prisma.invoice.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: limit,
      skip,
      include: invoiceInclude,
    }),
    prisma.invoice.count({ where }),
  ]);

  const now = new Date();

  return {
    data: invoices.map((invoice) => toInvoice(invoice, now)),
    meta: queryBuilder.buildMeta(page, limit, total),
  };
};

const paymentSummarySelect = {
  id: true,
  transactionId: true,
  gateway: true,
  method: true,
  status: true,
  amount: true,
  gatewayTransactionId: true,
  failureReason: true,
  paidAt: true,
  refundedAt: true,
  refundAmount: true,
  createdAt: true,
} satisfies Prisma.PaymentSelect;

const getInvoiceById = async (user: RequestUser, id: string) => {
  const invoice = await findAccessibleInvoice(user, id);

  const payments = await prisma.payment.findMany({
    where: { invoiceId: invoice.id },
    orderBy: { createdAt: "desc" },
    select: paymentSummarySelect,
  });

  return {
    ...toInvoice(invoice),
    issuer: { name: config.app_name, currency: config.currency },
    payments: payments.map((payment) => ({
      ...payment,
      amount: toNumber(payment.amount),
      refundAmount:
        payment.refundAmount === null ? null : toNumber(payment.refundAmount),
    })),
    ...(isInvoiceAdmin(user) && {
      fulfilment: invoice.fulfilment,
      userId: invoice.userId,
    }),
  };
};

const cancelMyInvoice = async (
  user: RequestUser,
  id: string,
  payload: ICancelInvoicePayload,
) => {
  const invoice = await findAccessibleInvoice(user, id);

  if (!canCancelInvoice(invoice.status)) {
    throw new AppError(
      httpStatus.CONFLICT,
      "Only unpaid invoices can be cancelled",
    );
  }

  await prisma.$transaction(async (tx) => {
    await lockBilling(tx, invoice.userId);

    if (await hasLivePayment(tx, invoice.id, new Date())) {
      throw new AppError(
        httpStatus.CONFLICT,
        "A payment for this invoice is in progress. Finish it or try again later.",
      );
    }

    const cancelled = await cancelInvoiceInTx(
      tx,
      invoice.id,
      payload.reason || "Cancelled by the customer",
    );

    if (!cancelled) {
      throw new AppError(
        httpStatus.CONFLICT,
        "This invoice was just updated. Refresh and try again.",
      );
    }
  });

  return toInvoice(
    await prisma.invoice.findUniqueOrThrow({
      where: { id: invoice.id },
      include: invoiceInclude,
    }),
  );
};

// ============================================
// Admin
// ============================================

const getAllInvoices = async (query: IQuery) => {
  const { page, limit, skip } = queryBuilder.buildPagination(query, 20);
  const orderBy = queryBuilder.buildSort(
    query,
    ["createdAt", "paidAt", "total", "number"],
    "createdAt",
  );

  const andConditions: InvoiceWhereInput[] = [];

  if (Object.values(InvoiceStatus).includes(query.status)) {
    andConditions.push({ status: query.status as InvoiceStatus });
  }

  if (query.purpose === "SUBSCRIPTION" || query.purpose === "BOOST") {
    andConditions.push({ purpose: query.purpose });
  }

  if (query.userId && isUuid(query.userId)) {
    andConditions.push({ userId: query.userId });
  }

  if (query.couponCode) {
    andConditions.push({ couponCode: String(query.couponCode).toUpperCase() });
  }

  const search = queryBuilder.buildSearch(query.searchTerm, [
    "invoiceNumber",
    "billingName",
    "billingEmail",
    "billingPhone",
  ]);
  if (search) andConditions.push(search as InvoiceWhereInput);

  const where = { AND: andConditions };

  const [invoices, total, sums] = await Promise.all([
    prisma.invoice.findMany({
      where,
      orderBy,
      take: limit,
      skip,
      include: invoiceInclude,
    }),
    prisma.invoice.count({ where }),
    prisma.invoice.aggregate({
      where: { AND: [...andConditions, { status: InvoiceStatus.PAID }] },
      _sum: { total: true },
    }),
  ]);

  const now = new Date();

  return {
    data: invoices.map((invoice) => ({
      ...toInvoice(invoice, now),
      userId: invoice.userId,
    })),
    meta: {
      ...queryBuilder.buildMeta(page, limit, total),
      paidTotal: toNumber(sums._sum.total),
    },
  };
};

// ============================================
// Sweeps (cron)
// ============================================

/*
 * Unpaid invoices past expiresAt are cancelled (coupon released), unless
 * a checkout started in the last PAYMENT_PENDING_TIMEOUT_MINUTES may still land.
 */
const expireInvoices = async (now = new Date()) => {
  const due = await prisma.invoice.findMany({
    where: { status: InvoiceStatus.ISSUED, expiresAt: { lte: now } },
    select: { id: true, userId: true },
    take: 500,
  });

  let expired = 0;

  for (const item of due) {
    const done = await prisma.$transaction(async (tx) => {
      await lockBilling(tx, item.userId);

      if (await hasLivePayment(tx, item.id, now)) return false;

      return cancelInvoiceInTx(tx, item.id, "Not paid in time", now);
    });

    if (done) expired += 1;
  }

  return expired;
};

// ============================================
// Receipt email (notification-email queue, job "invoice-paid")
// ============================================

const METHOD_TEXT: Record<string, string> = {
  MOBILE_WALLET: "mobile wallet",
  CARD: "card",
  INTERNET_BANKING: "internet banking",
  NONE: "a coupon (nothing to pay)",
};

/*
 * A receipt is transactional: it goes to the billing email whatever the
 * notification settings, but only to a verified address.
 */
const sendInvoicePaidEmail = async (invoiceId: string) => {
  const invoice = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    include: {
      items: { orderBy: { createdAt: "asc" } },
      user: {
        select: { name: true, email: true, emailVerified: true, role: true },
      },
      payments: {
        where: { status: PaymentStatus.COMPLETED },
        orderBy: { paidAt: "desc" },
        take: 1,
        select: { transactionId: true, method: true, gateway: true },
      },
    },
  });

  if (!invoice || invoice.status !== InvoiceStatus.PAID) {
    return "skipped: not paid";
  }

  if (!invoice.user.email || !invoice.user.emailVerified) {
    return "skipped: no verified email";
  }

  const payment = invoice.payments[0];
  const discount = toNumber(invoice.discount);
  const tax = toNumber(invoice.tax);

  await sendEmail({
    to: invoice.user.email,
    subject: `Receipt ${invoice.invoiceNumber} from ${config.app_name}`,
    template: "invoice-paid",
    data: {
      name: invoice.user.name,
      invoiceNumber: invoice.invoiceNumber,
      paidAt: formatLocalDate(invoice.paidAt ?? new Date()),
      items: invoice.items.map((item) => ({
        description: item.description,
        amount: formatPrice(toNumber(item.amount)),
      })),
      discount: discount > 0 ? formatPrice(discount) : null,
      couponCode: invoice.couponCode,
      tax: tax > 0 ? formatPrice(tax) : null,
      total: formatPrice(toNumber(invoice.total)),
      method: payment ? (METHOD_TEXT[payment.method] ?? payment.method) : "-",
      transactionId: payment?.transactionId ?? "-",
      ctaUrl: `${config.frontend_url}${dashboardLink(invoice.user.role, `/billing/invoices/${invoice.id}`)}`,
    },
  });

  return "sent";
};

export const InvoiceService = {
  priceInvoice,
  quoteInvoice,
  cancelInvoiceInTx,
  fulfilPaidInvoiceInTx,
  createInvoice,
  getMyInvoices,
  getInvoiceById,
  cancelMyInvoice,
  getAllInvoices,
  expireInvoices,
  sendInvoicePaidEmail,
};
