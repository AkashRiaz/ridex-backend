import httpStatus from "http-status";
import { Prisma } from "../../../generated/prisma/client";
import {
  AuditAction,
  CouponRedemptionStatus,
  CouponScope,
  CouponSource,
} from "../../../generated/prisma/enums";
import {
  CouponRedemptionWhereInput,
  CouponWhereInput,
} from "../../../generated/prisma/models";
import { formatPrice } from "../../helper/formatPrice";
import { isUuid } from "../../helper/isUuid";
import { toNumber } from "../../helper/money";
import { queryBuilder } from "../../helper/queryBuilder";
import { IQuery } from "../../interfaces";
import { prisma } from "../../lib/prisma";
import { AppError } from "../../utils/AppError";
import {
  TAuditActor,
  buildAuditDiff,
  createAuditLog,
} from "../../utils/auditLogger";
import {
  ICouponCheckInput,
  ICreateCouponPayload,
  IUpdateCouponPayload,
} from "./coupon.interface";
import {
  TCouponRule,
  TCouponRuleResult,
  calculateCouponDiscount,
  evaluateCouponUse,
  normalizeCouponCode,
} from "./coupon.utils";

type TDb = Prisma.TransactionClient | typeof prisma;

// ============================================
// Shapes
// ============================================

type TCouponRow = Prisma.CouponGetPayload<object>;

export const toCoupon = (coupon: TCouponRow) => ({
  id: coupon.id,
  code: coupon.code,
  description: coupon.description,
  discountType: coupon.discountType,
  value: toNumber(coupon.value),
  maxDiscount:
    coupon.maxDiscount === null ? null : toNumber(coupon.maxDiscount),
  minAmount: coupon.minAmount === null ? null : toNumber(coupon.minAmount),
  appliesTo: coupon.appliesTo,
  planIds: coupon.planIds,
  startsAt: coupon.startsAt,
  endsAt: coupon.endsAt,
  maxRedemptions: coupon.maxRedemptions,
  perUserLimit: coupon.perUserLimit,
  redemptionsCount: coupon.redemptionsCount,
  isActive: coupon.isActive,
  source: coupon.source,
  ownerUserId: coupon.ownerUserId,
  createdAt: coupon.createdAt,
  updatedAt: coupon.updatedAt,
});

const toRule = (coupon: TCouponRow): TCouponRule => ({
  isActive: coupon.isActive,
  startsAt: coupon.startsAt,
  endsAt: coupon.endsAt,
  maxRedemptions: coupon.maxRedemptions,
  redemptionsCount: coupon.redemptionsCount,
  perUserLimit: coupon.perUserLimit,
  appliesTo: coupon.appliesTo,
  planIds: coupon.planIds,
  minAmount: coupon.minAmount === null ? null : toNumber(coupon.minAmount),
  ownerUserId: coupon.ownerUserId,
});

const findCouponOrThrow = async (id: string) => {
  const coupon = isUuid(id)
    ? await prisma.coupon.findUnique({ where: { id } })
    : null;

  if (!coupon) {
    throw new AppError(httpStatus.NOT_FOUND, "Coupon not found");
  }

  return coupon;
};

const assertPlansExist = async (planIds: string[] | undefined) => {
  if (!planIds?.length) return;

  const count = await prisma.plan.count({ where: { id: { in: planIds } } });

  if (count !== new Set(planIds).size) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Some of the plans do not exist",
    );
  }
};

// ============================================
// Used while pricing an invoice
// ============================================

const countUserUses = (db: TDb, couponId: string, userId: string) =>
  db.couponRedemption.count({
    where: {
      couponId,
      userId,
      status: {
        in: [CouponRedemptionStatus.RESERVED, CouponRedemptionStatus.REDEEMED],
      },
    },
  });

/*
 * Checks a code for one purchase and works out the discount.
 * With `lock` (inside the invoice transaction) the coupon row is locked
 * first, so two invoices cannot both take the last use.
 */
const checkCoupon = async (
  db: TDb,
  input: ICouponCheckInput,
  lock = false,
): Promise<
  | {
      result: Extract<TCouponRuleResult, { allowed: true }>;
      coupon: TCouponRow;
      discount: number;
    }
  | {
      result: Extract<TCouponRuleResult, { allowed: false }>;
      coupon: null;
      discount: 0;
    }
