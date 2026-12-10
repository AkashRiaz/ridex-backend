import crypto from "node:crypto";
import httpStatus from "http-status";
import { Prisma } from "../../../generated/prisma/client";
import {
  AuditAction,
  ContentStatus,
  Role,
} from "../../../generated/prisma/enums";
import { config } from "../../config";
import { generateUniqueSlug } from "../../helper/generateSlug";
import { isUuid } from "../../helper/isUuid";
import { queryBuilder } from "../../helper/queryBuilder";
import { IQuery } from "../../interfaces";
import { prisma } from "../../lib/prisma";
import { redisClient } from "../../lib/redis";
import { RequestUser } from "../../middleware/checkAuth";
import { AppError } from "../../utils/AppError";
import {
  buildAuditDiff,
  createAuditLog,
  TAuditActor,
} from "../../utils/auditLogger";
import {
  deleteFromCloudinary,
  uploadToCloudinary,
} from "../../utils/uploadToCloudinary";
import { IRequestMeta } from "../auth/auth.interface";
import {
  ICreateBlogCategoryPayload,
  ICreateBlogPostPayload,
  IUpdateBlogCategoryPayload,
  IUpdateBlogPostPayload,
} from "./blog.interface";
import {
  buildExcerpt,
  computeReadingMinutes,
  isPostPublic,
  publicPostWhere,
  resolvePublishedAt,
} from "./blog.utils";

const ADMIN_ROLES: Role[] = [Role.SUPER_ADMIN, Role.ADMIN];

const RELATED_POSTS = 3;

// list rows never carry the full body
const postCardSelect = {
  id: true,
  slug: true,
  title: true,
  excerpt: true,
  coverImageUrl: true,
  tags: true,
  status: true,
  publishedAt: true,
  isFeatured: true,
  readingMinutes: true,
  viewsCount: true,
  createdAt: true,
  updatedAt: true,
  category: { select: { id: true, name: true, slug: true } },
  author: { select: { id: true, name: true, imageUrl: true } },
} satisfies Prisma.BlogPostSelect;

const postDetailInclude = {
  category: { select: { id: true, name: true, slug: true } },
  author: { select: { id: true, name: true, imageUrl: true } },
} satisfies Prisma.BlogPostInclude;

// ============================================
// Shared
// ============================================

const uploadCover = async (file: Express.Multer.File | null) => {
  if (!file) return null;

  if (!file.mimetype.startsWith("image/")) {
    throw new AppError(
      httpStatus.UNSUPPORTED_MEDIA_TYPE,
      "Cover image must be an image file",
    );
  }

  return uploadToCloudinary(file, {
    folder: `${config.app_name.toLowerCase()}/blog`,
  });
};

const isPostSlugTaken = async (slug: string, excludeId?: string) =>
  Boolean(
    await prisma.blogPost.findFirst({
      where: { slug, ...(excludeId && { NOT: { id: excludeId } }) },
      select: { id: true },
    }),
  );

const assertCategoryExists = async (categoryId: string | null | undefined) => {
  if (!categoryId) return;

  const category = await prisma.blogCategory.findUnique({
    where: { id: categoryId },
    select: { id: true },
  });

  if (!category) {
    throw new AppError(httpStatus.NOT_FOUND, "Blog category not found");
  }
};

const findPost = async (id: string) => {
  const post = await prisma.blogPost.findUnique({
    where: { id },
    include: postDetailInclude,
  });

  if (!post) {
    throw new AppError(httpStatus.NOT_FOUND, "Blog post not found");
  }

  return post;
};

// ============================================
// Posts: admin
// ============================================

const createBlogPost = async (
  payload: ICreateBlogPostPayload,
  coverImage: Express.Multer.File | null,
  actor: TAuditActor,
) => {
  if (payload.slug && (await isPostSlugTaken(payload.slug))) {
    throw new AppError(
      httpStatus.CONFLICT,
      "A post with this slug already exists",
    );
  }

  await assertCategoryExists(payload.categoryId);

  const slug =
    payload.slug ??
    (await generateUniqueSlug(payload.title, (candidate) =>
      isPostSlugTaken(candidate),
    ));

  const cover = await uploadCover(coverImage);

  const post = await prisma.blogPost.create({
    data: {
      ...payload,
      slug,
      excerpt: payload.excerpt || buildExcerpt(payload.body),
      readingMinutes: computeReadingMinutes(payload.body),
      publishedAt: resolvePublishedAt(
        payload.status,
        payload.publishedAt,
        null,
      ),
      authorId: actor.userId,
      ...(cover && {
        coverImageUrl: cover.secure_url,
        coverImagePublicId: cover.public_id,
      }),
    },
    include: postDetailInclude,
  });

  await createAuditLog({
    ...actor,
    action:
      post.status === ContentStatus.PUBLISHED
        ? AuditAction.PUBLISH
        : AuditAction.CREATE,
    entity: "BlogPost",
    entityId: post.id,
    newData: {
      title: post.title,
      slug: post.slug,
      status: post.status,
      publishedAt: post.publishedAt?.toISOString() ?? null,
    },
  });

  return post;
};

