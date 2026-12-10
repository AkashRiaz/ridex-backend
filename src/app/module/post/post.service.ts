import httpStatus from "http-status";
import { Prisma } from "../../../generated/prisma/client";
import {
  AuditAction,
  ListingStatus,
  PostMediaType,
  PostStatus,
  Role,
  UserStatus,
} from "../../../generated/prisma/enums";
import { PostWhereInput } from "../../../generated/prisma/models";
import { appEvents } from "../../events/appEvents";
import {
  buildCursorPage,
  cursorOrderBy,
  cursorWhere,
  decodeCursor,
  parseCursorLimit,
} from "../../helper/cursorPagination";
import { resolveDealerContext } from "../../helper/dealerContext";
import { isUuid } from "../../helper/isUuid";
import { queryBuilder } from "../../helper/queryBuilder";
import {
  sellerSummarySelect,
  toSellerSummary,
} from "../../helper/sellerBadges";
import { IQuery } from "../../interfaces";
import { prisma } from "../../lib/prisma";
import { redisClient } from "../../lib/redis";
import { RequestUser } from "../../middleware/checkAuth";
import { AppError } from "../../utils/AppError";
import { createAuditLog } from "../../utils/auditLogger";
import { consumeRateLimit } from "../../utils/redisRateLimit";
import {
  TUploadResult,
  deleteFromCloudinary,
  getCloudinaryVideo,
  signDirectUpload,
  uploadToCloudinary,
} from "../../utils/uploadToCloudinary";
import { IRequestMeta } from "../auth/auth.interface";
import { UserBlockService } from "../userBlock/userBlock.service";
import {
  ICreatePostPayload,
  IPostFiles,
  IRemovePostPayload,
  IUpdatePostPayload,
} from "./post.interface";
import {
  POST_RATE_LIMIT_PER_HOUR,
  POST_SHARE_WINDOW_SECONDS,
  TRuleResult,
  canDeletePost,
  canEditPost,
  canInteractWithPost,
  canViewPost,
  evaluatePostContent,
  evaluatePostVideo,
  evaluateShoppableListing,
  isPostModerator,
  postImageFolder,
  postRateKey,
  postShareKey,
  postVideoFolder,
} from "./post.utils";

type TViewer = RequestUser | null | undefined;

// ============================================
// Shapes
// ============================================

const postInclude = {
  author: { select: sellerSummarySelect },
  listing: {
    select: {
      id: true,
      slug: true,
      title: true,
      price: true,
      status: true,
      isDeleted: true,
      division: true,
      district: true,
      images: {
        orderBy: [{ isCover: "desc" }, { sortOrder: "asc" }],
        take: 1,
        select: { url: true },
      },
    },
  },
  media: { orderBy: { sortOrder: "asc" } },
} satisfies Prisma.PostInclude;

type TPostRow = Prisma.PostGetPayload<{ include: typeof postInclude }>;

type TViewerFlags = { liked: Set<string>; saved: Set<string> };

const noFlags: TViewerFlags = { liked: new Set(), saved: new Set() };

// published posts by authors who can still be seen
const visibleAuthor = {
  status: UserStatus.ACTIVE,
  isDeleted: false,
} satisfies Prisma.UserWhereInput;

const toPost = (post: TPostRow, viewer: TViewer, flags: TViewerFlags) => {
  const listing =
    post.listing && !post.listing.isDeleted
      ? {
          id: post.listing.id,
          slug: post.listing.slug,
          title: post.listing.title,
          price: Number(post.listing.price),
          division: post.listing.division,
          district: post.listing.district,
          coverImageUrl: post.listing.images[0]?.url ?? null,
          // sold / expired listings stay on the post, without the buy button
          isAvailable: post.listing.status === ListingStatus.APPROVED,
        }
      : null;

  const isMine = viewer?.userId === post.authorId;

  return {
    id: post.id,
    body: post.body,
    status: post.status,
    author: toSellerSummary(post.author),
    listing,
    media: post.media.map((item) => ({
      id: item.id,
      type: item.type,
      url: item.url,
      width: item.width,
      height: item.height,
      durationSeconds: item.durationSeconds,
      posterUrl: item.posterUrl,
    })),
    likeCount: post.likeCount,
    commentCount: post.commentCount,
    shareCount: post.shareCount,
    saveCount: post.saveCount,
    isLiked: flags.liked.has(post.id),
    isSaved: flags.saved.has(post.id),
    isMine,
    canEdit: canEditPost(post, viewer),
    canDelete: canDeletePost(post, viewer),
    // the author and moderators see why a post was removed
    removedReason:
      isMine || isPostModerator(viewer) ? post.removedReason : null,
    removedAt: post.removedAt,
    editedAt: post.editedAt,
    createdAt: post.createdAt,
  };
};

