import { describe, expect, it } from "vitest";
import {
  LEAD_TRANSITIONS,
  canTransitionLead,
  canViewLead,
  decideSystemLead,
  isReopen,
  leadStageTimestampField,
  seesAllLeads,
  shouldAdvanceToTestRide,
} from "../src/app/module/lead/lead.utils";
import {
  AssignLeadZodSchema,
  CreateLeadActivityZodSchema,
  CreateLeadZodSchema,
  UpdateLeadStatusZodSchema,
  UpdateLeadZodSchema,
} from "../src/app/module/lead/lead.validation";

const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const SALES_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_ID = "33333333-3333-4333-8333-333333333333";

const now = new Date("2026-11-24T10:00:00Z");
const daysAgo = (days: number) =>
  new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

// ============================================
// Pipeline
// ============================================

describe("lead pipeline", () => {
  it("moves forward through the stages", () => {
    expect(canTransitionLead("NEW", "CONTACTED")).toBe(true);
    expect(canTransitionLead("CONTACTED", "TEST_RIDE")).toBe(true);
    expect(canTransitionLead("TEST_RIDE", "SOLD")).toBe(true);
  });

  it("can close as sold or lost from any open stage", () => {
    for (const from of ["NEW", "CONTACTED", "TEST_RIDE"] as const) {
      expect(canTransitionLead(from, "SOLD")).toBe(true);
      expect(canTransitionLead(from, "LOST")).toBe(true);
    }
  });

  it("never goes back to NEW, and SOLD is final", () => {
    for (const from of Object.keys(
      LEAD_TRANSITIONS,
    ) as (keyof typeof LEAD_TRANSITIONS)[]) {
      expect(canTransitionLead(from, "NEW")).toBe(false);
    }
    expect(LEAD_TRANSITIONS.SOLD).toEqual([]);
  });

  it("steps a test ride back to contacted, and reopens lost as contacted", () => {
    expect(canTransitionLead("TEST_RIDE", "CONTACTED")).toBe(true);
    expect(canTransitionLead("LOST", "CONTACTED")).toBe(true);
    expect(canTransitionLead("LOST", "SOLD")).toBe(false);
    expect(isReopen("LOST", "CONTACTED")).toBe(true);
    expect(isReopen("TEST_RIDE", "CONTACTED")).toBe(false);
  });

  it("stamps the stage timestamps", () => {
    expect(leadStageTimestampField("CONTACTED")).toBe("contactedAt");
    expect(leadStageTimestampField("TEST_RIDE")).toBe("testRideAt");
    expect(leadStageTimestampField("SOLD")).toBe("closedAt");
    expect(leadStageTimestampField("LOST")).toBe("closedAt");
    expect(leadStageTimestampField("NEW")).toBeNull();
  });

  it("advances only early leads to test ride", () => {
    expect(shouldAdvanceToTestRide("NEW")).toBe(true);
    expect(shouldAdvanceToTestRide("CONTACTED")).toBe(true);
    expect(shouldAdvanceToTestRide("TEST_RIDE")).toBe(false);
    expect(shouldAdvanceToTestRide("SOLD")).toBe(false);
  });
});

// ============================================
// Visibility
// ============================================

describe("who sees which leads", () => {
  const owner = { userId: OWNER_ID, isOwner: true, staffRole: null };
  const manager = {
    userId: OTHER_ID,
    isOwner: false,
    staffRole: "MANAGER" as const,
  };
  const sales = {
    userId: SALES_ID,
    isOwner: false,
    staffRole: "SALES" as const,
  };

  it("shows the owner and managers everything", () => {
    expect(seesAllLeads(owner)).toBe(true);
    expect(seesAllLeads(manager)).toBe(true);
    expect(canViewLead(manager, { assignedToId: null })).toBe(true);
  });

  it("shows sales staff only their own leads", () => {
    expect(seesAllLeads(sales)).toBe(false);
    expect(canViewLead(sales, { assignedToId: SALES_ID })).toBe(true);
    expect(canViewLead(sales, { assignedToId: OTHER_ID })).toBe(false);
    expect(canViewLead(sales, { assignedToId: null })).toBe(false);
  });
});

