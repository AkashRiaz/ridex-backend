import { z } from "zod";
import { InvoiceTargetZodSchema } from "../invoice/invoice.validation";
import { COUPON_CODE_REGEX } from "./coupon.utils";

const CouponCodeZodSchema = z
  .string({ message: "Coupon code is required" })
  .trim()
  .toUpperCase()
  .regex(
    COUPON_CODE_REGEX,
    "Coupon code must be 3-30 characters: letters, digits, - and _",
  );

const MoneyZodSchema = (label: string) =>
  z.coerce
    .number({ message: `${label} must be a number` })
    .min(0, `${label} cannot be negative`)
    .max(10_000_000, `${label} looks too high`);

const DateZodSchema = (label: string) =>
  z.coerce.date({ message: `${label} must be a valid date` });

const LimitZodSchema = (label: string, max: number) =>
  z.coerce
    .number({ message: `${label} must be a number` })
    .int(`${label} must be a whole number`)
    .min(1, `${label} must be at least 1`)
    .max(max, `${label} must be at most ${max}`);

const couponFields = {
  description: z
    .string()
    .trim()
    .max(200, "Description must be at most 200 characters"),
  discountType: z.enum(["PERCENT", "FIXED"], {
    message: "Discount type must be PERCENT or FIXED",
  }),
  value: z.coerce
    .number({ message: "Value must be a number" })
    .positive("Value must be more than 0")
    .max(10_000_000, "Value looks too high"),
  maxDiscount: MoneyZodSchema("Maximum discount").nullable(),
  minAmount: MoneyZodSchema("Minimum amount").nullable(),
  appliesTo: z.enum(["ALL", "SUBSCRIPTION", "BOOST"], {
    message: "Applies to must be ALL, SUBSCRIPTION or BOOST",
  }),
  planIds: z.array(z.uuid("Invalid plan ID")).max(20, "Pick at most 20 plans"),
  startsAt: DateZodSchema("Start date").nullable(),
  endsAt: DateZodSchema("End date").nullable(),
  maxRedemptions: LimitZodSchema("Total uses", 1_000_000).nullable(),
  perUserLimit: LimitZodSchema("Uses per user", 100),
  isActive: z.boolean(),
};

const percentWithinRange = (data: { discountType?: string; value?: number }) =>
  data.discountType !== "PERCENT" || (data.value ?? 0) <= 100;

const endsAfterStart = (data: {
  startsAt?: Date | null;
  endsAt?: Date | null;
}) =>
  !data.startsAt ||
  !data.endsAt ||
  data.endsAt.getTime() > data.startsAt.getTime();

export const CreateCouponZodSchema = z
  .object({
    code: CouponCodeZodSchema,
    description: couponFields.description.optional(),
    discountType: couponFields.discountType,
    value: couponFields.value,
    maxDiscount: couponFields.maxDiscount.optional(),
    minAmount: couponFields.minAmount.optional(),
    appliesTo: couponFields.appliesTo.optional(),
    planIds: couponFields.planIds.optional(),
    startsAt: couponFields.startsAt.optional(),
    endsAt: couponFields.endsAt.optional(),
    maxRedemptions: couponFields.maxRedemptions.optional(),
    perUserLimit: couponFields.perUserLimit.optional(),
    isActive: couponFields.isActive.optional(),
  })
  .refine(percentWithinRange, {
    message: "A percent discount must be at most 100",
    path: ["value"],
  })
  .refine(endsAfterStart, {
    message: "The end date must be after the start date",
    path: ["endsAt"],
  });

// the code and discount type are fixed once created (invoices keep a snapshot)
export const UpdateCouponZodSchema = z
  .object({
    description: couponFields.description.optional(),
    value: couponFields.value.optional(),
    maxDiscount: couponFields.maxDiscount.optional(),
    minAmount: couponFields.minAmount.optional(),
    appliesTo: couponFields.appliesTo.optional(),
    planIds: couponFields.planIds.optional(),
    startsAt: couponFields.startsAt.optional(),
    endsAt: couponFields.endsAt.optional(),
    maxRedemptions: couponFields.maxRedemptions.optional(),
    perUserLimit: couponFields.perUserLimit.optional(),
    isActive: couponFields.isActive.optional(),
  })
  .refine(endsAfterStart, {
    message: "The end date must be after the start date",
    path: ["endsAt"],
  });

/*
 * POST /coupons/validate: the same body as POST /invoices, with a code.
 * Returns the full price quote without reserving the coupon.
 */
export const ValidateCouponZodSchema = InvoiceTargetZodSchema.and(
  z.object({ couponCode: CouponCodeZodSchema }),
);