const getViewerFlags = async (
  viewer: TViewer,
  postIds: string[],
): Promise<TViewerFlags> => {
  if (!viewer || postIds.length === 0) return noFlags;

  const where = { userId: viewer.userId, postId: { in: postIds } };

  const [likes, saves] = await Promise.all([
    prisma.postLike.findMany({ where, select: { postId: true } }),
    prisma.postSave.findMany({ where, select: { postId: true } }),
  ]);

  return {
    liked: new Set(likes.map((like) => like.postId)),
    saved: new Set(saves.map((save) => save.postId)),
  };
};

const toPosts = async (posts: TPostRow[], viewer: TViewer) => {
  const flags = await getViewerFlags(
    viewer,
    posts.map((post) => post.id),
  );

  return posts.map((post) => toPost(post, viewer, flags));
};

const throwIfDenied = (result: TRuleResult, status: number) => {
  if (!result.allowed) throw new AppError(status, result.reason);
};

const assertPostId = (id: string) => {
  if (!isUuid(id)) throw new AppError(httpStatus.NOT_FOUND, "Post not found");
};

// ============================================
// Shared checks
// ============================================

/*
 * The seller id a shoppable post may link: the user's own listings, or the
 * dealer's listings for dealer staff (any staff role: sharing is not managing).
 */
const assertShoppableListing = async (user: RequestUser, listingId: string) => {
  if (!isUuid(listingId)) {
    throw new AppError(httpStatus.BAD_REQUEST, "Listing not found");
  }

  const actingSellerId =
    user.role === Role.DEALER_STAFF
      ? (await resolveDealerContext(user)).ownerId
      : user.userId;

  const listing = await prisma.listing.findUnique({
    where: { id: listingId },
    select: { sellerId: true, status: true, isDeleted: true },
  });

  throwIfDenied(
    evaluateShoppableListing({ listing, actingSellerId }),
    httpStatus.BAD_REQUEST,
  );
};

/*
 * A post the viewer may see: hidden (404) when removed and not theirs, when
 * the author is blocked / gone, or when either side blocked the other.
 */
const findVisiblePostOrThrow = async (viewer: TViewer, id: string) => {
  assertPostId(id);

  const post = await prisma.post.findUnique({
    where: { id },
    include: {
      ...postInclude,
      author: {
        select: { ...sellerSummarySelect, status: true, isDeleted: true },
      },
    },
  });

  const moderator = isPostModerator(viewer);

  if (
    !post ||
    !canViewPost(post, viewer) ||
    (!moderator &&
      viewer?.userId !== post.authorId &&
      (post.author.status !== UserStatus.ACTIVE || post.author.isDeleted))
  ) {
    throw new AppError(httpStatus.NOT_FOUND, "Post not found");
  }

  if (viewer && !moderator && viewer.userId !== post.authorId) {
    const block = await UserBlockService.getBlockState(
      viewer.userId,
      post.authorId,
    );

    if (block.blockedByMe || block.blockedMe) {
      throw new AppError(httpStatus.NOT_FOUND, "Post not found");
    }
  }

  return post;
};

// likes, saves, comments: visible AND published
const findInteractablePostOrThrow = async (user: RequestUser, id: string) => {
  const post = await findVisiblePostOrThrow(user, id);

  if (!canInteractWithPost(post)) {
    throw new AppError(
      httpStatus.CONFLICT,
      "This post was removed and can't be liked, saved or commented on",
    );
  }

  return post;
};

const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError &&
  error.code === "P2002";

// ============================================
// Create
// ============================================

/*
 * Signed parameters for the browser to upload one video straight to
 * Cloudinary, into a folder only this user can use.
 */
const getVideoUploadSignature = (user: RequestUser) =>
  signDirectUpload(postVideoFolder(user.userId));

const uploadPostImages = async (files: Express.Multer.File[]) => {
  const uploads = await Promise.allSettled(
    files.map((file) =>
      uploadToCloudinary(file, { folder: postImageFolder() }),
    ),
  );

  const uploaded = uploads
    .filter(
      (result): result is PromiseFulfilledResult<TUploadResult> =>
        result.status === "fulfilled",
    )
    .map((result) => result.value);

  if (uploaded.length !== files.length) {
    await Promise.all(
      uploaded.map((item) => deleteFromCloudinary(item.public_id)),
    );
    throw new AppError(
      httpStatus.BAD_GATEWAY,
      "Photo upload failed. Please try again.",
    );
  }

  return uploaded;
};

