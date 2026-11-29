import { z } from "zod";

export const RejectReferralZodSchema = z.object({
  reason: z
    .string({ message: "Add a reason" })
    .trim()
    .min(3, "Add a reason (at least 3 characters)")
    .max(300, "Reason must be at most 300 characters"),
});
