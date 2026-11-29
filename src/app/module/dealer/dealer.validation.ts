import { z } from "zod";
import { PhoneZodSchema } from "../auth/auth.validation";
import { SLUG_MAX, SLUG_MIN, SLUG_REGEX } from "./dealer.utils";

const TIME_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

const OptionalText = (label: string, max: number) =>
  z.string().trim().max(max, `${label} must be at most ${max} characters`);

const OpeningHoursZodSchema = z
  .array(
    z
      .object({
        dayOfWeek: z.coerce
          .number({ message: "Day must be a number" })
          .int()
          .min(0, "Day must be 0 (Sunday) to 6 (Saturday)")
          .max(6, "Day must be 0 (Sunday) to 6 (Saturday)"),
        open: z.string().regex(TIME_REGEX, "Opening time must be HH:mm"),
        close: z.string().regex(TIME_REGEX, "Closing time must be HH:mm"),
      })
      .refine((hour) => hour.open < hour.close, {
        message: "Closing time must be after opening time",
        path: ["close"],
      }),
    { message: "Opening hours must be a list" },
  )
  .max(7, "One row per day at most")
  .refine(
    (hours) =>
      new Set(hours.map((hour) => hour.dayOfWeek)).size === hours.length,
    { message: "Each day can appear only once in opening hours" },
  );

const WebsiteZodSchema = z
  .url({ message: "Website must be a valid URL", protocol: /^https?$/ })
  .max(200, "Website must be at most 200 characters");

const LatitudeZodSchema = z.number().min(-90).max(90);

const LongitudeZodSchema = z.number().min(-180).max(180);

export const CreateDealerZodSchema = z
  .object({
    businessName: z
      .string({ message: "Business name is required" })
      .trim()
      .min(2, "Business name must be at least 2 characters")
      .max(80, "Business name must be at most 80 characters"),
    tagline: OptionalText("Tagline", 120).optional(),
    description: OptionalText("Description", 3000).optional(),
    phone: PhoneZodSchema.optional(),
    email: z
      .email("Enter a valid email address")
      .trim()
      .toLowerCase()
      .optional(),
    website: WebsiteZodSchema.optional(),
    address: OptionalText("Address", 200).optional(),
    division: z
      .string({ message: "Division is required" })
      .trim()
      .min(1, "Division is required")
      .max(40),
    district: z
      .string({ message: "District is required" })
      .trim()
      .min(1, "District is required")
      .max(40),
    area: OptionalText("Area", 100).optional(),
    latitude: LatitudeZodSchema.optional(),
    longitude: LongitudeZodSchema.optional(),
    openingHours: OpeningHoursZodSchema.optional(),
  })
  .refine(
    (data) => (data.latitude === undefined) === (data.longitude === undefined),
    {
      message: "Latitude and longitude must be sent together",
      path: ["latitude"],
    },
  );

export const UpdateDealerZodSchema = z
  .object({
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .min(SLUG_MIN, `Storefront link must be at least ${SLUG_MIN} characters`)
      .max(SLUG_MAX, `Storefront link must be at most ${SLUG_MAX} characters`)
      .regex(
        SLUG_REGEX,
        "Storefront link can use lowercase letters, numbers and single dashes",
      )
      .optional(),
    businessName: z
      .string()
      .trim()
      .min(2, "Business name must be at least 2 characters")
      .max(80, "Business name must be at most 80 characters")
      .optional(),
    tagline: OptionalText("Tagline", 120).nullable().optional(),
    description: OptionalText("Description", 3000).optional(),
    phone: PhoneZodSchema.nullable().optional(),
    email: z
      .email("Enter a valid email address")
      .trim()
      .toLowerCase()
      .nullable()
      .optional(),
    website: WebsiteZodSchema.nullable().optional(),
    address: OptionalText("Address", 200).nullable().optional(),
    division: z
      .string()
      .trim()
      .min(1, "Division is required")
      .max(40)
      .optional(),
    district: z
      .string()
      .trim()
      .min(1, "District is required")
      .max(40)
      .optional(),
    area: OptionalText("Area", 100).nullable().optional(),
    latitude: LatitudeZodSchema.nullable().optional(),
    longitude: LongitudeZodSchema.nullable().optional(),
    openingHours: OpeningHoursZodSchema.optional(),
    removeLogo: z.boolean().optional(),
    removeCover: z.boolean().optional(),
  })
  .refine(
    (data) => (data.latitude === undefined) === (data.longitude === undefined),
    {
      message: "Latitude and longitude must be sent together",
      path: ["latitude"],
    },
  )
  .refine(
    (data) => (data.division === undefined) === (data.district === undefined),
    {
      message: "Division and district must be sent together",
      path: ["district"],
    },
  );

export const UpdateDealerStatusZodSchema = z
  .object({
    isActive: z.boolean({ message: "isActive must be true or false" }),
    reason: OptionalText("Reason", 500).optional(),
  })
  .refine((data) => data.isActive || Boolean(data.reason), {
    message: "Add a reason the dealer will see",
    path: ["reason"],
  });

// ============================================
// Staff
// ============================================

const StaffRoleZodSchema = z.enum(["MANAGER", "SALES"], {
  message: "Staff role must be MANAGER or SALES",
});

export const CreateDealerStaffZodSchema = z.object({
  name: z
    .string({ message: "Name is required" })
    .trim()
    .min(2, "Name must be at least 2 characters")
    .max(60, "Name must be at most 60 characters"),
  email: z.email("Enter a valid email address").trim().toLowerCase(),
  phone: PhoneZodSchema.optional(),
  staffRole: StaffRoleZodSchema.default("SALES"),
});

export const UpdateDealerStaffZodSchema = z
  .object({
    staffRole: StaffRoleZodSchema.optional(),
    isActive: z
      .boolean({ message: "isActive must be true or false" })
      .optional(),
  })
  .refine(
    (data) => data.staffRole !== undefined || data.isActive !== undefined,
    {
      message: "Nothing to update",
    },
  );

// ============================================
// CSV inventory import (multipart: "file" + "data")
// ============================================

export const CreateInventoryImportZodSchema = z.object({
  vehicleTypeId: z.uuid("Choose a vehicle type"),
});