const deletePostMediaFiles = (
  media: { publicId: string; type: PostMediaType }[],
) =>
  Promise.all(
    media.map((item) =>
      deleteFromCloudinary(item.publicId, {
        resourceType: item.type === PostMediaType.VIDEO ? "video" : "image",
      }),
    ),
  );

const createPost = async (
  user: RequestUser,
  payload: ICreatePostPayload,
  files: IPostFiles,
) => {
  const images = files.images;
  const body = payload.body.trim();

  throwIfDenied(
    evaluatePostContent({
      body,
      imageCount: images.length,
      hasVideo: Boolean(payload.video),
      hasListing: Boolean(payload.listingId),
    }),
    httpStatus.BAD_REQUEST,
  );

  if (payload.listingId) await assertShoppableListing(user, payload.listingId);

  // never trust the browser's video details: read them from Cloudinary
  const video = payload.video
    ? await getCloudinaryVideo(payload.video.publicId)
    : null;

  if (payload.video) {
    throwIfDenied(
      evaluatePostVideo(video, user.userId),
      httpStatus.BAD_REQUEST,
    );
  }

  const allowed = await consumeRateLimit(
    postRateKey(user.userId),
    POST_RATE_LIMIT_PER_HOUR,
    60 * 60,
  );

  if (!allowed) {
    throw new AppError(
      httpStatus.TOO_MANY_REQUESTS,
      "You are posting too often. Please try again later.",
    );
  }

  const uploaded = images.length > 0 ? await uploadPostImages(images) : [];

  const media: Prisma.PostMediaCreateWithoutPostInput[] = video
    ? [
        {
          type: PostMediaType.VIDEO,
          url: video.url,
          publicId: video.publicId,
          width: video.width,
          height: video.height,
          durationSeconds: video.durationSeconds,
          posterUrl: video.posterUrl,
        },
      ]
    : uploaded.map((item, index) => ({
        type: PostMediaType.IMAGE,
        url: item.secure_url,
        publicId: item.public_id,
        width: item.width,
        height: item.height,
        sortOrder: index,
      }));

  try {
    const post = await prisma.post.create({
      data: {
        authorId: user.userId,
        body,
        listingId: payload.listingId ?? null,
        media: { create: media },
      },
      include: postInclude,
    });

    return toPost(post, user, noFlags);
  } catch (error) {
    // the photos we just uploaded would be orphaned
    await Promise.all(
      uploaded.map((item) => deleteFromCloudinary(item.public_id)),
    );

    if (isUniqueViolation(error)) {
      throw new AppError(
        httpStatus.CONFLICT,
        "This video is already on another post",
      );
    }

    throw error;
  }
};

// ============================================
// Read
// ============================================

/*
 * Community feed, newest first, cursor paged. Optional filters:
 * ?authorId= (profile tab), ?listingId= (posts about a listing).
 */
const getAllPosts = async (viewer: TViewer, query: IQuery) => {
  const limit = parseCursorLimit(query);
  const cursor = decodeCursor(query.cursor);

  const andConditions: PostWhereInput[] = [
    { status: PostStatus.PUBLISHED },
    { author: visibleAuthor },
    cursorWhere(cursor, "desc"),
  ];

  if (typeof query.authorId === "string" && isUuid(query.authorId)) {
    andConditions.push({ authorId: query.authorId });
  }

  if (typeof query.listingId === "string" && isUuid(query.listingId)) {
    andConditions.push({ listingId: query.listingId });
  }

  if (viewer) {
    const blockedIds = await UserBlockService.getBlockedUserIds(viewer.userId);

    if (blockedIds.length > 0) {
      andConditions.push({ authorId: { notIn: blockedIds } });
    }
  }

  const posts = await prisma.post.findMany({
    where: { AND: andConditions },
    orderBy: cursorOrderBy("desc"),
    take: limit + 1,
    include: postInclude,
  });

  const page = buildCursorPage(posts, limit);

  return { data: await toPosts(page.data, viewer), meta: page.meta };
};

