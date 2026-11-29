import { PlanAudience } from "../../../generated/prisma/enums";

export interface ICreatePlanPayload {
  code: string;
  name: string;
  description?: string;
  audience: PlanAudience;
  priceMonthly: number;
  priceYearly: number;
  maxActiveListings: number;
  featuredCredits?: number;
  topSearchCredits?: number;
  maxDealerStaff?: number | null;
  perks?: string[];
  isDefault?: boolean;
  isActive?: boolean;
  sortOrder?: number;
}

// the audience is fixed: subscriptions and limits depend on it
export interface IUpdatePlanPayload {
  code?: string;
  name?: string;
  description?: string;
  priceMonthly?: number;
  priceYearly?: number;
  maxActiveListings?: number;
  featuredCredits?: number;
  topSearchCredits?: number;
  maxDealerStaff?: number | null;
  perks?: string[];
  isDefault?: boolean;
  isActive?: boolean;
  sortOrder?: number;
}