/*
 * Every post for the admin table. ?status=DRAFT|PUBLISHED|SCHEDULED
 * (SCHEDULED = published with a future date).
 */
const getAllBlogPostsByAdmin = async (query: IQuery) => {
  const { page, limit, skip } = queryBuilder.buildPagination(query, 20);
  const orderBy = queryBuilder.buildSort(
    query,
    ["createdAt", "updatedAt", "publishedAt", "title", "viewsCount"],
    "updatedAt",
  );
  const now = new Date();
  const andConditions: Prisma.BlogPostWhereInput[] = [];

  const search = queryBuilder.buildSearch(query.searchTerm, [
    "title",
    "excerpt",
    "slug",
  ]);
  if (search) andConditions.push(search as Prisma.BlogPostWhereInput);

  if (query.status === ContentStatus.DRAFT) {
    andConditions.push({ status: ContentStatus.DRAFT });
  } else if (query.status === ContentStatus.PUBLISHED) {
    andConditions.push(publicPostWhere(now));
  } else if (query.status === "SCHEDULED") {
    andConditions.push({
      status: ContentStatus.PUBLISHED,
      publishedAt: { gt: now },
    });
  }

  if (typeof query.categoryId === "string" && isUuid(query.categoryId)) {
    andConditions.push({ categoryId: query.categoryId });
  }

  const where = { AND: andConditions };
  const [posts, total] = await Promise.all([
    prisma.blogPost.findMany({
      where,
      orderBy,
      take: limit,
      skip,
      select: postCardSelect,
    }),
    prisma.blogPost.count({ where }),
  ]);

  return {
    data: posts.map((post) => ({ ...post, isPublic: isPostPublic(post, now) })),
    meta: queryBuilder.buildMeta(page, limit, total),
  };
};

const getBlogPostById = async (id: string) => {
  const post = await findPost(id);
  return { ...post, isPublic: isPostPublic(post) };
};

const updateBlogPost = async (
  id: string,
  payload: IUpdateBlogPostPayload,
  coverImage: Express.Multer.File | null,
  actor: TAuditActor,
) => {
  const existing = await findPost(id);
  const { removeCoverImage, ...data } = payload;

  if (
    data.slug &&
    data.slug !== existing.slug &&
    (await isPostSlugTaken(data.slug, id))
  ) {
    throw new AppError(
      httpStatus.CONFLICT,
      "A post with this slug already exists",
    );
  }

  if (data.categoryId !== undefined) {
    await assertCategoryExists(data.categoryId);
  }

  const status = data.status ?? existing.status;
  const body = data.body ?? existing.body;
  const publishedAt = resolvePublishedAt(
    status,
    data.publishedAt,
    existing.publishedAt,
  );

  const cover = await uploadCover(coverImage);
  const dropCover = Boolean(removeCoverImage && !cover);

  const post = await prisma.blogPost.update({
    where: { id },
    data: {
      ...data,
      publishedAt,
      ...(data.body !== undefined && {
        readingMinutes: computeReadingMinutes(body),
      }),
      // an emptied excerpt is rebuilt from the body
      ...(data.excerpt !== undefined &&
        !data.excerpt && { excerpt: buildExcerpt(body) }),
      ...(cover && {
        coverImageUrl: cover.secure_url,
        coverImagePublicId: cover.public_id,
      }),
      ...(dropCover && { coverImageUrl: null, coverImagePublicId: null }),
    },
    include: postDetailInclude,
  });

  // Side effects AFTER commit — remove the replaced cover
  if ((cover || dropCover) && existing.coverImagePublicId) {
    await deleteFromCloudinary(existing.coverImagePublicId);
  }

  const isPublishing =
    status === ContentStatus.PUBLISHED &&
    existing.status !== ContentStatus.PUBLISHED;
  const { body: _body, ...changes } = data;
  const diff = buildAuditDiff(
    { ...existing, publishedAt: existing.publishedAt?.toISOString() ?? null },
    {
      ...changes,
      publishedAt: publishedAt?.toISOString() ?? null,
      coverImageUrl: cover?.secure_url ?? (dropCover ? null : undefined),
      ...(data.body !== undefined &&
        data.body !== existing.body && { bodyChanged: true }),
    },
  );

  await createAuditLog({
    ...actor,
    action: isPublishing ? AuditAction.PUBLISH : AuditAction.UPDATE,
    entity: "BlogPost",
    entityId: id,
    ...diff,
  });

  return { ...post, isPublic: isPostPublic(post) };
};

