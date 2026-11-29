import httpStatus from "http-status";
import { Prisma } from "../../../generated/prisma/client";
import {
  AuditAction,
  CouponDiscountType,
  CouponRedemptionStatus,
  CouponSource,
  ReferralStatus,
  UserStatus,
} from "../../../generated/prisma/enums";
import { ReferralWhereInput } from "../../../generated/prisma/models";
import { config } from "../../config";
import { appEvents } from "../../events/appEvents";
import { isUuid } from "../../helper/isUuid";
import { toNumber } from "../../helper/money";
import { queryBuilder } from "../../helper/queryBuilder";
import { IQuery } from "../../interfaces";
import { prisma } from "../../lib/prisma";
import { RequestUser } from "../../middleware/checkAuth";
import { AppError } from "../../utils/AppError";
import { TAuditActor, createAuditLog } from "../../utils/auditLogger";
import { CouponService } from "../coupon/coupon.service";
import { generateCouponCode } from "../coupon/coupon.utils";
import { IRejectReferralPayload } from "./referral.interface";
import {
  REFERRAL_CODE_REGEX,
  decideReferralReward,
  evaluateReferralAttach,
  generateReferralCode,
  maskName,
  normalizeReferralCode,
  referralShareLink,
} from "./referral.utils";

const DAY_MS = 24 * 60 * 60 * 1000;

const MAX_CODE_ATTEMPTS = 5;

const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError &&
  error.code === "P2002";

// ============================================
// Codes
// ============================================

/*
 * Each user gets a code the first time they open the referral page.
 */
const getOrCreateReferralCode = async (userId: string) => {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: { referralCode: true },
  });

  if (user.referralCode) return user.referralCode;

  for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt += 1) {
    try {
      // only if still unset: two first visits at once keep one code
      await prisma.user.updateMany({
        where: { id: userId, referralCode: null },
        data: { referralCode: generateReferralCode() },
      });

      const current = await prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: { referralCode: true },
      });

      if (current.referralCode) return current.referralCode;
    } catch (error) {
      // the random code is taken by someone else: draw another
      if (!isUniqueViolation(error)) throw error;
    }
  }

  throw new AppError(
    httpStatus.INTERNAL_SERVER_ERROR,
    "Could not create a referral code. Try again.",
  );
};

const createUniqueCoupon = async (
  tx: Prisma.TransactionClient,
  prefix: string,
  input: Omit<Parameters<typeof CouponService.createPersonalCoupon>[1], "code">,
) => {
  // savepoint per attempt would be heavier than a lookup: codes are 8 random chars
  for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt += 1) {
    const code = generateCouponCode(prefix);

    if (await tx.coupon.findUnique({ where: { code }, select: { id: true } })) {
      continue;
    }

    return CouponService.createPersonalCoupon(tx, { ...input, code });
  }

  throw new AppError(
    httpStatus.INTERNAL_SERVER_ERROR,
    "Could not create a coupon code",
  );
};

// ============================================
// Sign-up and reward
// ============================================

/*
 * Called by auth.registerUser. Never throws: an unknown or invalid code
 * just means no referral (registration must not fail over it).
 */
const attachReferralAtSignup = async (refereeId: string, rawCode?: string) => {
  if (!rawCode) return { applied: false };

  const code = normalizeReferralCode(rawCode);

  if (!REFERRAL_CODE_REGEX.test(code)) return { applied: false };

  try {
    const referrer = await prisma.user.findUnique({
      where: { referralCode: code },
      select: { id: true, isDeleted: true, status: true },
    });

    const rule = evaluateReferralAttach({ referrer, refereeId });

    if (!rule.allowed || !referrer) return { applied: false };

    const welcome = await prisma.$transaction(async (tx) => {
      const coupon = await createUniqueCoupon(tx, "WELCOME", {
        ownerUserId: refereeId,
        description: `${config.referral_welcome_percent}% off your first plan or boost`,
        discountType: CouponDiscountType.PERCENT,
        value: config.referral_welcome_percent,
        endsAt: new Date(Date.now() + config.referral_coupon_days * DAY_MS),
      });

      await tx.referral.create({
        data: {
          referrerId: referrer.id,
          refereeId,
          code,
          welcomeCouponId: coupon.id,
        },
      });

      return coupon;
    });

    return {
      applied: true,
      welcomeCoupon: {
        code: welcome.code,
        percent: config.referral_welcome_percent,
        expiresAt: welcome.endsAt,
      },
    };
  } catch (error) {
    console.error("Referral could not be attached:", error);
    return { applied: false };
  }
};

/*
 * payment.completed → the referee's first real payment earns the
 * referrer a personal coupon (up to REFERRAL_MAX_REWARDS_PER_MONTH per 30 days).
 */
