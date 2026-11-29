import httpStatus from "http-status";
import { Prisma } from "../../../generated/prisma/client";
import {
  AuditAction,
  LeadActivityType,
  LeadSource,
  LeadStatus,
  ListingStatus,
} from "../../../generated/prisma/enums";
import { LeadWhereInput } from "../../../generated/prisma/models";
import { appEvents } from "../../events/appEvents";
import {
  TDealerContext,
  assertDealerPermission,
  requireDealerId,
  resolveDealerContext,
} from "../../helper/dealerContext";
import { formatPrice } from "../../helper/formatPrice";
import { formatLocalDateTime } from "../../helper/timeZone";
import { isUuid } from "../../helper/isUuid";
import { queryBuilder } from "../../helper/queryBuilder";
import { IQuery } from "../../interfaces";
import { prisma } from "../../lib/prisma";
import { DEFAULT_JOB_OPTIONS, QUEUE_NAMES, enqueueJob } from "../../lib/queue";
import { redisClient } from "../../lib/redis";
import { RequestUser } from "../../middleware/checkAuth";
import { AppError } from "../../utils/AppError";
import { TAuditActor, createAuditLog } from "../../utils/auditLogger";
import {
  IAssignLeadPayload,
  ICreateLeadActivityPayload,
  ICreateLeadPayload,
  ILeadFollowUpJob,
  ILeadRef,
  ISystemLeadInput,
  IUpdateLeadPayload,
  IUpdateLeadStatusPayload,
} from "./lead.interface";
import {
  BOARD_CLOSED_DAYS,
  BOARD_COLUMN_SIZE,
  CLOSED_LEAD_STATUSES,
  LEAD_STATUS_TEXT,
  MANUAL_LEAD_SOURCES,
  OPEN_LEAD_STATUSES,
  TLeadViewer,
  canTransitionLead,
  canViewLead,
  decideSystemLead,
  isOpenLeadStatus,
  isReopen,
  leadStageTimestampField,
  seesAllLeads,
  shouldAdvanceToTestRide,
} from "./lead.utils";

type TDb = Prisma.TransactionClient | typeof prisma;

// ============================================
// Shapes
// ============================================

const personSelect = {
  id: true,
  name: true,
  imageUrl: true,
} satisfies Prisma.UserSelect;

const leadInclude = {
  listing: {
    select: {
      id: true,
      title: true,
      slug: true,
      price: true,
      status: true,
      isDeleted: true,
      images: {
        orderBy: [{ isCover: "desc" }, { sortOrder: "asc" }],
        take: 1,
        select: { url: true },
      },
    },
  },
  buyer: { select: personSelect },
  assignedTo: { select: personSelect },
  dealer: { select: { id: true, ownerId: true, businessName: true } },
} satisfies Prisma.LeadInclude;

type TLeadRow = Prisma.LeadGetPayload<{ include: typeof leadInclude }>;

const toLead = (lead: TLeadRow) => ({
  id: lead.id,
  fullName: lead.fullName,
  phone: lead.phone,
  email: lead.email,
  source: lead.source,
  status: lead.status,
  isOpen: isOpenLeadStatus(lead.status),
  buyerId: lead.buyerId,
  conversationId: lead.conversationId,
  nextFollowUpAt: lead.nextFollowUpAt,
  isFollowUpDue: Boolean(
    lead.nextFollowUpAt &&
      isOpenLeadStatus(lead.status) &&
      lead.nextFollowUpAt.getTime() <= Date.now(),
  ),
  lostReason: lead.lostReason,
  soldPrice: lead.soldPrice === null ? null : Number(lead.soldPrice),
  contactedAt: lead.contactedAt,
  testRideAt: lead.testRideAt,
  closedAt: lead.closedAt,
  lastActivityAt: lead.lastActivityAt,
  createdAt: lead.createdAt,
  updatedAt: lead.updatedAt,
  buyer: lead.buyer,
  assignedTo: lead.assignedTo,
  listing: lead.listing
    ? {
        id: lead.listing.id,
        title: lead.listing.title,
        slug: lead.listing.slug,
        price: Number(lead.listing.price),
        status: lead.listing.status,
        isDeleted: lead.listing.isDeleted,
        coverImageUrl: lead.listing.images[0]?.url ?? null,
        // sold or gone while this lead is still open: pick the winner
        isUnavailable:
          lead.listing.isDeleted ||
          lead.listing.status === ListingStatus.SOLD ||
          lead.listing.status === ListingStatus.EXPIRED,
      }
    : null,
});

