import { z } from "zod";

const ReasonZodSchema = z
  .string({ message: "Add a reason" })
  .trim()
  .min(3, "Add a reason (at least 3 characters)")
  .max(300, "Reason must be at most 300 characters");

export const GrantSubscriptionZodSchema = z.object({
  userId: z.uuid("Invalid user ID"),
  planId: z.uuid("Invalid plan ID"),
  days: z.coerce
    .number({ message: "Days must be a number" })
    .int("Days must be a whole number")
    .min(1, "Grant at least 1 day")
    .max(366, "Grant at most 366 days"),
  reason: ReasonZodSchema,
});

export const CancelSubscriptionByAdminZodSchema = z.object({
  reason: ReasonZodSchema,
});
