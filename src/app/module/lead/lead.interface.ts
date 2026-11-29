import {
  LeadActivityType,
  LeadSource,
  LeadStatus,
} from "../../../generated/prisma/enums";

export interface ICreateLeadPayload {
  fullName: string;
  phone?: string;
  email?: string;
  source: LeadSource;
  listingId?: string;
  assignedToId?: string;
  note?: string;
  nextFollowUpAt?: Date;
}

export interface IUpdateLeadPayload {
  fullName?: string;
  phone?: string | null;
  email?: string | null;
  listingId?: string | null;
  nextFollowUpAt?: Date | null;
}

export interface IUpdateLeadStatusPayload {
  status: LeadStatus;
  note?: string;
  lostReason?: string;
  soldPrice?: number;
}

export interface IAssignLeadPayload {
  // null = back to unassigned
  assignedToId: string | null;
}

export interface ICreateLeadActivityPayload {
  type: Extract<LeadActivityType, "NOTE" | "CALL">;
  body: string;
}

// a lead the system records from chat, an offer or a test ride (leadHandlers.ts)
export interface ISystemLeadInput {
  sellerId: string;
  buyerId: string;
  listingId: string;
  conversationId: string;
  source: Extract<LeadSource, "CHAT" | "OFFER" | "TEST_RIDE">;
  activity: string;
  data?: Record<string, unknown>;
}

// event payload (appEvents)
export interface ILeadRef {
  leadId: string;
  dealerId: string;
  ownerId: string;
  fullName: string;
  source: LeadSource;
  status: LeadStatus;
  listingTitle: string | null;
}

// BullMQ job payload (scheduled queue)
export interface ILeadFollowUpJob {
  leadId: string;
  // ISO time the follow-up was set for; a changed date makes the job a no-op
  dueAt: string;
}
