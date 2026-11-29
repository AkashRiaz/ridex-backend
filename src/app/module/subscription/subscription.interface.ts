import { BillingCycle } from "../../../generated/prisma/enums";
import { TPlanChangeKind } from "./subscription.utils";

export interface IGrantSubscriptionPayload {
  userId: string;
  planId: string;
  // length of the free period
  days: number;
  reason: string;
}

export interface ICancelSubscriptionByAdminPayload {
  reason: string;
}

// SubscriptionService.activateSubscriptionInTx input (payments and admin grants)
export interface IActivateSubscriptionInput {
  userId: string;
  planId: string;
  billingCycle: BillingCycle;
  kind: TPlanChangeKind | "grant";
  pricePaid: number;
  startsAt: Date;
  endsAt: Date;
  grantedById?: string | null;
  grantReason?: string | null;
}

// event payload (appEvents)
export interface ISubscriptionRef {
  subscriptionId: string;
  userId: string;
  planId: string;
  planName: string;
  periodStart: Date;
  periodEnd: Date;
}