const toLeadRef = (lead: TLeadRow): ILeadRef => ({
  leadId: lead.id,
  dealerId: lead.dealerId,
  ownerId: lead.dealer.ownerId,
  fullName: lead.fullName,
  source: lead.source,
  status: lead.status,
  listingTitle: lead.listing?.title ?? null,
});

// ============================================
// Helpers
// ============================================

const toViewer = (user: RequestUser, context: TDealerContext): TLeadViewer => ({
  userId: user.userId,
  isOwner: context.isOwner,
  staffRole: context.staffRole,
});

const loadViewer = async (user: RequestUser) => {
  const context = await resolveDealerContext(user);
  const dealerId = requireDealerId(context);

  return { context, dealerId, viewer: toViewer(user, context) };
};

// sales staff only ever query their own leads
const visibilityCondition = (viewer: TLeadViewer): LeadWhereInput =>
  seesAllLeads(viewer) ? {} : { assignedToId: viewer.userId };

const findLeadOrThrow = async (
  dealerId: string,
  viewer: TLeadViewer,
  id: string,
) => {
  const lead = isUuid(id)
    ? await prisma.lead.findFirst({
        where: { id, dealerId },
        include: leadInclude,
      })
    : null;

  // same 404 for "missing" and "not yours"
  if (!lead || !canViewLead(viewer, lead)) {
    throw new AppError(httpStatus.NOT_FOUND, "Lead not found");
  }

  return lead;
};

/*
 * The owner or an active staff member of this dealer.
 */
const assertAssignable = async (
  context: TDealerContext,
  dealerId: string,
  userId: string,
) => {
  if (userId === context.ownerId) return;

  const member = await prisma.dealerStaff.findFirst({
    where: { dealerId, userId, isActive: true },
    select: { id: true },
  });

  if (!member) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Leads can only be assigned to you or an active staff member",
    );
  }
};

const assertDealerListing = async (ownerId: string, listingId: string) => {
  const listing = await prisma.listing.findFirst({
    where: { id: listingId, sellerId: ownerId, isDeleted: false },
    select: { id: true },
  });

  if (!listing) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "That listing is not in your inventory",
    );
  }
};

const addActivity = (
  db: TDb,
  leadId: string,
  actorId: string | null,
  type: LeadActivityType,
  body: string,
  data?: Record<string, unknown>,
) =>
  db.leadActivity.create({
    data: {
      leadId,
      actorId,
      type,
      body,
      ...(data && { data: data as Prisma.InputJsonValue }),
    },
  });

/*
 * Status-guarded write: if someone else moved the lead meanwhile,
 * nothing is written and the caller gets a 409.
 */
const guardedUpdate = async (
  tx: Prisma.TransactionClient,
  id: string,
  expectedStatus: LeadStatus,
  data: Prisma.LeadUncheckedUpdateManyInput,
) => {
  const { count } = await tx.lead.updateMany({
    where: { id, status: expectedStatus },
    data,
  });

  if (count === 0) {
    throw new AppError(
      httpStatus.CONFLICT,
      "This lead was just updated. Refresh and try again.",
    );
  }
};

const scheduleFollowUp = async (leadId: string, dueAt: Date) => {
  await enqueueJob<ILeadFollowUpJob>(
    QUEUE_NAMES.scheduled,
    "lead-follow-up",
    { leadId, dueAt: dueAt.toISOString() },
    {
      ...DEFAULT_JOB_OPTIONS,
      delay: Math.max(0, dueAt.getTime() - Date.now()),
      jobId: `lead-follow-up-${leadId}-${dueAt.getTime()}`,
    },
  );
};

