import { z } from "zod";
import { ContentStatus } from "../../../generated/prisma/enums";
import {
  HttpsUrlZodSchema,
  MetaDescriptionZodSchema,
  MetaTitleZodSchema,
  SlugZodSchema,
} from "../cms/cms.validation";
import { normalizeTags } from "./blog.utils";

const TitleZodSchema = z
  .string()
  .trim()
  .min(1, "Title is required")
  .max(140, "Title must be at most 140 characters");

const ExcerptZodSchema = z
  .string()
  .trim()
  .max(300, "Excerpt must be at most 300 characters");

const BodyZodSchema = z
  .string()
  .max(100000, "The article must be at most 100,000 characters");

const TagsZodSchema = z
  .array(
    z.string().trim().min(1).max(30, "A tag must be at most 30 characters"),
    { message: "Tags must be a list" },
  )
  .max(10, "At most 10 tags")
  .transform(normalizeTags);

const PublishedAtZodSchema = z.coerce
  .date({ message: "Invalid publish date" })
  .nullable()
  .optional();

// ============================================
// Posts (multipart: JSON in "data", file "coverImage")
// ============================================

export const CreateBlogPostZodSchema = z.object({
  title: TitleZodSchema,
  slug: SlugZodSchema.optional(),
  excerpt: ExcerptZodSchema.optional(),
  body: BodyZodSchema.default(""),
  categoryId: z.uuid("Invalid category ID").nullable().optional(),
  tags: TagsZodSchema.default([]),
  status: z
    .enum(ContentStatus, { message: "Invalid status" })
    .default(ContentStatus.DRAFT),
  publishedAt: PublishedAtZodSchema,
  isFeatured: z.boolean().default(false),
  metaTitle: MetaTitleZodSchema.optional(),
  metaDescription: MetaDescriptionZodSchema.optional(),
  ogImageUrl: HttpsUrlZodSchema.optional(),
  noIndex: z.boolean().default(false),
});

export const UpdateBlogPostZodSchema = z.object({
  title: TitleZodSchema.optional(),
  slug: SlugZodSchema.optional(),
  excerpt: ExcerptZodSchema.optional(),
  body: BodyZodSchema.optional(),
  categoryId: z.uuid("Invalid category ID").nullable().optional(),
  tags: TagsZodSchema.optional(),
  status: z.enum(ContentStatus, { message: "Invalid status" }).optional(),
  publishedAt: PublishedAtZodSchema,
  isFeatured: z.boolean().optional(),
  metaTitle: MetaTitleZodSchema.nullable().optional(),
  metaDescription: MetaDescriptionZodSchema.nullable().optional(),
  ogImageUrl: HttpsUrlZodSchema.nullable().optional(),
  noIndex: z.boolean().optional(),
  removeCoverImage: z.boolean().optional(),
});

// ============================================
// Categories
// ============================================

const CategoryNameZodSchema = z
  .string()
  .trim()
  .min(1, "Category name is required")
  .max(60, "Category name must be at most 60 characters");

export const CreateBlogCategoryZodSchema = z.object({
  name: CategoryNameZodSchema,
  slug: SlugZodSchema.optional(),
  description: z
    .string()
    .trim()
    .max(300, "Description must be at most 300 characters")
    .optional(),
  sortOrder: z.coerce.number().int().min(0).max(1000).default(0),
});

export const UpdateBlogCategoryZodSchema = z.object({
  name: CategoryNameZodSchema.optional(),
  slug: SlugZodSchema.optional(),
  description: z
    .string()
    .trim()
    .max(300, "Description must be at most 300 characters")
    .nullable()
    .optional(),
  sortOrder: z.coerce.number().int().min(0).max(1000).optional(),
});
