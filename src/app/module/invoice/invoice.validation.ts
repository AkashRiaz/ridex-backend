import { z } from "zod";
import { COUPON_CODE_REGEX } from "../coupon/coupon.utils";

const OptionalCouponCodeZodSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(
    COUPON_CODE_REGEX,
    "Coupon code must be 3-30 characters: letters, digits, - and _",
  )
  .optional();

/*
 * What is being bought. The server prices it; the client never sends amounts.
 */
export const InvoiceTargetZodSchema = z.discriminatedUnion(
  "purpose",
  [
    z.object({
      purpose: z.literal("SUBSCRIPTION"),
      planId: z.uuid("Choose a plan"),
      billingCycle: z.enum(["MONTHLY", "YEARLY"], {
        message: "Billing cycle must be MONTHLY or YEARLY",
      }),
      couponCode: OptionalCouponCodeZodSchema,
    }),
    z.object({
      purpose: z.literal("BOOST"),
      listingId: z.uuid("Choose a listing"),
      boostPackageId: z.uuid("Choose a boost package"),
      couponCode: OptionalCouponCodeZodSchema,
    }),
  ],
  { message: "Purpose must be SUBSCRIPTION or BOOST" },
);

export const CreateInvoiceZodSchema = InvoiceTargetZodSchema;

export const CancelInvoiceZodSchema = z.object({
  reason: z
    .string()
    .trim()
    .max(200, "Reason must be at most 200 characters")
    .optional(),
});