const statusCountsFor = async (where: LeadWhereInput) => {
  const groups = await prisma.lead.groupBy({
    by: ["status"],
    where,
    _count: { _all: true },
  });

  return Object.fromEntries(
    Object.values(LeadStatus).map((status) => [
      status,
      groups.find((group) => group.status === status)?._count._all ?? 0,
    ]),
  ) as Record<LeadStatus, number>;
};

/*
 * List filters shared by the table and the board.
 */
const buildLeadFilters = (
  dealerId: string,
  viewer: TLeadViewer,
  query: IQuery,
): LeadWhereInput[] => {
  const andConditions: LeadWhereInput[] = [
    { dealerId },
    visibilityCondition(viewer),
  ];

  const searchCondition = queryBuilder.buildSearch(query.searchTerm, [
    "fullName",
    "phone",
    "email",
    "listing.title",
  ]);

  if (searchCondition) andConditions.push(searchCondition as LeadWhereInput);

  if (
    typeof query.source === "string" &&
    (Object.values(LeadSource) as string[]).includes(query.source)
  ) {
    andConditions.push({ source: query.source as LeadSource });
  }

  if (query.assignedToId === "me") {
    andConditions.push({ assignedToId: viewer.userId });
  } else if (query.assignedToId === "none") {
    andConditions.push({ assignedToId: null });
  } else if (query.assignedToId && isUuid(query.assignedToId)) {
    andConditions.push({ assignedToId: query.assignedToId });
  }

  if (query.listingId && isUuid(query.listingId)) {
    andConditions.push({ listingId: query.listingId });
  }

  if (query.followUp === "due") {
    andConditions.push({
      status: { in: OPEN_LEAD_STATUSES },
      nextFollowUpAt: { lte: new Date() },
    });
  } else if (query.followUp === "scheduled") {
    andConditions.push({
      status: { in: OPEN_LEAD_STATUSES },
      nextFollowUpAt: { gt: new Date() },
    });
  }

  return andConditions;
};

// ============================================
// Dealer CRM
// ============================================

const createLead = async (
  actor: TAuditActor,
  user: RequestUser,
  payload: ICreateLeadPayload,
) => {
  const { context, dealerId, viewer } = await loadViewer(user);

  if (payload.listingId) {
    await assertDealerListing(context.ownerId, payload.listingId);
  }

  // sales staff keep the leads they add; others may hand them out
  const assignedToId = seesAllLeads(viewer)
    ? (payload.assignedToId ?? null)
    : user.userId;

  if (assignedToId) await assertAssignable(context, dealerId, assignedToId);

  const lead = await prisma.$transaction(async (tx) => {
    const created = await tx.lead.create({
      data: {
        dealerId,
        listingId: payload.listingId ?? null,
        fullName: payload.fullName,
        phone: payload.phone ?? null,
        email: payload.email ?? null,
        source: payload.source,
        assignedToId,
        nextFollowUpAt: payload.nextFollowUpAt ?? null,
      },
      include: leadInclude,
    });

    await addActivity(
      tx,
      created.id,
      user.userId,
      LeadActivityType.SYSTEM,
      `Lead added by ${user.name}`,
      { source: payload.source },
    );

    if (payload.note) {
      await addActivity(
        tx,
        created.id,
        user.userId,
        LeadActivityType.NOTE,
        payload.note,
      );
    }

    return created;
  });

  // Side effects AFTER commit
  await createAuditLog({
    ...actor,
    action: AuditAction.CREATE,
    entity: "Lead",
    entityId: lead.id,
    newData: { dealerId, source: lead.source, assignedToId },
  });

  if (lead.nextFollowUpAt) await scheduleFollowUp(lead.id, lead.nextFollowUpAt);

  appEvents.emit("lead.created", {
    ...toLeadRef(lead),
    createdById: user.userId,
  });

  if (assignedToId && assignedToId !== user.userId) {
    appEvents.emit("lead.assigned", {
      ...toLeadRef(lead),
      assignedToId,
      assignedById: user.userId,
    });
  }

  return toLead(lead);
};

