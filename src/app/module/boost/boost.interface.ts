import { BoostSource, BoostType } from "../../../generated/prisma/enums";

export interface ICreateBoostPackagePayload {
  name: string;
  description?: string;
  type: BoostType;
  durationDays: number;
  price: number;
  isActive?: boolean;
  sortOrder?: number;
}

export interface IUpdateBoostPackagePayload {
  name?: string;
  description?: string;
  durationDays?: number;
  price?: number;
  isActive?: boolean;
  sortOrder?: number;
}

export interface IApplyBoostCreditPayload {
  listingId: string;
  type: BoostType;
}

export interface ICancelBoostPayload {
  reason: string;
}

// BoostService.createBoostInTx input (purchases, credits and admin grants)
export interface ICreateBoostInput {
  listingId: string;
  type: BoostType;
  days: number;
  source: BoostSource;
  purchasedById: string;
  packageId?: string | null;
  invoiceId?: string | null;
  subscriptionId?: string | null;
  needsReview?: boolean;
}

// event payload (appEvents)
export interface IBoostRef {
  boostId: string;
  listingId: string;
  listingTitle: string;
  listingSlug: string;
  sellerId: string;
  purchasedById: string;
  type: BoostType;
  startsAt: Date;
  endsAt: Date;
}
