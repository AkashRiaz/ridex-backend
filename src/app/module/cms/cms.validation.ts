import { z } from "zod";
import {
  BannerPlacement,
  ContentStatus,
  HomeSectionType,
} from "../../../generated/prisma/enums";
import { SEARCH_SORT_OPTIONS } from "../search/search.interface";
import { isHttpsUrl, isSafeLinkUrl } from "./cms.utils";

// ============================================
// Shared rules
// ============================================

export const SlugZodSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    "Slug must be lowercase words separated by -",
  )
  .max(80, "Slug must be at most 80 characters");

const LinkUrlZodSchema = z
  .string()
  .trim()
  .max(500, "Link must be at most 500 characters")
  .refine(
    isSafeLinkUrl,
    "Link must be a path on this site (starting with /) or an https:// URL",
  );

export const HttpsUrlZodSchema = z
  .string()
  .trim()
  .max(500, "URL must be at most 500 characters")
  .refine(isHttpsUrl, "URL must start with https://");

const SortOrderZodSchema = z.coerce
  .number({ message: "Sort order must be a number" })
  .int("Sort order must be a whole number")
  .min(0, "Sort order cannot be negative")
  .max(1000, "Sort order can be at most 1000");

const OptionalDateZodSchema = z.coerce
  .date({ message: "Invalid date" })
  .nullable()
  .optional();

export const MetaTitleZodSchema = z
  .string()
  .trim()
  .max(70, "Meta title must be at most 70 characters");

export const MetaDescriptionZodSchema = z
  .string()
  .trim()
  .max(170, "Meta description must be at most 170 characters");

const scheduleRefine = {
  check: (value: { startsAt?: Date | null; endsAt?: Date | null }) =>
    !value.startsAt || !value.endsAt || value.startsAt < value.endsAt,
  message: "End date must be after the start date",
};

// ============================================
// Banners (multipart: JSON in "data", files "image" and "mobileImage")
// ============================================

export const CreateBannerZodSchema = z
  .object({
    title: z
      .string({ message: "Title is required" })
      .trim()
      .min(1, "Title is required")
      .max(80, "Title must be at most 80 characters"),
    subtitle: z
      .string()
      .trim()
      .max(160, "Subtitle must be at most 160 characters")
      .optional(),
    ctaLabel: z
      .string()
      .trim()
      .max(30, "Button label must be at most 30 characters")
      .optional(),
    ctaUrl: LinkUrlZodSchema.optional(),
    placement: z
      .enum(BannerPlacement, { message: "Invalid placement" })
      .default(BannerPlacement.HOME_TOP),
    sortOrder: SortOrderZodSchema.default(0),
    isActive: z.boolean().default(true),
    startsAt: OptionalDateZodSchema,
    endsAt: OptionalDateZodSchema,
  })
  .refine((value) => !value.ctaLabel === !value.ctaUrl, {
    message: "Button label and link go together",
    path: ["ctaUrl"],
  })
  .refine(scheduleRefine.check, {
    message: scheduleRefine.message,
    path: ["endsAt"],
  });

export const UpdateBannerZodSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, "Title cannot be empty")
      .max(80, "Title must be at most 80 characters")
      .optional(),
    subtitle: z
      .string()
      .trim()
      .max(160, "Subtitle must be at most 160 characters")
      .nullable()
      .optional(),
    ctaLabel: z
      .string()
      .trim()
      .max(30, "Button label must be at most 30 characters")
      .nullable()
      .optional(),
    ctaUrl: LinkUrlZodSchema.nullable().optional(),
    placement: z
      .enum(BannerPlacement, { message: "Invalid placement" })
      .optional(),
    sortOrder: SortOrderZodSchema.optional(),
    isActive: z.boolean().optional(),
    startsAt: OptionalDateZodSchema,
    endsAt: OptionalDateZodSchema,
    removeMobileImage: z.boolean().optional(),
  })
  .refine(scheduleRefine.check, {
    message: scheduleRefine.message,
    path: ["endsAt"],
  });

export const ReorderBannersZodSchema = z.object({
  ids: z
    .array(z.uuid("Invalid banner ID"), { message: "ids must be a list" })
    .min(1, "Send at least one banner")
    .max(100, "At most 100 banners")
    .refine((ids) => new Set(ids).size === ids.length, "IDs must be unique"),
});

// ============================================
// Home sections
// ============================================

const optionalQueryNumber = (label: string, min = 0) =>
  z.coerce
    .number({ message: `${label} must be a number` })
    .min(min, `${label} must be at least ${min}`)
    .optional();

/*
 * The saved search of a QUERY section. Only these keys are stored
 * (no location radius, paging or spec filters); the search service
 * validates the values again when the section is read.
 */