const getLeads = async (user: RequestUser, query: IQuery) => {
  const { dealerId, viewer } = await loadViewer(user);
  const { page, limit, skip } = queryBuilder.buildPagination(query, 20);

  const orderBy = queryBuilder.buildSort(
    query,
    ["lastActivityAt", "createdAt", "nextFollowUpAt", "fullName"],
    "lastActivityAt",
  );

  const filters = buildLeadFilters(dealerId, viewer, query);
  const andConditions = [...filters];

  if (query.status === "OPEN") {
    andConditions.push({ status: { in: OPEN_LEAD_STATUSES } });
  } else if (query.status === "CLOSED") {
    andConditions.push({ status: { in: CLOSED_LEAD_STATUSES } });
  } else if (
    typeof query.status === "string" &&
    (Object.values(LeadStatus) as string[]).includes(query.status)
  ) {
    andConditions.push({ status: query.status as LeadStatus });
  }

  const where = { AND: andConditions };

  const [leads, total, statusCounts] = await Promise.all([
    prisma.lead.findMany({
      where,
      orderBy,
      take: limit,
      skip,
      include: leadInclude,
    }),
    prisma.lead.count({ where }),
    // tab counts follow every filter except the status itself
    statusCountsFor({ AND: filters }),
  ]);

  return {
    data: leads.map(toLead),
    meta: { ...queryBuilder.buildMeta(page, limit, total), statusCounts },
  };
};

/*
 * The pipeline board: one column per stage, newest activity first.
 * SOLD and LOST only show the last BOARD_CLOSED_DAYS days.
 */
const getLeadBoard = async (user: RequestUser, query: IQuery) => {
  const { dealerId, viewer } = await loadViewer(user);
  const filters = buildLeadFilters(dealerId, viewer, query);
  const closedSince = new Date(
    Date.now() - BOARD_CLOSED_DAYS * 24 * 60 * 60 * 1000,
  );

  const columns = await Promise.all(
    Object.values(LeadStatus).map(async (status) => {
      const where: LeadWhereInput = {
        AND: [
          ...filters,
          { status },
          ...(CLOSED_LEAD_STATUSES.includes(status)
            ? [{ closedAt: { gte: closedSince } }]
            : []),
        ],
      };

      const [leads, count] = await Promise.all([
        prisma.lead.findMany({
          where,
          orderBy: [{ lastActivityAt: "desc" }, { id: "asc" }],
          take: BOARD_COLUMN_SIZE,
          include: leadInclude,
        }),
        prisma.lead.count({ where }),
      ]);

      return {
        status,
        label: LEAD_STATUS_TEXT[status],
        count,
        hasMore: count > leads.length,
        leads: leads.map(toLead),
      };
    }),
  );

  return { columns, closedSinceDays: BOARD_CLOSED_DAYS };
};

const getLeadById = async (user: RequestUser, id: string) => {
  const { dealerId, viewer } = await loadViewer(user);
  const lead = await findLeadOrThrow(dealerId, viewer, id);

  const activities = await prisma.leadActivity.findMany({
    where: { leadId: lead.id },
    orderBy: { createdAt: "desc" },
    take: 100,
    include: { actor: { select: personSelect } },
  });

  return {
    ...toLead(lead),
    activities,
    permissions: {
      canAssign: seesAllLeads(viewer),
      canDelete: viewer.isOwner && MANUAL_LEAD_SOURCES.includes(lead.source),
      canReopen: seesAllLeads(viewer) && lead.status === LeadStatus.LOST,
    },
  };
};