> => {
  const code = normalizeCouponCode(input.code);
  let coupon = await db.coupon.findUnique({ where: { code } });

  if (coupon && lock) {
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`coupon:${coupon.id}`}::text))`;
    // re-read after the lock: redemptionsCount may have changed
    coupon = await db.coupon.findUnique({ where: { id: coupon.id } });
  }

  const userRedemptionCount = coupon
    ? await countUserUses(db, coupon.id, input.userId)
    : 0;

  const result = evaluateCouponUse({
    coupon: coupon ? toRule(coupon) : null,
    userId: input.userId,
    purpose: input.purpose,
    planId: input.planId,
    amount: input.amount,
    userRedemptionCount,
    now: new Date(),
    formatAmount: formatPrice,
  });

  if (!result.allowed || !coupon) {
    return {
      result: result.allowed
        ? {
            allowed: false,
            code: "NOT_FOUND",
            reason: "This coupon code does not exist",
          }
        : result,
      coupon: null,
      discount: 0,
    };
  }

  return {
    result,
    coupon,
    discount: calculateCouponDiscount(
      {
        discountType: coupon.discountType,
        value: toNumber(coupon.value),
        maxDiscount:
          coupon.maxDiscount === null ? null : toNumber(coupon.maxDiscount),
      },
      input.amount,
    ),
  };
};

// call in the same transaction, after checkCoupon(lock) and the invoice insert
const reserveCoupon = async (
  tx: Prisma.TransactionClient,
  input: {
    couponId: string;
    userId: string;
    invoiceId: string;
    amount: number;
  },
) => {
  await tx.couponRedemption.create({
    data: {
      couponId: input.couponId,
      userId: input.userId,
      invoiceId: input.invoiceId,
      amount: input.amount,
      status: CouponRedemptionStatus.RESERVED,
    },
  });

  await tx.coupon.update({
    where: { id: input.couponId },
    data: { redemptionsCount: { increment: 1 } },
  });
};

// invoice cancelled or expired: the use goes back to the coupon
const releaseCouponForInvoice = async (
  tx: Prisma.TransactionClient,
  invoiceId: string,
) => {
  const redemption = await tx.couponRedemption.findUnique({
    where: { invoiceId },
  });

  if (redemption?.status !== CouponRedemptionStatus.RESERVED) return;

  await tx.couponRedemption.update({
    where: { id: redemption.id },
    data: { status: CouponRedemptionStatus.RELEASED, releasedAt: new Date() },
  });

  await tx.coupon.update({
    where: { id: redemption.couponId },
    data: { redemptionsCount: { decrement: 1 } },
  });
};

// invoice paid: the reserved use becomes final
const redeemCouponForInvoice = async (
  tx: Prisma.TransactionClient,
  invoiceId: string,
) => {
  const redemption = await tx.couponRedemption.findUnique({
    where: { invoiceId },
  });

  if (!redemption || redemption.status === CouponRedemptionStatus.REDEEMED) {
    return;
  }

  await tx.couponRedemption.update({
    where: { id: redemption.id },
    data: { status: CouponRedemptionStatus.REDEEMED, redeemedAt: new Date() },
  });

  // released by a late expiry but paid after all: count the use again
  if (redemption.status === CouponRedemptionStatus.RELEASED) {
    await tx.coupon.update({
      where: { id: redemption.couponId },
      data: { redemptionsCount: { increment: 1 } },
    });
  }
};

// personal coupon (referral reward or welcome), created by the referral service
const createPersonalCoupon = (
  tx: Prisma.TransactionClient,
  input: {
    code: string;
    ownerUserId: string;
    description: string;
    discountType: "PERCENT" | "FIXED";
    value: number;
    endsAt: Date;
  },
) =>
  tx.coupon.create({
    data: {
      code: input.code,
      description: input.description,
      discountType: input.discountType,
      value: input.value,
      appliesTo: CouponScope.ALL,
      maxRedemptions: 1,
      perUserLimit: 1,
      endsAt: input.endsAt,
      source: CouponSource.REFERRAL,
      ownerUserId: input.ownerUserId,
    },
  });

// ============================================
// Admin
// ============================================

const getAllCoupons = async (query: IQuery) => {
  const { page, limit, skip } = queryBuilder.buildPagination(query, 20);
  const orderBy = queryBuilder.buildSort(query, [
    "code",
    "redemptionsCount",
    "endsAt",
    "createdAt",
  ]);

  const andConditions: CouponWhereInput[] = [];

  const search = queryBuilder.buildSearch(query.searchTerm, [
    "code",
    "description",
  ]);
  if (search) andConditions.push(search as CouponWhereInput);

  if (query.isActive === "true" || query.isActive === "false") {
    andConditions.push({ isActive: query.isActive === "true" });
  }

  if (query.source === "ADMIN" || query.source === "REFERRAL") {
    andConditions.push({ source: query.source });
  } else {
    // referral coupons are personal and numerous; list them only when asked
    andConditions.push({ source: CouponSource.ADMIN });
  }

  if (["ALL", "SUBSCRIPTION", "BOOST"].includes(query.appliesTo)) {
    andConditions.push({ appliesTo: query.appliesTo as CouponScope });
  }

  const where = { AND: andConditions };

  const [coupons, total] = await Promise.all([
    prisma.coupon.findMany({ where, orderBy, take: limit, skip }),
    prisma.coupon.count({ where }),
  ]);

  return {
    data: coupons.map(toCoupon),
    meta: queryBuilder.buildMeta(page, limit, total),
  };
};

const getCouponById = async (id: string) => {
  const coupon = await findCouponOrThrow(id);

  const [redeemed, reserved] = await Promise.all([
    prisma.couponRedemption.aggregate({
      where: { couponId: id, status: CouponRedemptionStatus.REDEEMED },
      _count: { _all: true },
      _sum: { amount: true },
    }),
    prisma.couponRedemption.count({
      where: { couponId: id, status: CouponRedemptionStatus.RESERVED },
    }),
  ]);

  return {
    ...toCoupon(coupon),
    stats: {
      redeemed: redeemed._count._all,
      reserved,
      totalDiscount: toNumber(redeemed._sum.amount),
    },
  };
};

const getCouponRedemptions = async (id: string, query: IQuery) => {
  await findCouponOrThrow(id);

  const { page, limit, skip } = queryBuilder.buildPagination(query, 20);

  const andConditions: CouponRedemptionWhereInput[] = [{ couponId: id }];

  if (["RESERVED", "REDEEMED", "RELEASED"].includes(query.status)) {
    andConditions.push({ status: query.status as CouponRedemptionStatus });
  }

  const where = { AND: andConditions };

  const [rows, total] = await Promise.all([
    prisma.couponRedemption.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: limit,
      skip,
      include: {
        user: { select: { id: true, name: true, email: true, phone: true } },
        invoice: {
          select: {
            id: true,
            invoiceNumber: true,
            purpose: true,
            status: true,
            total: true,
          },
        },
      },
    }),
    prisma.couponRedemption.count({ where }),
  ]);

  return {
    data: rows.map((row) => ({
      id: row.id,
      status: row.status,
      amount: toNumber(row.amount),
      redeemedAt: row.redeemedAt,
      releasedAt: row.releasedAt,
      createdAt: row.createdAt,
      user: row.user,
      invoice: { ...row.invoice, total: toNumber(row.invoice.total) },
    })),
    meta: queryBuilder.buildMeta(page, limit, total),
  };
};

const createCoupon = async (
  actor: TAuditActor,
  payload: ICreateCouponPayload,
) => {
  const code = normalizeCouponCode(payload.code);

  if (await prisma.coupon.findUnique({ where: { code } })) {
    throw new AppError(
      httpStatus.CONFLICT,
      `A coupon with the code ${code} already exists`,
    );
  }

  await assertPlansExist(payload.planIds);

  const coupon = await prisma.$transaction(async (tx) => {
    const created = await tx.coupon.create({
      data: {
        code,
        description: payload.description ?? "",
        discountType: payload.discountType,
        value: payload.value,
        maxDiscount:
          payload.discountType === "PERCENT"
            ? (payload.maxDiscount ?? null)
            : null,
        minAmount: payload.minAmount ?? null,
        appliesTo: payload.appliesTo ?? CouponScope.ALL,
        planIds: payload.planIds ?? [],
        startsAt: payload.startsAt ?? null,
        endsAt: payload.endsAt ?? null,
        maxRedemptions: payload.maxRedemptions ?? null,
        perUserLimit: payload.perUserLimit ?? 1,
        isActive: payload.isActive ?? true,
        source: CouponSource.ADMIN,
        createdById: actor.userId,
      },
    });

    await createAuditLog(
      {
        ...actor,
        action: AuditAction.CREATE,
        entity: "Coupon",
        entityId: created.id,
        newData: {
          code: created.code,
          discountType: created.discountType,
          value: toNumber(created.value),
        },
      },
      tx,
    );

    return created;
  });

  return toCoupon(coupon);
};

const updateCoupon = async (
  actor: TAuditActor,
  id: string,
  payload: IUpdateCouponPayload,
) => {
  const coupon = await findCouponOrThrow(id);

  if (coupon.source === CouponSource.REFERRAL) {
    throw new AppError(
      httpStatus.CONFLICT,
      "Referral coupons are personal and cannot be edited. Deactivate it instead.",
    );
  }

  if (
    coupon.discountType === "PERCENT" &&
    payload.value !== undefined &&
    payload.value > 100
  ) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "A percent discount must be at most 100",
    );
  }

  const startsAt =
    payload.startsAt !== undefined ? payload.startsAt : coupon.startsAt;
  const endsAt = payload.endsAt !== undefined ? payload.endsAt : coupon.endsAt;

  if (startsAt && endsAt && endsAt.getTime() <= startsAt.getTime()) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "The end date must be after the start date",
    );
  }

  if (
    payload.maxRedemptions !== undefined &&
    payload.maxRedemptions !== null &&
    payload.maxRedemptions < coupon.redemptionsCount
  ) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      `This coupon has already been used ${coupon.redemptionsCount} times`,
    );
  }

  await assertPlansExist(payload.planIds);

  const updated = await prisma.$transaction(async (tx) => {
    const result = await tx.coupon.update({
      where: { id },
      data: {
        description: payload.description,
        value: payload.value,
        maxDiscount:
          coupon.discountType === "PERCENT" ? payload.maxDiscount : undefined,
        minAmount: payload.minAmount,
        appliesTo: payload.appliesTo,
        planIds: payload.planIds,
        startsAt: payload.startsAt,
        endsAt: payload.endsAt,
        maxRedemptions: payload.maxRedemptions,
        perUserLimit: payload.perUserLimit,
        isActive: payload.isActive,
      },
    });

    const diff = buildAuditDiff(
      toCoupon(coupon) as unknown as Record<string, unknown>,
      toCoupon(result) as unknown as Record<string, unknown>,
      Object.keys(payload),
    );

    if (diff.changed) {
      await createAuditLog(
        {
          ...actor,
          action: AuditAction.UPDATE,
          entity: "Coupon",
          entityId: id,
          oldData: diff.oldData,
          newData: diff.newData,
        },
        tx,
      );
    }

    return result;
  });

  return toCoupon(updated);
};

// a coupon that was ever used stays for the invoices; deactivate it instead
const deleteCoupon = async (actor: TAuditActor, id: string) => {
  const coupon = await findCouponOrThrow(id);

  const uses = await prisma.couponRedemption.count({ where: { couponId: id } });

  if (uses > 0) {
    throw new AppError(
      httpStatus.CONFLICT,
      "This coupon has been used. Deactivate it instead.",
    );
  }

  await prisma.$transaction(async (tx) => {
    await tx.coupon.delete({ where: { id } });

    await createAuditLog(
      {
        ...actor,
        action: AuditAction.DELETE,
        entity: "Coupon",
        entityId: id,
        oldData: { code: coupon.code },
      },
      tx,
    );
  });

  return null;
};

export const CouponService = {
  checkCoupon,
  reserveCoupon,
  releaseCouponForInvoice,
  redeemCouponForInvoice,
  createPersonalCoupon,
  getAllCoupons,
  getCouponById,
  getCouponRedemptions,
  createCoupon,
  updateCoupon,
  deleteCoupon,
};