// the author's own posts, removed ones included (with the reason)
const getMyPosts = async (user: RequestUser, query: IQuery) => {
  const limit = parseCursorLimit(query);
  const cursor = decodeCursor(query.cursor);

  const posts = await prisma.post.findMany({
    where: { AND: [{ authorId: user.userId }, cursorWhere(cursor, "desc")] },
    orderBy: cursorOrderBy("desc"),
    take: limit + 1,
    include: postInclude,
  });

  const page = buildCursorPage(posts, limit);

  return { data: await toPosts(page.data, user), meta: page.meta };
};

// newest save first; removed posts and hidden authors drop out
const getSavedPosts = async (user: RequestUser, query: IQuery) => {
  const limit = parseCursorLimit(query);
  const cursor = decodeCursor(query.cursor);
  const blockedIds = await UserBlockService.getBlockedUserIds(user.userId);

  const saves = await prisma.postSave.findMany({
    where: {
      AND: [
        { userId: user.userId },
        {
          post: {
            status: PostStatus.PUBLISHED,
            author: visibleAuthor,
            ...(blockedIds.length > 0 && { authorId: { notIn: blockedIds } }),
          },
        },
        cursorWhere(cursor, "desc"),
      ],
    },
    orderBy: cursorOrderBy("desc"),
    take: limit + 1,
    include: { post: { include: postInclude } },
  });

  const page = buildCursorPage(saves, limit);
  const posts = await toPosts(
    page.data.map((save) => save.post),
    user,
  );

  return {
    data: posts.map((post, index) => ({
      ...post,
      savedAt: page.data[index]?.createdAt ?? null,
    })),
    meta: page.meta,
  };
};

const getPostById = async (viewer: TViewer, id: string) => {
  const post = await findVisiblePostOrThrow(viewer, id);
  const flags = await getViewerFlags(viewer, [post.id]);

  return toPost(post, viewer, flags);
};

// who liked a post, newest first
const getPostLikes = async (viewer: TViewer, id: string, query: IQuery) => {
  await findVisiblePostOrThrow(viewer, id);

  const limit = parseCursorLimit(query, 20);
  const cursor = decodeCursor(query.cursor);

  const likes = await prisma.postLike.findMany({
    where: {
      AND: [{ postId: id, user: visibleAuthor }, cursorWhere(cursor, "desc")],
    },
    orderBy: cursorOrderBy("desc"),
    take: limit + 1,
    include: { user: { select: sellerSummarySelect } },
  });

  const page = buildCursorPage(likes, limit);

  return {
    data: page.data.map((like) => ({
      ...toSellerSummary(like.user),
      likedAt: like.createdAt,
    })),
    meta: page.meta,
  };
};

// ============================================
// Update & delete
// ============================================

const updatePost = async (
  user: RequestUser,
  id: string,
  payload: IUpdatePostPayload,
  files: IPostFiles,
) => {
  assertPostId(id);

  const post = await prisma.post.findUnique({
    where: { id },
    include: { media: true },
  });

  if (!post || post.authorId !== user.userId) {
    throw new AppError(httpStatus.NOT_FOUND, "Post not found");
  }

  if (!canEditPost(post, user)) {
    throw new AppError(httpStatus.CONFLICT, "Removed posts can't be edited");
  }

  const removeIds = new Set(payload.removeMediaIds ?? []);
  const removedMedia = post.media.filter((item) => removeIds.has(item.id));
  const keptMedia = post.media.filter((item) => !removeIds.has(item.id));

  const body = payload.body !== undefined ? payload.body.trim() : post.body;
  const listingId =
    payload.listingId !== undefined ? payload.listingId : post.listingId;

  throwIfDenied(
    evaluatePostContent({
      body,
      imageCount:
        keptMedia.filter((item) => item.type === PostMediaType.IMAGE).length +
        files.images.length,
      hasVideo: keptMedia.some((item) => item.type === PostMediaType.VIDEO),
      hasListing: Boolean(listingId),
    }),
    httpStatus.BAD_REQUEST,
  );

  // re-check only a newly linked listing
  if (listingId && listingId !== post.listingId) {
    await assertShoppableListing(user, listingId);
  }

  const uploaded =
    files.images.length > 0 ? await uploadPostImages(files.images) : [];

  const nextSortOrder =
    keptMedia.reduce((max, item) => Math.max(max, item.sortOrder), -1) + 1;

  try {
    const updated = await prisma.$transaction(async (tx) => {
      if (removedMedia.length > 0) {
        await tx.postMedia.deleteMany({
          where: {
            postId: id,
            id: { in: removedMedia.map((item) => item.id) },
          },
        });
      }

      return tx.post.update({
        where: { id },
        data: {
          body,
          listingId,
          editedAt: new Date(),
          media: {
            create: uploaded.map((item, index) => ({
              type: PostMediaType.IMAGE,
              url: item.secure_url,
              publicId: item.public_id,
              width: item.width,
              height: item.height,
              sortOrder: nextSortOrder + index,
            })),
          },
        },
        include: postInclude,
      });
    });

    // files go only after the database no longer points at them
    await deletePostMediaFiles(removedMedia);

    const flags = await getViewerFlags(user, [id]);

    return toPost(updated, user, flags);
  } catch (error) {
    await Promise.all(
      uploaded.map((item) => deleteFromCloudinary(item.public_id)),
    );
    throw error;
  }
};