const updateLead = async (
  user: RequestUser,
  id: string,
  payload: IUpdateLeadPayload,
) => {
  const { context, dealerId, viewer } = await loadViewer(user);
  const lead = await findLeadOrThrow(dealerId, viewer, id);

  if (payload.listingId) {
    await assertDealerListing(context.ownerId, payload.listingId);
  }

  const followUpChanged =
    payload.nextFollowUpAt !== undefined &&
    (payload.nextFollowUpAt?.getTime() ?? null) !==
      (lead.nextFollowUpAt?.getTime() ?? null);

  if (
    followUpChanged &&
    payload.nextFollowUpAt &&
    !isOpenLeadStatus(lead.status)
  ) {
    throw new AppError(
      httpStatus.CONFLICT,
      "Closed leads have no follow-ups. Reopen the lead first.",
    );
  }

  const updated = await prisma.$transaction(async (tx) => {
    const result = await tx.lead.update({
      where: { id: lead.id },
      data: {
        ...(payload.fullName !== undefined && { fullName: payload.fullName }),
        ...(payload.phone !== undefined && { phone: payload.phone }),
        ...(payload.email !== undefined && { email: payload.email }),
        ...(payload.listingId !== undefined && {
          listingId: payload.listingId,
        }),
        ...(payload.nextFollowUpAt !== undefined && {
          nextFollowUpAt: payload.nextFollowUpAt,
        }),
        lastActivityAt: new Date(),
      },
      include: leadInclude,
    });

    if (followUpChanged) {
      await addActivity(
        tx,
        lead.id,
        user.userId,
        LeadActivityType.FOLLOW_UP_SET,
        payload.nextFollowUpAt
          ? `Follow-up set for ${formatLocalDateTime(payload.nextFollowUpAt)}`
          : "Follow-up cleared",
        { nextFollowUpAt: payload.nextFollowUpAt?.toISOString() ?? null },
      );
    }

    return result;
  });

  if (followUpChanged && updated.nextFollowUpAt) {
    await scheduleFollowUp(updated.id, updated.nextFollowUpAt);
  }

  return toLead(updated);
};

const updateLeadStatus = async (
  actor: TAuditActor,
  user: RequestUser,
  id: string,
  payload: IUpdateLeadStatusPayload,
) => {
  const { dealerId, viewer } = await loadViewer(user);
  const lead = await findLeadOrThrow(dealerId, viewer, id);

  if (lead.status === payload.status) {
    throw new AppError(
      httpStatus.CONFLICT,
      `This lead is already ${LEAD_STATUS_TEXT[lead.status].toLowerCase()}`,
    );
  }

  if (!canTransitionLead(lead.status, payload.status)) {
    throw new AppError(
      httpStatus.CONFLICT,
      lead.status === LeadStatus.SOLD
        ? "Sold leads are final"
        : `A ${LEAD_STATUS_TEXT[lead.status].toLowerCase()} lead cannot move to ${LEAD_STATUS_TEXT[payload.status].toLowerCase()}`,
    );
  }

  if (isReopen(lead.status, payload.status) && !seesAllLeads(viewer)) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "Only the dealer or a manager can reopen a lost lead",
    );
  }

  const now = new Date();
  const timestampField = leadStageTimestampField(payload.status);
  const closing = CLOSED_LEAD_STATUSES.includes(payload.status);
  const reopening = isReopen(lead.status, payload.status);

  const updated = await prisma.$transaction(async (tx) => {
    await guardedUpdate(tx, lead.id, lead.status, {
      status: payload.status,
      ...(timestampField && { [timestampField]: now }),
      ...(payload.status === LeadStatus.LOST && {
        lostReason: payload.lostReason,
      }),
      ...(payload.status === LeadStatus.SOLD && {
        soldPrice: payload.soldPrice ?? lead.listing?.price ?? null,
      }),
      // a closed lead has nothing left to follow up
      ...(closing && { nextFollowUpAt: null }),
      ...(reopening && { closedAt: null, lostReason: null }),
      lastActivityAt: now,
    });

    await addActivity(
      tx,
      lead.id,
      user.userId,
      LeadActivityType.STATUS_CHANGE,
      [
        `${LEAD_STATUS_TEXT[lead.status]} → ${LEAD_STATUS_TEXT[payload.status]}`,
        payload.lostReason && `Reason: ${payload.lostReason}`,
        payload.soldPrice && `Sold for ${formatPrice(payload.soldPrice)}`,
        payload.note,
      ]
        .filter(Boolean)
        .join(". "),
      { from: lead.status, to: payload.status },
    );

    return tx.lead.findUniqueOrThrow({
      where: { id: lead.id },
      include: leadInclude,
    });
  });

  await createAuditLog({
    ...actor,
    action: AuditAction.UPDATE,
    entity: "Lead",
    entityId: lead.id,
    oldData: { status: lead.status },
    newData: {
      status: updated.status,
      lostReason: updated.lostReason,
      soldPrice: updated.soldPrice === null ? null : Number(updated.soldPrice),
    },
  });

  return toLead(updated);
};

