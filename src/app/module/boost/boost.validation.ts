import { z } from "zod";

const BoostTypeZodSchema = z.enum(["FEATURED", "TOP_SEARCH"], {
  message: "Boost type must be FEATURED or TOP_SEARCH",
});

const packageFields = {
  name: z
    .string({ message: "Name is required" })
    .trim()
    .min(2, "Name must be at least 2 characters")
    .max(60, "Name must be at most 60 characters"),
  description: z
    .string()
    .trim()
    .max(200, "Description must be at most 200 characters"),
  durationDays: z.coerce
    .number({ message: "Duration must be a number" })
    .int("Duration must be a whole number of days")
    .min(1, "Duration must be at least 1 day")
    .max(90, "Duration must be at most 90 days"),
  price: z.coerce
    .number({ message: "Price must be a number" })
    .positive("Price must be more than 0")
    .max(1_000_000, "Price looks too high"),
  isActive: z.boolean(),
  sortOrder: z.coerce
    .number({ message: "Sort order must be a number" })
    .int("Sort order must be a whole number")
    .min(0, "Sort order cannot be negative")
    .max(1_000, "Sort order must be at most 1000"),
};

export const CreateBoostPackageZodSchema = z.object({
  name: packageFields.name,
  description: packageFields.description.optional(),
  type: BoostTypeZodSchema,
  durationDays: packageFields.durationDays,
  price: packageFields.price,
  isActive: packageFields.isActive.optional(),
  sortOrder: packageFields.sortOrder.optional(),
});

// the type is fixed: past boosts and invoices refer to it
export const UpdateBoostPackageZodSchema = z.object({
  name: packageFields.name.optional(),
  description: packageFields.description.optional(),
  durationDays: packageFields.durationDays.optional(),
  price: packageFields.price.optional(),
  isActive: packageFields.isActive.optional(),
  sortOrder: packageFields.sortOrder.optional(),
});

export const ApplyBoostCreditZodSchema = z.object({
  listingId: z.uuid("Choose a listing"),
  type: BoostTypeZodSchema,
});

export const CancelBoostZodSchema = z.object({
  reason: z
    .string({ message: "Add a reason" })
    .trim()
    .min(3, "Add a reason the seller will see")
    .max(300, "Reason must be at most 300 characters"),
});