export const HomeSectionQueryZodSchema = z
  .object({
    searchTerm: z.string().trim().max(100).optional(),
    vehicleType: z.string().trim().max(80).optional(),
    brand: z.string().trim().max(500).optional(),
    condition: z
      .string()
      .trim()
      .regex(
        /^(NEW|USED|RECONDITIONED)(,(NEW|USED|RECONDITIONED))*$/,
        "Condition must be NEW, USED or RECONDITIONED",
      )
      .optional(),
    minPrice: optionalQueryNumber("Min price"),
    maxPrice: optionalQueryNumber("Max price"),
    minYear: optionalQueryNumber("Min year", 1900),
    maxYear: optionalQueryNumber("Max year", 1900),
    maxMileage: optionalQueryNumber("Max mileage"),
    division: z.string().trim().max(40).optional(),
    district: z.string().trim().max(40).optional(),
    sortBy: z
      .enum(SEARCH_SORT_OPTIONS, { message: "Invalid sort option" })
      .optional(),
  })
  .strict();

const ListingIdsZodSchema = z
  .array(z.uuid("Invalid listing ID"), { message: "Listings must be a list" })
  .max(24, "Pick at most 24 listings")
  .transform((ids) => Array.from(new Set(ids)));

const ItemLimitZodSchema = z.coerce
  .number({ message: "Item limit must be a number" })
  .int()
  .min(4, "Show at least 4 listings")
  .max(12, "Show at most 12 listings");

export const CreateHomeSectionZodSchema = z
  .object({
    title: z
      .string({ message: "Title is required" })
      .trim()
      .min(1, "Title is required")
      .max(80, "Title must be at most 80 characters"),
    subtitle: z
      .string()
      .trim()
      .max(160, "Subtitle must be at most 160 characters")
      .optional(),
    type: z.enum(HomeSectionType, { message: "Invalid section type" }),
    listingIds: ListingIdsZodSchema.default([]),
    query: HomeSectionQueryZodSchema.nullable().optional(),
    itemLimit: ItemLimitZodSchema.default(8),
    sortOrder: SortOrderZodSchema.default(0),
    isActive: z.boolean().default(true),
    startsAt: OptionalDateZodSchema,
    endsAt: OptionalDateZodSchema,
  })
  .refine(
    (value) =>
      value.type !== HomeSectionType.MANUAL || value.listingIds.length > 0,
    { message: "Pick at least one listing", path: ["listingIds"] },
  )
  .refine((value) => value.type !== HomeSectionType.QUERY || value.query, {
    message: "A filter section needs at least one filter",
    path: ["query"],
  })
  .refine(scheduleRefine.check, {
    message: scheduleRefine.message,
    path: ["endsAt"],
  });

// type-specific rules are checked in the service against the merged section
export const UpdateHomeSectionZodSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, "Title cannot be empty")
      .max(80, "Title must be at most 80 characters")
      .optional(),
    subtitle: z
      .string()
      .trim()
      .max(160, "Subtitle must be at most 160 characters")
      .nullable()
      .optional(),
    type: z
      .enum(HomeSectionType, { message: "Invalid section type" })
      .optional(),
    listingIds: ListingIdsZodSchema.optional(),
    query: HomeSectionQueryZodSchema.nullable().optional(),
    itemLimit: ItemLimitZodSchema.optional(),
    sortOrder: SortOrderZodSchema.optional(),
    isActive: z.boolean().optional(),
    startsAt: OptionalDateZodSchema,
    endsAt: OptionalDateZodSchema,
  })
  .refine(scheduleRefine.check, {
    message: scheduleRefine.message,
    path: ["endsAt"],
  });

// ============================================
// Pages
// ============================================

const PageTitleZodSchema = z
  .string()
  .trim()
  .min(1, "Title is required")
  .max(120, "Title must be at most 120 characters");

const PageBodyZodSchema = z
  .string()
  .max(50000, "Page content must be at most 50,000 characters");

export const CreateCmsPageZodSchema = z.object({
  title: PageTitleZodSchema,
  slug: SlugZodSchema.optional(),
  body: PageBodyZodSchema.default(""),
  status: z
    .enum(ContentStatus, { message: "Invalid status" })
    .default(ContentStatus.DRAFT),
  showInFooter: z.boolean().default(false),
  sortOrder: SortOrderZodSchema.default(0),
  metaTitle: MetaTitleZodSchema.optional(),
  metaDescription: MetaDescriptionZodSchema.optional(),
  ogImageUrl: HttpsUrlZodSchema.optional(),
  noIndex: z.boolean().default(false),
});

export const UpdateCmsPageZodSchema = z.object({
  title: PageTitleZodSchema.optional(),
  slug: SlugZodSchema.optional(),
  body: PageBodyZodSchema.optional(),
  status: z.enum(ContentStatus, { message: "Invalid status" }).optional(),
  showInFooter: z.boolean().optional(),
  sortOrder: SortOrderZodSchema.optional(),
  metaTitle: MetaTitleZodSchema.nullable().optional(),
  metaDescription: MetaDescriptionZodSchema.nullable().optional(),
  ogImageUrl: HttpsUrlZodSchema.nullable().optional(),
  noIndex: z.boolean().optional(),
});