const assignLead = async (
  actor: TAuditActor,
  user: RequestUser,
  id: string,
  payload: IAssignLeadPayload,
) => {
  const { context, dealerId, viewer } = await loadViewer(user);
  assertDealerPermission(context);
  const lead = await findLeadOrThrow(dealerId, viewer, id);

  if (lead.assignedToId === payload.assignedToId) {
    throw new AppError(
      httpStatus.CONFLICT,
      payload.assignedToId
        ? "The lead is already assigned to this person"
        : "The lead is already unassigned",
    );
  }

  if (payload.assignedToId) {
    await assertAssignable(context, dealerId, payload.assignedToId);
  }

  const assignee = payload.assignedToId
    ? await prisma.user.findUnique({
        where: { id: payload.assignedToId },
        select: { name: true },
      })
    : null;

  const updated = await prisma.$transaction(async (tx) => {
    const result = await tx.lead.update({
      where: { id: lead.id },
      data: { assignedToId: payload.assignedToId, lastActivityAt: new Date() },
      include: leadInclude,
    });

    await addActivity(
      tx,
      lead.id,
      user.userId,
      LeadActivityType.ASSIGNED,
      assignee ? `Assigned to ${assignee.name}` : "Unassigned",
      { from: lead.assignedToId, to: payload.assignedToId },
    );

    return result;
  });

  await createAuditLog({
    ...actor,
    action: AuditAction.UPDATE,
    entity: "Lead",
    entityId: lead.id,
    oldData: { assignedToId: lead.assignedToId },
    newData: { assignedToId: payload.assignedToId },
  });

  if (payload.assignedToId && payload.assignedToId !== user.userId) {
    appEvents.emit("lead.assigned", {
      ...toLeadRef(updated),
      assignedToId: payload.assignedToId,
      assignedById: user.userId,
    });
  }

  return toLead(updated);
};

const addLeadActivity = async (
  user: RequestUser,
  id: string,
  payload: ICreateLeadActivityPayload,
) => {
  const { dealerId, viewer } = await loadViewer(user);
  const lead = await findLeadOrThrow(dealerId, viewer, id);

  const activity = await prisma.$transaction(async (tx) => {
    const created = await addActivity(
      tx,
      lead.id,
      user.userId,
      payload.type,
      payload.body,
    );

    await tx.lead.update({
      where: { id: lead.id },
      data: { lastActivityAt: created.createdAt },
    });

    return tx.leadActivity.findUniqueOrThrow({
      where: { id: created.id },
      include: { actor: { select: personSelect } },
    });
  });

  return activity;
};