const qualifyReferral = async (input: {
  userId: string;
  paymentId: string;
  amount: number;
}) => {
  const referral = await prisma.referral.findUnique({
    where: { refereeId: input.userId },
    include: {
      referrer: { select: { id: true, isDeleted: true, status: true } },
      referee: { select: { name: true } },
    },
  });

  if (!referral || referral.status !== ReferralStatus.PENDING) return null;

  const outcome = await prisma.$transaction(async (tx) => {
    // one referrer at a time, so the monthly cap holds
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`referral:${referral.referrerId}`}::text))`;

    const current = await tx.referral.findUniqueOrThrow({
      where: { id: referral.id },
    });

    const rewardsLast30Days = await tx.referral.count({
      where: {
        referrerId: referral.referrerId,
        status: ReferralStatus.REWARDED,
        rewardedAt: { gte: new Date(Date.now() - 30 * DAY_MS) },
      },
    });

    const decision = decideReferralReward({
      status: current.status,
      paymentAmount: input.amount,
      referrerActive:
        !referral.referrer.isDeleted &&
        referral.referrer.status === UserStatus.ACTIVE,
      rewardsLast30Days,
      maxRewardsPer30Days: config.referral_max_rewards_per_month,
    });

    const now = new Date();

    if (decision.action === "skip") return null;

    if (decision.action === "reject") {
      await tx.referral.update({
        where: { id: referral.id },
        data: {
          status: ReferralStatus.REJECTED,
          rejectedAt: now,
          rejectReason: decision.reason,
          qualifyingPaymentId: input.paymentId,
          qualifiedAt: now,
        },
      });

      return null;
    }

    if (decision.action === "qualify") {
      await tx.referral.update({
        where: { id: referral.id },
        data: {
          status: ReferralStatus.QUALIFIED,
          qualifyingPaymentId: input.paymentId,
          qualifiedAt: now,
        },
      });

      return null;
    }

    const coupon = await createUniqueCoupon(tx, "REWARD", {
      ownerUserId: referral.referrerId,
      description: `Referral reward: ${referral.referee.name} joined`,
      discountType: CouponDiscountType.FIXED,
      value: config.referral_reward_amount,
      endsAt: new Date(now.getTime() + config.referral_coupon_days * DAY_MS),
    });

    await tx.referral.update({
      where: { id: referral.id },
      data: {
        status: ReferralStatus.REWARDED,
        qualifyingPaymentId: input.paymentId,
        qualifiedAt: now,
        rewardedAt: now,
        rewardCouponId: coupon.id,
      },
    });

    return coupon;
  });

  // Side effects AFTER commit
  if (outcome) {
    appEvents.emit("referral.rewarded", {
      referralId: referral.id,
      referrerId: referral.referrerId,
      refereeName: maskName(referral.referee.name),
      couponCode: outcome.code,
      amount: toNumber(outcome.value),
      expiresAt: outcome.endsAt as Date,
    });
  }

  return outcome;
};

// ============================================
// Users
// ============================================

const couponState = (coupon: {
  isActive: boolean;
  endsAt: Date | null;
  redemptionsCount: number;
  redemptions: { status: CouponRedemptionStatus }[];
}) => {
  if (
    coupon.redemptions.some(
      (item) => item.status === CouponRedemptionStatus.REDEEMED,
    )
  ) {
    return "USED";
  }

  if (coupon.redemptionsCount > 0) return "RESERVED";
  if (!coupon.isActive) return "INACTIVE";
  if (coupon.endsAt && coupon.endsAt.getTime() <= Date.now()) return "EXPIRED";

  return "AVAILABLE";
};

/*
 * GET /referrals/me — code, share link, counts, reward coupons and
 * the people referred (names shortened).
 */
const getMyReferrals = async (user: RequestUser, query: IQuery) => {
  const { page, limit, skip } = queryBuilder.buildPagination(query, 10);

  const code = await getOrCreateReferralCode(user.userId);
  const where: ReferralWhereInput = { referrerId: user.userId };

  const [referrals, total, counts, coupons] = await Promise.all([
    prisma.referral.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: limit,
      skip,
      include: { referee: { select: { name: true } } },
    }),
    prisma.referral.count({ where }),
    prisma.referral.groupBy({
      by: ["status"],
      where,
      _count: { _all: true },
    }),
    prisma.coupon.findMany({
      where: { ownerUserId: user.userId, source: CouponSource.REFERRAL },
      orderBy: { createdAt: "desc" },
      take: 50,
      include: { redemptions: { select: { status: true } } },
    }),
  ]);

  const countOf = (status: ReferralStatus) =>
    counts.find((row) => row.status === status)?._count._all ?? 0;

  return {
    data: {
      code,
      shareLink: referralShareLink(code),
      rewardAmount: config.referral_reward_amount,
      welcomePercent: config.referral_welcome_percent,
      currency: config.currency,
      stats: {
        total: counts.reduce((sum, row) => sum + row._count._all, 0),
        pending: countOf(ReferralStatus.PENDING),
        rewarded: countOf(ReferralStatus.REWARDED),
        qualified: countOf(ReferralStatus.QUALIFIED),
        rejected: countOf(ReferralStatus.REJECTED),
      },
      coupons: coupons.map((coupon) => ({
        id: coupon.id,
        code: coupon.code,
        description: coupon.description,
        discountType: coupon.discountType,
        value: toNumber(coupon.value),
        endsAt: coupon.endsAt,
        state: couponState(coupon),
      })),
      referrals: referrals.map((item) => ({
        id: item.id,
        name: maskName(item.referee.name),
        status: item.status,
        joinedAt: item.createdAt,
        rewardedAt: item.rewardedAt,
      })),
    },
    meta: queryBuilder.buildMeta(page, limit, total),
  };
};

// ============================================
// Admin
// ============================================

const userSelect = { id: true, name: true, email: true, phone: true } as const;

const getAllReferrals = async (query: IQuery) => {
  const { page, limit, skip } = queryBuilder.buildPagination(query, 20);
  const orderBy = queryBuilder.buildSort(
    query,
    ["createdAt", "rewardedAt"],
    "createdAt",
  );

  const andConditions: ReferralWhereInput[] = [];

  if (Object.values(ReferralStatus).includes(query.status)) {
    andConditions.push({ status: query.status as ReferralStatus });
  }

  if (query.referrerId && isUuid(query.referrerId)) {
    andConditions.push({ referrerId: query.referrerId });
  }

  if (query.searchTerm?.trim()) {
    const term = query.searchTerm.trim();
    const match = {
      OR: [
        { name: { contains: term, mode: "insensitive" as const } },
        { email: { contains: term, mode: "insensitive" as const } },
      ],
    };

    andConditions.push({
      OR: [
        { code: { contains: term.toUpperCase() } },
        { referrer: match },
        { referee: match },
      ],
    });
  }

  const where = { AND: andConditions };

  const [referrals, total] = await Promise.all([
    prisma.referral.findMany({
      where,
      orderBy,
      take: limit,
      skip,
      include: {
        referrer: { select: userSelect },
        referee: { select: userSelect },
        rewardCoupon: { select: { id: true, code: true, value: true } },
      },
    }),
    prisma.referral.count({ where }),
  ]);

  return {
    data: referrals.map((item) => ({
      ...item,
      rewardCoupon: item.rewardCoupon
        ? { ...item.rewardCoupon, value: toNumber(item.rewardCoupon.value) }
        : null,
    })),
    meta: queryBuilder.buildMeta(page, limit, total),
  };
};

/*
 * Fraud or abuse: a pending or qualified referral is rejected and the
 * unused welcome coupon switched off. A paid-out reward stays (deactivate
 * that coupon from the coupons page if needed).
 */
const rejectReferral = async (
  actor: TAuditActor,
  id: string,
  payload: IRejectReferralPayload,
) => {
  const referral = isUuid(id)
    ? await prisma.referral.findUnique({ where: { id } })
    : null;

  if (!referral) {
    throw new AppError(httpStatus.NOT_FOUND, "Referral not found");
  }

  const updated = await prisma.$transaction(async (tx) => {
    const { count } = await tx.referral.updateMany({
      where: {
        id,
        status: { in: [ReferralStatus.PENDING, ReferralStatus.QUALIFIED] },
      },
      data: {
        status: ReferralStatus.REJECTED,
        rejectedAt: new Date(),
        rejectReason: payload.reason,
      },
    });

    if (count === 0) {
      throw new AppError(
        httpStatus.CONFLICT,
        "Only pending or qualified referrals can be rejected",
      );
    }

    if (referral.welcomeCouponId) {
      await tx.coupon.updateMany({
        where: { id: referral.welcomeCouponId, redemptionsCount: 0 },
        data: { isActive: false },
      });
    }

    await createAuditLog(
      {
        ...actor,
        action: AuditAction.REJECT,
        entity: "Referral",
        entityId: id,
        oldData: { status: referral.status },
        newData: { status: ReferralStatus.REJECTED, reason: payload.reason },
      },
      tx,
    );

    return tx.referral.findUniqueOrThrow({ where: { id } });
  });

  return updated;
};

export const ReferralService = {
  getOrCreateReferralCode,
  attachReferralAtSignup,
  qualifyReferral,
  getMyReferrals,
  getAllReferrals,
  rejectReferral,
};