/*
 * The author deletes their post; admins can delete anyone's (audited).
 * Likes, saves, comments and media rows go with it (cascade).
 */
const deletePost = async (
  user: RequestUser,
  id: string,
  meta: IRequestMeta,
) => {
  assertPostId(id);

  const post = await prisma.post.findUnique({
    where: { id },
    include: { media: { select: { publicId: true, type: true } } },
  });

  if (!post || !canDeletePost(post, user)) {
    throw new AppError(httpStatus.NOT_FOUND, "Post not found");
  }

  const byStaff = post.authorId !== user.userId;

  await prisma.$transaction(async (tx) => {
    await tx.post.delete({ where: { id } });

    if (byStaff) {
      await createAuditLog(
        {
          userId: user.userId,
          action: AuditAction.DELETE,
          entity: "Post",
          entityId: id,
          oldData: {
            authorId: post.authorId,
            status: post.status,
            body: post.body.slice(0, 200),
          },
          ...meta,
        },
        tx,
      );
    }
  });

  await deletePostMediaFiles(post.media);

  return null;
};

// ============================================
// Like, save, share
// ============================================

const likePost = async (user: RequestUser, id: string) => {
  await findInteractablePostOrThrow(user, id);

  try {
    await prisma.$transaction([
      prisma.postLike.create({ data: { postId: id, userId: user.userId } }),
      prisma.post.update({
        where: { id },
        data: { likeCount: { increment: 1 } },
      }),
    ]);
  } catch (error) {
    // already liked: liking twice is not an error
    if (!isUniqueViolation(error)) throw error;
  }

  const { likeCount } = await prisma.post.findUniqueOrThrow({
    where: { id },
    select: { likeCount: true },
  });

  return { postId: id, liked: true, likeCount };
};

const unlikePost = async (user: RequestUser, id: string) => {
  assertPostId(id);

  const likeCount = await prisma.$transaction(async (tx) => {
    const { count } = await tx.postLike.deleteMany({
      where: { postId: id, userId: user.userId },
    });

    const post = count
      ? await tx.post.update({
          where: { id },
          data: { likeCount: { decrement: count } },
          select: { likeCount: true },
        })
      : await tx.post.findUnique({
          where: { id },
          select: { likeCount: true },
        });

    return post?.likeCount ?? 0;
  });

  return { postId: id, liked: false, likeCount };
};

const savePost = async (user: RequestUser, id: string) => {
  await findInteractablePostOrThrow(user, id);

  try {
    await prisma.$transaction([
      prisma.postSave.create({ data: { postId: id, userId: user.userId } }),
      prisma.post.update({
        where: { id },
        data: { saveCount: { increment: 1 } },
      }),
    ]);
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
  }

  return { postId: id, saved: true };
};

const unsavePost = async (user: RequestUser, id: string) => {
  assertPostId(id);

  await prisma.$transaction(async (tx) => {
    const { count } = await tx.postSave.deleteMany({
      where: { postId: id, userId: user.userId },
    });

    if (count) {
      await tx.post.update({
        where: { id },
        data: { saveCount: { decrement: count } },
      });
    }
  });

  return { postId: id, saved: false };
};

/*
 * Counts a share (copy link / share sheet). One per person, or per browser
 * for guests, per post per day. If Redis is down the share is not counted.
 */