const deleteBlogPost = async (id: string, actor: TAuditActor) => {
  const existing = await findPost(id);

  await prisma.blogPost.delete({ where: { id } });

  if (existing.coverImagePublicId) {
    await deleteFromCloudinary(existing.coverImagePublicId);
  }

  await createAuditLog({
    ...actor,
    action: AuditAction.DELETE,
    entity: "BlogPost",
    entityId: id,
    oldData: { title: existing.title, slug: existing.slug },
  });

  return null;
};

// ============================================
// Posts: public
// ============================================

/*
 * Published posts, newest first.
 * ?searchTerm, category (slug), tag, featured=true, page, limit
 */
const getAllBlogPosts = async (query: IQuery) => {
  const { page, limit, skip } = queryBuilder.buildPagination(query, 12);
  const andConditions: Prisma.BlogPostWhereInput[] = [publicPostWhere()];

  const search = queryBuilder.buildSearch(query.searchTerm, [
    "title",
    "excerpt",
  ]);
  if (search) andConditions.push(search as Prisma.BlogPostWhereInput);

  if (typeof query.category === "string" && query.category) {
    andConditions.push({ category: { slug: query.category } });
  }

  if (typeof query.tag === "string" && query.tag) {
    andConditions.push({ tags: { has: query.tag.trim().toLowerCase() } });
  }

  if (query.featured === "true") {
    andConditions.push({ isFeatured: true });
  }

  const where = { AND: andConditions };
  const [posts, total] = await Promise.all([
    prisma.blogPost.findMany({
      where,
      orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }],
      take: limit,
      skip,
      select: postCardSelect,
    }),
    prisma.blogPost.count({ where }),
  ]);

  return { data: posts, meta: queryBuilder.buildMeta(page, limit, total) };
};

/*
 * Counts a view once per reader per 24h (same rule as listings).
 * Never throws: a Redis hiccup must not break the article.
 */
const countView = async (postId: string, viewerKey: string) => {
  try {
    const isNewView = await redisClient.set(
      `blog-view:${postId}:${viewerKey}`,
      "1",
      { condition: "NX", expiration: { type: "EX", value: 24 * 60 * 60 } },
    );

    if (isNewView) {
      // raw update: counting a view must not bump updatedAt (the sitemap's lastModified)
      await prisma.$executeRaw`
        UPDATE "blog_posts" SET "viewsCount" = "viewsCount" + 1 WHERE "id" = ${postId}
      `;
      return true;
    }
  } catch (error) {
    console.error("Blog view counting failed:", error);
  }

  return false;
};

/*
 * One article with up to 3 related posts (same category, then shared tags).
 * Admins can open drafts and scheduled posts to preview them (no view counted).
 */
const getBlogPostBySlug = async (
  slug: string,
  viewer: RequestUser | undefined,
  meta: IRequestMeta,
) => {
  const post = await prisma.blogPost.findUnique({
    where: { slug },
    include: postDetailInclude,
  });

  const isAdmin = Boolean(viewer && ADMIN_ROLES.includes(viewer.role));
  const isPublic = Boolean(post && isPostPublic(post));

  if (!post || (!isPublic && !isAdmin)) {
    throw new AppError(httpStatus.NOT_FOUND, "Blog post not found");
  }

  if (isPublic && !isAdmin) {
    const viewerKey =
      viewer?.userId ??
      crypto
        .createHash("sha256")
        .update(`${meta.ipAddress ?? ""}|${meta.userAgent ?? ""}`)
        .digest("hex")
        .slice(0, 24);

    if (await countView(post.id, viewerKey)) post.viewsCount += 1;
  }

  const others = { ...publicPostWhere(), id: { not: post.id } };
  const relatedFilters = [
    ...(post.categoryId ? [{ categoryId: post.categoryId }] : []),
    ...(post.tags.length ? [{ tags: { hasSome: post.tags } }] : []),
  ];

  let related = relatedFilters.length
    ? await prisma.blogPost.findMany({
        where: { ...others, OR: relatedFilters },
        orderBy: { publishedAt: "desc" },
        take: RELATED_POSTS,
        select: postCardSelect,
      })
    : [];

  // nothing in common → the latest posts instead
  if (related.length === 0) {
    related = await prisma.blogPost.findMany({
      where: others,
      orderBy: { publishedAt: "desc" },
      take: RELATED_POSTS,
      select: postCardSelect,
    });
  }

  return { ...post, isPublic, related };
};

