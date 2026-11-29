import {
  CouponDiscountType,
  CouponScope,
  InvoicePurpose,
} from "../../../generated/prisma/enums";

export interface ICreateCouponPayload {
  code: string;
  description?: string;
  discountType: CouponDiscountType;
  value: number;
  maxDiscount?: number | null;
  minAmount?: number | null;
  appliesTo?: CouponScope;
  planIds?: string[];
  startsAt?: Date | null;
  endsAt?: Date | null;
  maxRedemptions?: number | null;
  perUserLimit?: number;
  isActive?: boolean;
}

export interface IUpdateCouponPayload {
  description?: string;
  value?: number;
  maxDiscount?: number | null;
  minAmount?: number | null;
  appliesTo?: CouponScope;
  planIds?: string[];
  startsAt?: Date | null;
  endsAt?: Date | null;
  maxRedemptions?: number | null;
  perUserLimit?: number;
  isActive?: boolean;
}

// what a coupon is checked against when an invoice is priced
export interface ICouponCheckInput {
  code: string;
  userId: string;
  purpose: InvoicePurpose;
  planId: string | null;
  amount: number;
}