// only leads typed in by hand; system leads are the platform's record of an inquiry
const deleteLead = async (
  actor: TAuditActor,
  user: RequestUser,
  id: string,
) => {
  const { context, dealerId, viewer } = await loadViewer(user);

  if (!context.isOwner) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "Only the dealer can delete leads",
    );
  }

  const lead = await findLeadOrThrow(dealerId, viewer, id);

  if (!MANUAL_LEAD_SOURCES.includes(lead.source)) {
    throw new AppError(
      httpStatus.CONFLICT,
      "Leads from chat, offers and test rides cannot be deleted. Mark them as lost instead.",
    );
  }

  await prisma.lead.delete({ where: { id: lead.id } });

  await createAuditLog({
    ...actor,
    action: AuditAction.DELETE,
    entity: "Lead",
    entityId: lead.id,
    oldData: {
      fullName: lead.fullName,
      status: lead.status,
      source: lead.source,
    },
  });
};

/*
 * Sidebar badge and dashboard tiles.
 */
const getLeadSummary = async (user: RequestUser) => {
  const context = await resolveDealerContext(user);

  if (!context.dealerId) {
    return {
      hasStorefront: false,
      statusCounts: null,
      newCount: 0,
      followUpsDue: 0,
    };
  }

  const viewer = toViewer(user, context);
  const base: LeadWhereInput = {
    dealerId: context.dealerId,
    ...visibilityCondition(viewer),
  };

  const [statusCounts, followUpsDue, unassigned] = await Promise.all([
    statusCountsFor(base),
    prisma.lead.count({
      where: {
        ...base,
        status: { in: OPEN_LEAD_STATUSES },
        nextFollowUpAt: { lte: new Date() },
      },
    }),
    seesAllLeads(viewer)
      ? prisma.lead.count({
          where: {
            dealerId: context.dealerId,
            status: { in: OPEN_LEAD_STATUSES },
            assignedToId: null,
          },
        })
      : null,
  ]);

  return {
    hasStorefront: true,
    statusCounts,
    newCount: statusCounts.NEW,
    followUpsDue,
    unassigned,
  };
};

// people a lead can be assigned to: the owner and active staff
const getAssignees = async (user: RequestUser) => {
  const { context, dealerId } = await loadViewer(user);

  const [owner, staff] = await Promise.all([
    prisma.user.findUniqueOrThrow({
      where: { id: context.ownerId },
      select: personSelect,
    }),
    prisma.dealerStaff.findMany({
      where: { dealerId, isActive: true },
      orderBy: { createdAt: "asc" },
      select: { staffRole: true, user: { select: personSelect } },
    }),
  ]);

  return [
    { ...owner, staffRole: null, isOwner: true },
    ...staff.map((member) => ({
      ...member.user,
      staffRole: member.staffRole,
      isOwner: false,
    })),
  ];
};

// ============================================
// System (event handlers and jobs)
// ============================================

/*
 * A buyer's chat, offer or test ride on a dealer listing becomes a lead
 * (or a timeline entry on their open lead). Runs after commit; the advisory
 * lock keeps one open lead per dealer + buyer + listing.
 */