// ============================================
// Leads from chat, offers and test rides
// ============================================

describe("decideSystemLead", () => {
  it("creates a lead for a first inquiry", () => {
    expect(decideSystemLead({ source: "CHAT", existing: [], now })).toEqual({
      action: "CREATE",
    });
  });

  it("never duplicates an open lead", () => {
    const existing = [
      { id: "lead-1", status: "CONTACTED" as const, closedAt: null },
    ];

    expect(decideSystemLead({ source: "CHAT", existing, now })).toEqual({
      action: "SKIP",
      reason: "OPEN_CHAT",
    });
    expect(decideSystemLead({ source: "OFFER", existing, now })).toEqual({
      action: "UPDATE",
      leadId: "lead-1",
    });
    expect(decideSystemLead({ source: "TEST_RIDE", existing, now })).toEqual({
      action: "UPDATE",
      leadId: "lead-1",
    });
  });

  it("ignores a chat soon after a lead was closed, but not an offer", () => {
    const existing = [
      { id: "lead-1", status: "LOST" as const, closedAt: daysAgo(5) },
    ];

    expect(decideSystemLead({ source: "CHAT", existing, now })).toEqual({
      action: "SKIP",
      reason: "RECENTLY_CLOSED",
    });
    expect(decideSystemLead({ source: "OFFER", existing, now })).toEqual({
      action: "CREATE",
    });
  });

  it("opens a new lead for a chat long after the old one closed", () => {
    const existing = [
      { id: "lead-1", status: "SOLD" as const, closedAt: daysAgo(45) },
    ];

    expect(decideSystemLead({ source: "CHAT", existing, now })).toEqual({
      action: "CREATE",
    });
  });
});

// ============================================
// Validation
// ============================================

describe("lead validation", () => {
  it("needs a way to contact a manual lead", () => {
    expect(
      CreateLeadZodSchema.safeParse({
        fullName: "Walk-in buyer",
        source: "WALK_IN",
      }).success,
    ).toBe(false);
    expect(
      CreateLeadZodSchema.safeParse({
        fullName: "Walk-in buyer",
        source: "WALK_IN",
        phone: "01712345678",
      }).success,
    ).toBe(true);
  });

  it("only accepts manual sources from people", () => {
    expect(
      CreateLeadZodSchema.safeParse({
        fullName: "Someone",
        source: "CHAT",
        email: "a@b.com",
      }).success,
    ).toBe(false);
  });

  it("needs follow-ups in the future", () => {
    expect(
      CreateLeadZodSchema.safeParse({
        fullName: "Someone",
        source: "PHONE",
        email: "a@b.com",
        nextFollowUpAt: "2020-01-01T10:00:00Z",
      }).success,
    ).toBe(false);
    expect(
      UpdateLeadZodSchema.safeParse({ nextFollowUpAt: null }).success,
    ).toBe(true);
    expect(UpdateLeadZodSchema.safeParse({}).success).toBe(false);
  });

  it("needs a reason for lost leads", () => {
    expect(
      UpdateLeadStatusZodSchema.safeParse({ status: "LOST" }).success,
    ).toBe(false);
    expect(
      UpdateLeadStatusZodSchema.safeParse({
        status: "LOST",
        lostReason: "Bought elsewhere",
      }).success,
    ).toBe(true);
    expect(
      UpdateLeadStatusZodSchema.safeParse({
        status: "SOLD",
        soldPrice: "480000",
      }).success,
    ).toBe(true);
  });

  it("allows unassigning and only notes or calls as activities", () => {
    expect(AssignLeadZodSchema.safeParse({ assignedToId: null }).success).toBe(
      true,
    );
    expect(AssignLeadZodSchema.safeParse({}).success).toBe(false);
    expect(
      CreateLeadActivityZodSchema.safeParse({ type: "CALL", body: "No answer" })
        .success,
    ).toBe(true);
    expect(
      CreateLeadActivityZodSchema.safeParse({ type: "SYSTEM", body: "x" })
        .success,
    ).toBe(false);
    expect(
      CreateLeadActivityZodSchema.safeParse({ type: "NOTE", body: " " })
        .success,
    ).toBe(false);
  });
});