// ============================================
// Categories
// ============================================

const isCategoryTaken = async (
  name: string | undefined,
  slug: string | undefined,
  excludeId?: string,
) => {
  if (!name && !slug) return false;

  return Boolean(
    await prisma.blogCategory.findFirst({
      where: {
        OR: [
          ...(name
            ? [{ name: { equals: name, mode: "insensitive" as const } }]
            : []),
          ...(slug ? [{ slug }] : []),
        ],
        ...(excludeId && { NOT: { id: excludeId } }),
      },
      select: { id: true },
    }),
  );
};

/*
 * Categories with their number of public posts (admins also see drafts via ?all=true).
 */
const getAllBlogCategories = async (query: IQuery) => {
  const now = new Date();
  const categories = await prisma.blogCategory.findMany({
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    include: {
      _count: {
        select: {
          posts: query.all === "true" ? true : { where: publicPostWhere(now) },
        },
      },
    },
  });

  return categories.map(({ _count, ...category }) => ({
    ...category,
    postCount: _count.posts,
  }));
};

const createBlogCategory = async (
  payload: ICreateBlogCategoryPayload,
  actor: TAuditActor,
) => {
  if (await isCategoryTaken(payload.name, payload.slug)) {
    throw new AppError(
      httpStatus.CONFLICT,
      "A category with this name or slug already exists",
    );
  }

  const slug =
    payload.slug ??
    (await generateUniqueSlug(payload.name, async (candidate) =>
      Boolean(
        await prisma.blogCategory.findUnique({ where: { slug: candidate } }),
      ),
    ));

  const category = await prisma.blogCategory.create({
    data: { ...payload, slug },
  });

  await createAuditLog({
    ...actor,
    action: AuditAction.CREATE,
    entity: "BlogCategory",
    entityId: category.id,
    newData: { name: category.name, slug: category.slug },
  });

  return category;
};

const updateBlogCategory = async (
  id: string,
  payload: IUpdateBlogCategoryPayload,
  actor: TAuditActor,
) => {
  const existing = await prisma.blogCategory.findUnique({ where: { id } });

  if (!existing) {
    throw new AppError(httpStatus.NOT_FOUND, "Blog category not found");
  }

  if (await isCategoryTaken(payload.name, payload.slug, id)) {
    throw new AppError(
      httpStatus.CONFLICT,
      "A category with this name or slug already exists",
    );
  }

  const category = await prisma.blogCategory.update({
    where: { id },
    data: payload,
  });

  await createAuditLog({
    ...actor,
    action: AuditAction.UPDATE,
    entity: "BlogCategory",
    entityId: id,
    ...buildAuditDiff(existing, { ...payload }),
  });

  return category;
};

const deleteBlogCategory = async (id: string, actor: TAuditActor) => {
  const existing = await prisma.blogCategory.findUnique({
    where: { id },
    include: { _count: { select: { posts: true } } },
  });

  if (!existing) {
    throw new AppError(httpStatus.NOT_FOUND, "Blog category not found");
  }

  if (existing._count.posts > 0) {
    throw new AppError(
      httpStatus.CONFLICT,
      `Move or delete the ${existing._count.posts} post(s) in this category first`,
    );
  }

  await prisma.blogCategory.delete({ where: { id } });

  await createAuditLog({
    ...actor,
    action: AuditAction.DELETE,
    entity: "BlogCategory",
    entityId: id,
    oldData: { name: existing.name, slug: existing.slug },
  });

  return null;
};

export const BlogService = {
  createBlogPost,
  getAllBlogPostsByAdmin,
  getBlogPostById,
  updateBlogPost,
  deleteBlogPost,
  getAllBlogPosts,
  getBlogPostBySlug,
  getAllBlogCategories,
  createBlogCategory,
  updateBlogCategory,
  deleteBlogCategory,
};
