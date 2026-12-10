import { ContentStatus } from "../../../generated/prisma/enums";

export interface ICreateBlogPostPayload {
  title: string;
  slug?: string;
  excerpt?: string;
  body: string;
  categoryId?: string | null;
  tags: string[];
  status: ContentStatus;
  // a future date schedules the post
  publishedAt?: Date | null;
  isFeatured: boolean;
  metaTitle?: string;
  metaDescription?: string;
  ogImageUrl?: string;
  noIndex: boolean;
}

export interface IUpdateBlogPostPayload {
  title?: string;
  slug?: string;
  excerpt?: string;
  body?: string;
  categoryId?: string | null;
  tags?: string[];
  status?: ContentStatus;
  publishedAt?: Date | null;
  isFeatured?: boolean;
  metaTitle?: string | null;
  metaDescription?: string | null;
  ogImageUrl?: string | null;
  noIndex?: boolean;
  removeCoverImage?: boolean;
}

export interface ICreateBlogCategoryPayload {
  name: string;
  slug?: string;
  description?: string;
  sortOrder: number;
}

export interface IUpdateBlogCategoryPayload {
  name?: string;
  slug?: string;
  description?: string | null;
  sortOrder?: number;
}
