import httpStatus from "http-status";
import { Prisma } from "../../../generated/prisma/client";
import {
  AuditAction,
  PlanAudience,
  SubscriptionStatus,
} from "../../../generated/prisma/enums";
import { PlanWhereInput } from "../../../generated/prisma/models";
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
import { ICreatePlanPayload, IUpdatePlanPayload } from "./plan.interface";
import { evaluatePlanShape, yearlySavingPercent } from "./plan.utils";

// ============================================
// Shapes
// ============================================

type TPlanRow = Prisma.PlanGetPayload<object>;

const parsePerks = (value: Prisma.JsonValue) =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];

export const toPlan = (plan: TPlanRow) => {
  const priceMonthly = toNumber(plan.priceMonthly);
  const priceYearly = toNumber(plan.priceYearly);

  return {
    id: plan.id,
    code: plan.code,
    name: plan.name,
    description: plan.description,
    audience: plan.audience,
    priceMonthly,
    priceYearly,
    yearlySavingPercent: yearlySavingPercent({ priceMonthly, priceYearly }),
    maxActiveListings: plan.maxActiveListings,
    featuredCredits: plan.featuredCredits,
    topSearchCredits: plan.topSearchCredits,
    maxDealerStaff: plan.maxDealerStaff,
    perks: parsePerks(plan.perks),
    isDefault: plan.isDefault,
    isActive: plan.isActive,
    sortOrder: plan.sortOrder,
    createdAt: plan.createdAt,
    updatedAt: plan.updatedAt,
  };
};

const findPlanOrThrow = async (id: string) => {
  const plan = isUuid(id)
    ? await prisma.plan.findUnique({ where: { id } })
    : null;

  if (!plan) {
    throw new AppError(httpStatus.NOT_FOUND, "Plan not found");
  }

  return plan;
};

const assertShape = (plan: Parameters<typeof evaluatePlanShape>[0]) => {
  const result = evaluatePlanShape(plan);

  if (!result.allowed) {
    throw new AppError(httpStatus.BAD_REQUEST, result.reason);
  }
};

const assertCodeFree = async (code: string, exceptId?: string) => {
  const existing = await prisma.plan.findUnique({ where: { code } });

  if (existing && existing.id !== exceptId) {
    throw new AppError(
      httpStatus.CONFLICT,
      `A plan with the code ${code} already exists`,
    );
  }
};

// one default per audience: making a plan default demotes the old one
const demoteOtherDefaults = (
  tx: Prisma.TransactionClient,
  audience: PlanAudience,
  keepId: string,
) =>
  tx.plan.updateMany({
    where: { audience, isDefault: true, id: { not: keepId } },
    data: { isDefault: false },
  });

// ============================================
// Public
// ============================================

/*
 * GET /plans — active plans for the pricing page, cheapest first.
 */
const getPlans = async (query: IQuery) => {
  const where: PlanWhereInput = { isActive: true };

  if (query.audience === "SELLER" || query.audience === "DEALER") {
    where.audience = query.audience;
  }

  const plans = await prisma.plan.findMany({
    where,
    orderBy: [
      { audience: "asc" },
      { sortOrder: "asc" },
      { priceMonthly: "asc" },
    ],
  });

  return plans.map(toPlan);
};

const getPlanById = async (id: string) => {
  const plan = await findPlanOrThrow(id);

  if (!plan.isActive) {
    throw new AppError(httpStatus.NOT_FOUND, "Plan not found");
  }

  return toPlan(plan);
};

// ============================================
// Admin
// ============================================

const getPlansForAdmin = async (query: IQuery) => {
  const { page, limit, skip } = queryBuilder.buildPagination(query, 20);

  const andConditions: PlanWhereInput[] = [];

  const search = queryBuilder.buildSearch(query.searchTerm, ["name", "code"]);
  if (search) andConditions.push(search as PlanWhereInput);

  if (query.audience === "SELLER" || query.audience === "DEALER") {
    andConditions.push({ audience: query.audience });
  }

  if (query.isActive === "true" || query.isActive === "false") {
    andConditions.push({ isActive: query.isActive === "true" });
  }

  const where = { AND: andConditions };

  const [plans, total] = await Promise.all([
    prisma.plan.findMany({
      where,
      orderBy: [
        { audience: "asc" },
        { sortOrder: "asc" },
        { priceMonthly: "asc" },
      ],
      take: limit,
      skip,
      include: {
        _count: {
          select: {
            subscriptions: {
              where: {
                status: {
                  in: [SubscriptionStatus.ACTIVE, SubscriptionStatus.SCHEDULED],
                },
              },
            },
          },
        },
      },
    }),
    prisma.plan.count({ where }),
  ]);

  return {
    data: plans.map(({ _count, ...plan }) => ({
      ...toPlan(plan),
      activeSubscriptions: _count.subscriptions,
    })),
    meta: queryBuilder.buildMeta(page, limit, total),
  };
};

