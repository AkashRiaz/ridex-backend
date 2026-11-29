import { z } from "zod";
import { PhoneZodSchema } from "../auth/auth.validation";
import { LISTING_LIMITS } from "../listing/listing.validation";
import { LEAD_NOTE_MAX } from "./lead.utils";

const NoteZodSchema = z
  .string()
  .trim()
  .max(LEAD_NOTE_MAX, `Note must be at most ${LEAD_NOTE_MAX} characters`);

const FullNameZodSchema = z
  .string({ message: "Name is required" })
  .trim()
  .min(2, "Name must be at least 2 characters")
  .max(80, "Name must be at most 80 characters");

const EmailZodSchema = z
  .email("Enter a valid email address")
  .trim()
  .toLowerCase();

// a follow-up from a minute ago (clock drift) up to a year ahead
const FollowUpZodSchema = z.coerce
  .date({ message: "Follow-up must be a date and time" })
  .refine((date) => date.getTime() > Date.now() - 60_000, {
    message: "Follow-up must be in the future",
  })
  .refine((date) => date.getTime() < Date.now() + 366 * 24 * 60 * 60 * 1000, {
    message: "Follow-up must be within a year",
  });

export const CreateLeadZodSchema = z
  .object({
    fullName: FullNameZodSchema,
    phone: PhoneZodSchema.optional(),
    email: EmailZodSchema.optional(),
    source: z.enum(["PHONE", "WALK_IN", "OTHER"], {
      message: "Source must be PHONE, WALK_IN or OTHER",
    }),
    listingId: z.uuid("Invalid listing ID").optional(),
    assignedToId: z.uuid("Invalid staff member").optional(),
    note: NoteZodSchema.optional(),
    nextFollowUpAt: FollowUpZodSchema.optional(),
  })
  .refine((data) => Boolean(data.phone || data.email), {
    message: "Add a phone number or an email so the lead can be contacted",
    path: ["phone"],
  });

export const UpdateLeadZodSchema = z
  .object({
    fullName: FullNameZodSchema.optional(),
    phone: PhoneZodSchema.nullable().optional(),
    email: EmailZodSchema.nullable().optional(),
    listingId: z.uuid("Invalid listing ID").nullable().optional(),
    nextFollowUpAt: FollowUpZodSchema.nullable().optional(),
  })
  .refine((data) => Object.values(data).some((value) => value !== undefined), {
    message: "Nothing to update",
  });

export const UpdateLeadStatusZodSchema = z
  .object({
    status: z.enum(["NEW", "CONTACTED", "TEST_RIDE", "SOLD", "LOST"], {
      message: "Status must be NEW, CONTACTED, TEST_RIDE, SOLD or LOST",
    }),
    note: NoteZodSchema.optional(),
    lostReason: z
      .string()
      .trim()
      .max(300, "Reason must be at most 300 characters")
      .optional(),
    soldPrice: z.coerce
      .number({ message: "Sold price must be a number" })
      .min(
        LISTING_LIMITS.priceMin,
        `Sold price must be at least ${LISTING_LIMITS.priceMin}`,
      )
      .max(LISTING_LIMITS.priceMax, "Sold price is too high")
      .optional(),
  })
  .refine((data) => data.status !== "LOST" || Boolean(data.lostReason), {
    message: "Say why the lead was lost",
    path: ["lostReason"],
  });

export const AssignLeadZodSchema = z.object({
  assignedToId: z.uuid("Choose a staff member").nullable(),
});

export const CreateLeadActivityZodSchema = z.object({
  type: z.enum(["NOTE", "CALL"], { message: "Type must be NOTE or CALL" }),
  body: NoteZodSchema.min(1, "Write something first"),
});
