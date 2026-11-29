import { z } from "zod";
import { PLAN_CODE_REGEX, PLAN_PERKS_MAX } from "./plan.utils";

const PriceZodSchema = z.coerce
  .number({ message: "Price must be a number" })
  .min(0, "Price cannot be negative")
  .max(10_000_000, "Price looks too high");

const CountZodSchema = (label: string, max: number) =>
  z.coerce
    .number({ message: `${label} must be a number` })
    .int(`${label} must be a whole number`)
    .min(0, `${label} cannot be negative`)
    .max(max, `${label} must be at most ${max}`);

const PerksZodSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1, "A perk cannot be empty")
      .max(80, "Each perk must be at most 80 characters"),
  )
  .max(PLAN_PERKS_MAX, `Add at most ${PLAN_PERKS_MAX} perks`);

const CodeZodSchema = z
  .string({ message: "Code is required" })
  .trim()
  .toUpperCase()
  .regex(
    PLAN_CODE_REGEX,
    "Code must be 2-30 characters: capital letters, digits and _ (e.g. PRO)",
  );

export const CreatePlanZodSchema = z.object({
  code: CodeZodSchema,
  name: z
    .string({ message: "Name is required" })
    .trim()
    .min(2, "Name must be at least 2 characters")
    .max(40, "Name must be at most 40 characters"),
  description: z
    .string()
    .trim()
    .max(300, "Description must be at most 300 characters")
    .optional(),
  audience: z.enum(["SELLER", "DEALER"], {
    message: "Audience must be SELLER or DEALER",
  }),
  priceMonthly: PriceZodSchema,
  priceYearly: PriceZodSchema,
  maxActiveListings: CountZodSchema("Active listing limit", 10_000),
  featuredCredits: CountZodSchema("Featured credits", 1_000).optional(),
  topSearchCredits: CountZodSchema("Top-of-search credits", 1_000).optional(),
  maxDealerStaff: CountZodSchema("Staff limit", 500).nullable().optional(),
  perks: PerksZodSchema.optional(),
  isDefault: z.boolean().optional(),
  isActive: z.boolean().optional(),
  sortOrder: CountZodSchema("Sort order", 1_000).optional(),
});

export const UpdatePlanZodSchema = z.object({
  code: CodeZodSchema.optional(),
  name: z
    .string()
    .trim()
    .min(2, "Name must be at least 2 characters")
    .max(40, "Name must be at most 40 characters")
    .optional(),
  description: z
    .string()
    .trim()
    .max(300, "Description must be at most 300 characters")
    .optional(),
  priceMonthly: PriceZodSchema.optional(),
  priceYearly: PriceZodSchema.optional(),
  maxActiveListings: CountZodSchema("Active listing limit", 10_000).optional(),
  featuredCredits: CountZodSchema("Featured credits", 1_000).optional(),
  topSearchCredits: CountZodSchema("Top-of-search credits", 1_000).optional(),
  maxDealerStaff: CountZodSchema("Staff limit", 500).nullable().optional(),
  perks: PerksZodSchema.optional(),
  isDefault: z.boolean().optional(),
  isActive: z.boolean().optional(),
  sortOrder: CountZodSchema("Sort order", 1_000).optional(),
});