const recordSystemLead = async (input: ISystemLeadInput) => {
  const dealer = await prisma.dealer.findUnique({
    where: { ownerId: input.sellerId },
    select: { id: true },
  });

  if (!dealer) return null;

  const buyer = await prisma.user.findUnique({
    where: { id: input.buyerId },
    select: { name: true, phone: true, email: true },
  });

  if (!buyer) return null;

  const result = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`lead:${dealer.id}:${input.buyerId}:${input.listingId}`}::text))`;

    const existing = await tx.lead.findMany({
      where: {
        dealerId: dealer.id,
        buyerId: input.buyerId,
        listingId: input.listingId,
      },
      orderBy: { createdAt: "desc" },
      select: { id: true, status: true, closedAt: true },
    });

    const decision = decideSystemLead({
      source: input.source,
      existing,
      now: new Date(),
    });

    if (decision.action === "SKIP") return null;

    const now = new Date();

    if (decision.action === "UPDATE") {
      const lead = existing.find((item) => item.id === decision.leadId);
      const advance =
        input.source === LeadSource.TEST_RIDE &&
        lead &&
        shouldAdvanceToTestRide(lead.status);

      await tx.lead.update({
        where: { id: decision.leadId },
        data: {
          lastActivityAt: now,
          ...(advance && { status: LeadStatus.TEST_RIDE, testRideAt: now }),
          // keep the newest thread linked
          conversationId: input.conversationId,
        },
      });

      await addActivity(
        tx,
        decision.leadId,
        null,
        LeadActivityType.SYSTEM,
        input.activity,
        input.data,
      );

      if (advance && lead) {
        await addActivity(
          tx,
          decision.leadId,
          null,
          LeadActivityType.STATUS_CHANGE,
          `${LEAD_STATUS_TEXT[lead.status]} → ${LEAD_STATUS_TEXT.TEST_RIDE} (test ride requested)`,
          { from: lead.status, to: LeadStatus.TEST_RIDE },
        );
      }

      return { leadId: decision.leadId, created: false };
    }

    const created = await tx.lead.create({
      data: {
        dealerId: dealer.id,
        listingId: input.listingId,
        buyerId: input.buyerId,
        conversationId: input.conversationId,
        fullName: buyer.name,
        phone: buyer.phone,
        email: buyer.email,
        source: input.source,
        status:
          input.source === LeadSource.TEST_RIDE
            ? LeadStatus.TEST_RIDE
            : LeadStatus.NEW,
        ...(input.source === LeadSource.TEST_RIDE && { testRideAt: now }),
        lastActivityAt: now,
      },
      select: { id: true },
    });

    await addActivity(
      tx,
      created.id,
      null,
      LeadActivityType.SYSTEM,
      input.activity,
      input.data,
    );

    return { leadId: created.id, created: true };
  });

  if (result?.created) {
    const lead = await prisma.lead.findUniqueOrThrow({
      where: { id: result.leadId },
      include: leadInclude,
    });

    appEvents.emit("lead.created", { ...toLeadRef(lead), createdById: null });
  }

  return result;
};

/*
 * scheduled job "lead-follow-up" (and the hourly sweep). Sent once per
 * lead + due time; a changed or cleared date makes an old job a no-op.
 */
const sendFollowUpReminder = async (data: ILeadFollowUpJob) => {
  const dueAt = new Date(data.dueAt);

  const lead = await prisma.lead.findUnique({
    where: { id: data.leadId },
    include: leadInclude,
  });

  if (
    !lead ||
    !isOpenLeadStatus(lead.status) ||
    lead.nextFollowUpAt?.getTime() !== dueAt.getTime()
  ) {
    return false;
  }

  const isFirst = await redisClient.set(
    `lead-follow-up:${lead.id}:${dueAt.getTime()}`,
    "1",
    { condition: "NX", expiration: { type: "EX", value: 7 * 24 * 60 * 60 } },
  );

  if (!isFirst) return false;

  appEvents.emit("lead.followUpDue", {
    ...toLeadRef(lead),
    recipientId: lead.assignedToId ?? lead.dealer.ownerId,
    dueAt,
  });

  return true;
};

// catches reminders Redis may have lost (due in the last 2 hours)
const sendDueFollowUps = async () => {
  const now = Date.now();

  const leads = await prisma.lead.findMany({
    where: {
      status: { in: OPEN_LEAD_STATUSES },
      nextFollowUpAt: {
        lte: new Date(now),
        gte: new Date(now - 2 * 60 * 60 * 1000),
      },
    },
    select: { id: true, nextFollowUpAt: true },
    take: 500,
  });

  let sent = 0;

  for (const lead of leads) {
    if (
      lead.nextFollowUpAt &&
      (await sendFollowUpReminder({
        leadId: lead.id,
        dueAt: lead.nextFollowUpAt.toISOString(),
      }))
    ) {
      sent += 1;
    }
  }

  return sent;
};

export const LeadService = {
  createLead,
  getLeads,
  getLeadBoard,
  getLeadById,
  updateLead,
  updateLeadStatus,
  assignLead,
  addLeadActivity,
  deleteLead,
  getLeadSummary,
  getAssignees,
  recordSystemLead,
  sendFollowUpReminder,
  sendDueFollowUps,
};