const createPlan = async (actor: TAuditActor, payload: ICreatePlanPayload) => {
  const shape = {
    isDefault: payload.isDefault ?? false,
    priceMonthly: payload.priceMonthly,
    priceYearly: payload.priceYearly,
    featuredCredits: payload.featuredCredits ?? 0,
    topSearchCredits: payload.topSearchCredits ?? 0,
  };

  assertShape(shape);
  await assertCodeFree(payload.code);

  if (shape.isDefault && payload.isActive === false) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "The default plan must be active",
    );
  }

  const plan = await prisma.$transaction(async (tx) => {
    const created = await tx.plan.create({
      data: {
        code: payload.code,
        name: payload.name,
        description: payload.description ?? "",
        audience: payload.audience,
        priceMonthly: payload.priceMonthly,
        priceYearly: payload.priceYearly,
        maxActiveListings: payload.maxActiveListings,
        featuredCredits: shape.featuredCredits,
        topSearchCredits: shape.topSearchCredits,
        maxDealerStaff:
          payload.audience === PlanAudience.DEALER
            ? (payload.maxDealerStaff ?? null)
            : null,
        perks: payload.perks ?? [],
        isDefault: shape.isDefault,
        isActive: payload.isActive ?? true,
        sortOrder: payload.sortOrder ?? 0,
      },
    });

    if (created.isDefault) {
      await demoteOtherDefaults(tx, created.audience, created.id);
    }

    await createAuditLog(
      {
        ...actor,
        action: AuditAction.CREATE,
        entity: "Plan",
        entityId: created.id,
        newData: { code: created.code, name: created.name },
      },
      tx,
    );

    return created;
  });

  return toPlan(plan);
};

const updatePlan = async (
  actor: TAuditActor,
  id: string,
  payload: IUpdatePlanPayload,
) => {
  const plan = await findPlanOrThrow(id);

  if (payload.code && payload.code !== plan.code) {
    await assertCodeFree(payload.code, plan.id);
  }

  const next = {
    isDefault: payload.isDefault ?? plan.isDefault,
    isActive: payload.isActive ?? plan.isActive,
    priceMonthly: payload.priceMonthly ?? toNumber(plan.priceMonthly),
    priceYearly: payload.priceYearly ?? toNumber(plan.priceYearly),
    featuredCredits: payload.featuredCredits ?? plan.featuredCredits,
    topSearchCredits: payload.topSearchCredits ?? plan.topSearchCredits,
  };

  assertShape(next);

  // users without a subscription always need a fallback plan
  if (plan.isDefault && (!next.isDefault || !next.isActive)) {
    throw new AppError(
      httpStatus.CONFLICT,
      "This is the default plan. Make another plan the default first.",
    );
  }

  if (next.isDefault && !next.isActive) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "The default plan must be active",
    );
  }

  const data: Prisma.PlanUpdateInput = {
    code: payload.code,
    name: payload.name,
    description: payload.description,
    priceMonthly: payload.priceMonthly,
    priceYearly: payload.priceYearly,
    maxActiveListings: payload.maxActiveListings,
    featuredCredits: payload.featuredCredits,
    topSearchCredits: payload.topSearchCredits,
    maxDealerStaff:
      plan.audience === PlanAudience.DEALER
        ? payload.maxDealerStaff
        : undefined,
    perks: payload.perks,
    isDefault: payload.isDefault,
    isActive: payload.isActive,
    sortOrder: payload.sortOrder,
  };

  const updated = await prisma.$transaction(async (tx) => {
    const result = await tx.plan.update({ where: { id }, data });

    if (result.isDefault && !plan.isDefault) {
      await demoteOtherDefaults(tx, result.audience, result.id);
    }

    const diff = buildAuditDiff(
      toPlan(plan) as unknown as Record<string, unknown>,
      toPlan(result) as unknown as Record<string, unknown>,
      Object.keys(payload),
    );

    if (diff.changed) {
      await createAuditLog(
        {
          ...actor,
          action: AuditAction.UPDATE,
          entity: "Plan",
          entityId: id,
          oldData: diff.oldData,
          newData: diff.newData,
        },
        tx,
      );
    }

    return result;
  });

  return toPlan(updated);
};

/*
 * Only a plan nobody ever bought can be deleted; otherwise deactivate it
 * (existing subscriptions keep running until they end).
 */
const deletePlan = async (actor: TAuditActor, id: string) => {
  const plan = await findPlanOrThrow(id);

  if (plan.isDefault) {
    throw new AppError(
      httpStatus.CONFLICT,
      "The default plan cannot be deleted",
    );
  }

  const [subscriptions, invoices] = await Promise.all([
    prisma.subscription.count({ where: { planId: id } }),
    prisma.invoice.count({ where: { planId: id } }),
  ]);

  if (subscriptions > 0 || invoices > 0) {
    throw new AppError(
      httpStatus.CONFLICT,
      "This plan has subscriptions or invoices. Deactivate it instead.",
    );
  }

  await prisma.$transaction(async (tx) => {
    await tx.plan.delete({ where: { id } });

    await createAuditLog(
      {
        ...actor,
        action: AuditAction.DELETE,
        entity: "Plan",
        entityId: id,
        oldData: { code: plan.code, name: plan.name },
      },
      tx,
    );
  });

  return null;
};

export const PlanService = {
  getPlans,
  getPlanById,
  getPlansForAdmin,
  createPlan,
  updatePlan,
  deletePlan,
};