const sharePost = async (viewer: TViewer, id: string, ip: string) => {
  const post = await findVisiblePostOrThrow(viewer, id);

  if (!canInteractWithPost(post)) {
    return { postId: id, shareCount: post.shareCount };
  }

  const viewerKey = viewer ? `user:${viewer.userId}` : `ip:${ip}`;

  let isNewShare = false;

  try {
    isNewShare =
      (await redisClient.set(postShareKey(id, viewerKey), "1", {
        NX: true,
        EX: POST_SHARE_WINDOW_SECONDS,
      })) === "OK";
  } catch (error) {
    console.error("Share dedupe failed:", error);
  }

  if (!isNewShare) return { postId: id, shareCount: post.shareCount };

  const updated = await prisma.post.update({
    where: { id },
    data: { shareCount: { increment: 1 } },
    select: { shareCount: true },
  });

  return { postId: id, shareCount: updated.shareCount };
};

// ============================================
// Moderation
// ============================================

const getAllPostsByAdmin = async (staff: RequestUser, query: IQuery) => {
  const { page, limit, skip } = queryBuilder.buildPagination(query, 20);

  const andConditions: PostWhereInput[] = [];

  if (
    typeof query.status === "string" &&
    Object.hasOwn(PostStatus, query.status)
  ) {
    andConditions.push({ status: query.status as PostStatus });
  }

  if (typeof query.authorId === "string" && isUuid(query.authorId)) {
    andConditions.push({ authorId: query.authorId });
  }

  const searchTerm =
    typeof query.searchTerm === "string" ? query.searchTerm.trim() : "";

  if (searchTerm) {
    andConditions.push({
      OR: [
        { body: { contains: searchTerm, mode: "insensitive" } },
        { author: { name: { contains: searchTerm, mode: "insensitive" } } },
      ],
    });
  }

  const where = { AND: andConditions };

  const [posts, total, statusCounts] = await Promise.all([
    prisma.post.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: limit,
      skip,
      include: {
        ...postInclude,
        _count: { select: { reports: true } },
      },
    }),
    prisma.post.count({ where }),
    prisma.post.groupBy({ by: ["status"], _count: { _all: true } }),
  ]);

  return {
    data: posts.map((post) => ({
      ...toPost(post, staff, noFlags),
      reportCount: post._count.reports,
    })),
    meta: {
      ...queryBuilder.buildMeta(page, limit, total),
      statusCounts: Object.fromEntries(
        statusCounts.map((item) => [item.status, item._count._all]),
      ),
    },
  };
};

const setPostStatus = async (
  staff: RequestUser,
  id: string,
  status: PostStatus,
  reason: string | null,
  meta: IRequestMeta,
) => {
  assertPostId(id);

  const post = await prisma.post.findUnique({ where: { id } });

  if (!post) throw new AppError(httpStatus.NOT_FOUND, "Post not found");

  if (post.status === status) {
    throw new AppError(
      httpStatus.CONFLICT,
      status === PostStatus.REMOVED
        ? "This post is already removed"
        : "This post is not removed",
    );
  }

  const removing = status === PostStatus.REMOVED;

  const updated = await prisma.$transaction(async (tx) => {
    const result = await tx.post.update({
      where: { id },
      data: {
        status,
        removedAt: removing ? new Date() : null,
        removedById: removing ? staff.userId : null,
        removedReason: removing ? reason : null,
      },
      include: postInclude,
    });

    await createAuditLog(
      {
        userId: staff.userId,
        action: AuditAction.UPDATE,
        entity: "Post",
        entityId: id,
        oldData: { status: post.status, removedReason: post.removedReason },
        newData: { status, reason },
        ...meta,
      },
      tx,
    );

    return result;
  });

  if (removing) {
    appEvents.emit("post.removed", {
      postId: id,
      authorId: post.authorId,
      reason: reason ?? "",
      bodyPreview: post.body.slice(0, 80),
    });
  }

  return toPost(updated, staff, noFlags);
};

const removePostByAdmin = (
  staff: RequestUser,
  id: string,
  payload: IRemovePostPayload,
  meta: IRequestMeta,
) => setPostStatus(staff, id, PostStatus.REMOVED, payload.reason, meta);

const restorePostByAdmin = (
  staff: RequestUser,
  id: string,
  meta: IRequestMeta,
) => setPostStatus(staff, id, PostStatus.PUBLISHED, null, meta);

export const PostService = {
  getVideoUploadSignature,
  createPost,
  getAllPosts,
  getMyPosts,
  getSavedPosts,
  getPostById,
  getPostLikes,
  updatePost,
  deletePost,
  likePost,
  unlikePost,
  savePost,
  unsavePost,
  sharePost,
  getAllPostsByAdmin,
  removePostByAdmin,
  restorePostByAdmin,
  // used by the comment module
  findInteractablePostOrThrow,
  findVisiblePostOrThrow,
};
