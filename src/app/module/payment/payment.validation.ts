import { z } from "zod";

export const CreateCheckoutZodSchema = z.object({
  invoiceId: z.uuid("Invalid invoice ID"),
  gateway: z.enum(["BKASH", "SSLCOMMERZ", "MOCK"], {
    message: "Choose a payment gateway",
  }),
  method: z.enum(["MOBILE_WALLET", "CARD", "INTERNET_BANKING"], {
    message: "Choose a payment method",
  }),
});

export const MockCompleteZodSchema = z.object({
  outcome: z.enum(["success", "failure", "cancel"], {
    message: "Outcome must be success, failure or cancel",
  }),
});

export const RefundPaymentZodSchema = z.object({
  reason: z
    .string({ message: "Add a reason" })
    .trim()
    .min(3, "Add a reason for the refund")
    .max(300, "Reason must be at most 300 characters"),
  revokeBenefits: z.boolean().default(true),
});
