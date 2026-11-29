import {
  DealerStaffRole,
  LeadSource,
  LeadStatus,
  Role,
} from "../../../generated/prisma/enums";

// ============================================
// Constants
// ============================================

// the CRM is for dealers and their staff only
export const LEAD_ROLES: Role[] = [Role.DEALER, Role.DEALER_STAFF];

export const LEAD_NOTE_MAX = 1000;

// a chat after a lead was closed this recently does not open a new one
export const LEAD_REOPEN_DAYS = 30;

// SOLD / LOST cards stay on the board this long
export const BOARD_CLOSED_DAYS = 30;

export const BOARD_COLUMN_SIZE = 20;

export const OPEN_LEAD_STATUSES: LeadStatus[] = [
  LeadStatus.NEW,
  LeadStatus.CONTACTED,
  LeadStatus.TEST_RIDE,
];

export const CLOSED_LEAD_STATUSES: LeadStatus[] = [
  LeadStatus.SOLD,
  LeadStatus.LOST,
];

export const isOpenLeadStatus = (status: LeadStatus) =>
  OPEN_LEAD_STATUSES.includes(status);

// sources a person types in; system sources come from chat, offers and test rides
export const MANUAL_LEAD_SOURCES: LeadSource[] = [
  LeadSource.PHONE,
  LeadSource.WALK_IN,
  LeadSource.OTHER,
];

// ============================================
// Pipeline (pure, unit-tested)
// ============================================

/*
 * NEW → CONTACTED → TEST_RIDE → SOLD, LOST from any open stage.
 * A sale can close straight from any open stage (a walk-in who buys on
 * the spot). TEST_RIDE can step back to CONTACTED (the ride was cancelled).
 * LOST → CONTACTED is a reopen (owner or manager only).
 */
export const LEAD_TRANSITIONS: Record<LeadStatus, LeadStatus[]> = {
  NEW: [
    LeadStatus.CONTACTED,
    LeadStatus.TEST_RIDE,
    LeadStatus.SOLD,
    LeadStatus.LOST,
  ],
  CONTACTED: [LeadStatus.TEST_RIDE, LeadStatus.SOLD, LeadStatus.LOST],
  TEST_RIDE: [LeadStatus.CONTACTED, LeadStatus.SOLD, LeadStatus.LOST],
  SOLD: [],
  LOST: [LeadStatus.CONTACTED],
};

export const canTransitionLead = (from: LeadStatus, to: LeadStatus) =>
  LEAD_TRANSITIONS[from].includes(to);

export const isReopen = (from: LeadStatus, to: LeadStatus) =>
  from === LeadStatus.LOST && to === LeadStatus.CONTACTED;

/*
 * Timestamp column set when a lead enters a stage.
 */
export const leadStageTimestampField = (status: LeadStatus) => {
  switch (status) {
    case LeadStatus.CONTACTED:
      return "contactedAt" as const;
    case LeadStatus.TEST_RIDE:
      return "testRideAt" as const;
    case LeadStatus.SOLD:
    case LeadStatus.LOST:
      return "closedAt" as const;
    default:
      return null;
  }
};

// ============================================
// Visibility (pure, unit-tested)
// ============================================

export type TLeadViewer = {
  userId: string;
  isOwner: boolean;
  staffRole: DealerStaffRole | null;
};

// owner and managers see the whole pipeline; sales staff only their own leads
export const seesAllLeads = (viewer: TLeadViewer) =>
  viewer.isOwner || viewer.staffRole === DealerStaffRole.MANAGER;

export const canViewLead = (
  viewer: TLeadViewer,
  lead: { assignedToId: string | null },
) => seesAllLeads(viewer) || lead.assignedToId === viewer.userId;

// ============================================
// System leads from chat, offers and test rides (pure, unit-tested)
// ============================================

export type TSystemLeadDecision =
  | { action: "CREATE" }
  | { action: "UPDATE"; leadId: string }
  | { action: "SKIP"; reason: "OPEN_CHAT" | "RECENTLY_CLOSED" };

/*
 * One open lead per dealer + buyer + listing.
 * - an open lead exists → a chat changes nothing; an offer or a test ride
 *   is added to its timeline
 * - no open lead → a new one, except a chat within LEAD_REOPEN_DAYS of a
 *   closed lead (offers and test rides are strong intent and always count)
 */
export const decideSystemLead = (input: {
  source: LeadSource;
  existing: { id: string; status: LeadStatus; closedAt: Date | null }[];
  now: Date;
  reopenDays?: number;
}): TSystemLeadDecision => {
  const open = input.existing.find((lead) => isOpenLeadStatus(lead.status));

  if (open) {
    return input.source === LeadSource.CHAT
      ? { action: "SKIP", reason: "OPEN_CHAT" }
      : { action: "UPDATE", leadId: open.id };
  }

  if (input.source === LeadSource.CHAT) {
    const cutoff =
      input.now.getTime() -
      (input.reopenDays ?? LEAD_REOPEN_DAYS) * 24 * 60 * 60 * 1000;

    const recentlyClosed = input.existing.some(
      (lead) => lead.closedAt && lead.closedAt.getTime() >= cutoff,
    );

    if (recentlyClosed) return { action: "SKIP", reason: "RECENTLY_CLOSED" };
  }

  return { action: "CREATE" };
};

// a test ride request moves an early lead forward; later stages are kept
export const shouldAdvanceToTestRide = (status: LeadStatus) =>
  status === LeadStatus.NEW || status === LeadStatus.CONTACTED;

// ============================================
// Copy
// ============================================

export const LEAD_STATUS_TEXT: Record<LeadStatus, string> = {
  NEW: "New",
  CONTACTED: "Contacted",
  TEST_RIDE: "Test ride",
  SOLD: "Sold",
  LOST: "Lost",
};

export const LEAD_SOURCE_TEXT: Record<LeadSource, string> = {
  CHAT: "chat",
  OFFER: "an offer",
  TEST_RIDE: "a test ride request",
  PHONE: "a phone call",
  WALK_IN: "a showroom visit",
  OTHER: "another channel",
};
