import httpStatus from "http-status";
import { Prisma } from "../../../generated/prisma/client";
import {
  AuditAction,
  CommentStatus,
  UserStatus,
} from "../../../generated/prisma/enums";
import { PostCommentWhereInput } from "../../../generated/prisma/models";
import { appEvents } from "../../events/appEvents";
import {
  buildCursorPage,
  cursorOrderBy,
  cursorWhere,
  decodeCursor,
  parseCursorLimit,
} from "../../helper/cursorPagination";
import { isUuid } from "../../helper/isUuid";
import {
  sellerSummarySelect,
  toSellerSummary,
} from "../../helper/sellerBadges";
import { IQuery } from "../../interfaces";
import { prisma } from "../../lib/prisma";
import { RequestUser } from "../../middleware/checkAuth";
import { AppError } from "../../utils/AppError";
import { createAuditLog } from "../../utils/auditLogger";
import { consumeRateLimit } from "../../utils/redisRateLimit";
import { IRequestMeta } from "../auth/auth.interface";
import { PostService } from "../post/post.service";
import { isPostModerator } from "../post/post.utils";
import { UserBlockService } from "../userBlock/userBlock.service";
import {
  ICreateCommentPayload,
  IRemoveCommentPayload,
  IUpdateCommentPayload,
} from "./comment.interface";
import {
  COMMENT_RATE_LIMIT,
  COMMENT_RATE_WINDOW_SECONDS,
  canDeleteComment,
  canEditComment,
  commentRateKey,
  evaluateReplyParent,
  shouldSoftDelete,
  threadRootId,
} from "./comment.utils";

type TViewer = RequestUser | null | undefined;

// ============================================
// Shapes
// ============================================

const commentInclude = {
  author: { select: sellerSummarySelect },
  // replies show "replying to <name>"
  parent: {
    select: { id: true, author: { select: { id: true, name: true } } },
  },
} satisfies Prisma.PostCommentInclude;

type TCommentRow = Prisma.PostCommentGetPayload<{
  include: typeof commentInclude;
}>;

const visibleAuthor = {
  status: UserStatus.ACTIVE,
  isDeleted: false,
} satisfies Prisma.UserWhereInput;

const toComment = (
  comment: TCommentRow,
  viewer: TViewer,
  likedIds: Set<string>,
) => {
  const isVisible = comment.status === CommentStatus.VISIBLE;
  const isMine = viewer?.userId === comment.authorId;

  return {
    id: comment.id,
    postId: comment.postId,
    parentId: comment.parentId,
    rootId: comment.rootId,
    status: comment.status,
    // deleted / removed comments keep their place, not their words
    body: isVisible ? comment.body : "",
    author: isVisible ? toSellerSummary(comment.author) : null,
    replyTo:
      comment.parent && comment.parentId !== comment.rootId
        ? comment.parent.author
        : null,
    likeCount: comment.likeCount,
    replyCount: comment.replyCount,
    isLiked: likedIds.has(comment.id),
    isMine,
    canEdit: canEditComment(comment, viewer),
    canDelete: canDeleteComment(comment, viewer),
    removedReason:
      isMine || isPostModerator(viewer) ? comment.removedReason : null,
    editedAt: comment.editedAt,
    createdAt: comment.createdAt,
  };
};

const getLikedIds = async (viewer: TViewer, commentIds: string[]) => {
  if (!viewer || commentIds.length === 0) return new Set<string>();

  const likes = await prisma.postCommentLike.findMany({
    where: { userId: viewer.userId, commentId: { in: commentIds } },
    select: { commentId: true },
  });

  return new Set(likes.map((like) => like.commentId));
};

const toComments = async (comments: TCommentRow[], viewer: TViewer) => {
  const likedIds = await getLikedIds(
    viewer,
    comments.map((comment) => comment.id),
  );

  return comments.map((comment) => toComment(comment, viewer, likedIds));
};

// comments by blocked / gone users are hidden from the viewer
const authorFilters = async (
  viewer: TViewer,
): Promise<PostCommentWhereInput[]> => {
  const filters: PostCommentWhereInput[] = [{ author: visibleAuthor }];

  if (viewer) {
    const blockedIds = await UserBlockService.getBlockedUserIds(viewer.userId);

    if (blockedIds.length > 0) {
      filters.push({ authorId: { notIn: blockedIds } });
    }
  }

  return filters;
};

const findCommentOrThrow = async (id: string) => {
  if (!isUuid(id)) {
    throw new AppError(httpStatus.NOT_FOUND, "Comment not found");
  }

  const comment = await prisma.postComment.findUnique({ where: { id } });

  if (!comment) {
    throw new AppError(httpStatus.NOT_FOUND, "Comment not found");
  }

  return comment;
};

const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError &&
  error.code === "P2002";

/*
 * Visible comments are what the post's commentCount and the thread's
 * replyCount count, so every change of visibility moves both.
 */
const moveCounters = async (
  tx: Prisma.TransactionClient,
  comment: { postId: string; rootId: string | null },
  by: 1 | -1,
) => {
  const change = by > 0 ? { increment: 1 } : { decrement: 1 };

  await tx.post.update({
    where: { id: comment.postId },
    data: { commentCount: change },
  });

  if (comment.rootId) {
    await tx.postComment.update({
      where: { id: comment.rootId },
      data: { replyCount: change },
    });
  }
};

// ============================================
// Read
// ============================================

/*
 * Top-level comments of a post, newest first. A deleted comment that still
 * has replies stays as a placeholder so its thread can be opened.
 */
const getComments = async (viewer: TViewer, query: IQuery) => {
  const postId = typeof query.postId === "string" ? query.postId : "";

  await PostService.findVisiblePostOrThrow(viewer, postId);

  const limit = parseCursorLimit(query);
  const cursor = decodeCursor(query.cursor);

  const comments = await prisma.postComment.findMany({
    where: {
      AND: [
        { postId, parentId: null },
        {
          OR: [{ status: CommentStatus.VISIBLE }, { replyCount: { gt: 0 } }],
        },
        ...(await authorFilters(viewer)),
        cursorWhere(cursor, "desc"),
      ],
    },
    orderBy: cursorOrderBy("desc"),
    take: limit + 1,
    include: commentInclude,
  });

  const page = buildCursorPage(comments, limit);

  return { data: await toComments(page.data, viewer), meta: page.meta };
};

// a thread's replies, oldest first (reads like a conversation)
const getReplies = async (viewer: TViewer, id: string, query: IQuery) => {
  const root = await findCommentOrThrow(id);

  if (root.parentId) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Load replies from the top-level comment",
    );
  }

  await PostService.findVisiblePostOrThrow(viewer, root.postId);

  const limit = parseCursorLimit(query, 20);
  const cursor = decodeCursor(query.cursor);

  const replies = await prisma.postComment.findMany({
    where: {
      AND: [
        { rootId: id, status: CommentStatus.VISIBLE },
        ...(await authorFilters(viewer)),
        cursorWhere(cursor, "asc"),
      ],
    },
    orderBy: cursorOrderBy("asc"),
    take: limit + 1,
    include: commentInclude,
  });

  const page = buildCursorPage(replies, limit);

  return { data: await toComments(page.data, viewer), meta: page.meta };
};

// ============================================
// Write
// ============================================

const createComment = async (
  user: RequestUser,
  payload: ICreateCommentPayload,
) => {
  const post = await PostService.findInteractablePostOrThrow(
    user,
    payload.postId,
  );

  let rootId: string | null = null;
  let parentAuthorId: string | null = null;

  if (payload.parentId) {
    const parent = await prisma.postComment.findUnique({
      where: { id: payload.parentId },
      select: {
        id: true,
        postId: true,
        rootId: true,
        status: true,
        authorId: true,
      },
    });

    const check = evaluateReplyParent({ parent, postId: post.id });

    if (!check.allowed || !parent) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        check.allowed
          ? "The comment you replied to was not found"
          : check.reason,
      );
    }

    const target = parent;

    if (target.authorId !== user.userId) {
      const block = await UserBlockService.getBlockState(
        user.userId,
        target.authorId,
      );

      if (block.blockedByMe || block.blockedMe) {
        throw new AppError(
          httpStatus.FORBIDDEN,
          "You can't reply to this comment",
        );
      }
    }

    rootId = threadRootId(target);
    parentAuthorId = target.authorId;
  }

  const allowed = await consumeRateLimit(
    commentRateKey(user.userId),
    COMMENT_RATE_LIMIT,
    COMMENT_RATE_WINDOW_SECONDS,
  );

  if (!allowed) {
    throw new AppError(
      httpStatus.TOO_MANY_REQUESTS,
      "You are commenting too often. Please wait a few minutes.",
    );
  }

  const comment = await prisma.$transaction(async (tx) => {
    const created = await tx.postComment.create({
      data: {
        postId: post.id,
        authorId: user.userId,
        parentId: payload.parentId ?? null,
        rootId,
        body: payload.body,
      },
      include: commentInclude,
    });

    await moveCounters(tx, created, 1);

    return created;
  });

  appEvents.emit("comment.created", {
    commentId: comment.id,
    postId: post.id,
    postAuthorId: post.authorId,
    authorId: user.userId,
    authorName: comment.author.name,
    parentAuthorId,
    bodyPreview: comment.body.slice(0, 80),
  });

  return toComment(comment, user, new Set());
};

const updateComment = async (
  user: RequestUser,
  id: string,
  payload: IUpdateCommentPayload,
) => {
  const comment = await findCommentOrThrow(id);

  if (comment.authorId !== user.userId) {
    throw new AppError(httpStatus.NOT_FOUND, "Comment not found");
  }

  if (!canEditComment(comment, user)) {
    throw new AppError(
      httpStatus.CONFLICT,
      "Deleted or removed comments can't be edited",
    );
  }

  await PostService.findInteractablePostOrThrow(user, comment.postId);

  const updated = await prisma.postComment.update({
    where: { id },
    data: { body: payload.body, editedAt: new Date() },
    include: commentInclude,
  });

  return toComment(updated, user, await getLikedIds(user, [id]));
};

/*
 * The author deletes their comment; admins can delete anyone's (audited).
 * A comment with replies becomes a "deleted" placeholder.
 */
const deleteComment = async (
  user: RequestUser,
  id: string,
  meta: IRequestMeta,
) => {
  const comment = await findCommentOrThrow(id);

  if (!canDeleteComment(comment, user)) {
    throw new AppError(httpStatus.NOT_FOUND, "Comment not found");
  }

  const directReplies = await prisma.postComment.count({
    where: { parentId: id },
  });

  const soft = shouldSoftDelete(directReplies);
  const byStaff = comment.authorId !== user.userId;

  await prisma.$transaction(async (tx) => {
    if (soft) {
      await tx.postComment.update({
        where: { id },
        data: { status: CommentStatus.DELETED, body: "" },
      });
    } else {
      await tx.postComment.delete({ where: { id } });
    }

    await moveCounters(tx, comment, -1);

    if (byStaff) {
      await createAuditLog(
        {
          userId: user.userId,
          action: AuditAction.DELETE,
          entity: "PostComment",
          entityId: id,
          oldData: {
            authorId: comment.authorId,
            postId: comment.postId,
            body: comment.body.slice(0, 200),
          },
          ...meta,
        },
        tx,
      );
    }
  });

  return { id, postId: comment.postId, softDeleted: soft };
};

// ============================================
// Likes
// ============================================

const findLikeableCommentOrThrow = async (user: RequestUser, id: string) => {
  const comment = await findCommentOrThrow(id);

  if (comment.status !== CommentStatus.VISIBLE) {
    throw new AppError(httpStatus.NOT_FOUND, "Comment not found");
  }

  await PostService.findInteractablePostOrThrow(user, comment.postId);

  return comment;
};

const likeComment = async (user: RequestUser, id: string) => {
  await findLikeableCommentOrThrow(user, id);

  try {
    await prisma.$transaction([
      prisma.postCommentLike.create({
        data: { commentId: id, userId: user.userId },
      }),
      prisma.postComment.update({
        where: { id },
        data: { likeCount: { increment: 1 } },
      }),
    ]);
  } catch (error) {
    // already liked
    if (!isUniqueViolation(error)) throw error;
  }

  const { likeCount } = await prisma.postComment.findUniqueOrThrow({
    where: { id },
    select: { likeCount: true },
  });

  return { commentId: id, liked: true, likeCount };
};

const unlikeComment = async (user: RequestUser, id: string) => {
  if (!isUuid(id)) {
    throw new AppError(httpStatus.NOT_FOUND, "Comment not found");
  }

  const likeCount = await prisma.$transaction(async (tx) => {
    const { count } = await tx.postCommentLike.deleteMany({
      where: { commentId: id, userId: user.userId },
    });

    const comment = count
      ? await tx.postComment.update({
          where: { id },
          data: { likeCount: { decrement: count } },
          select: { likeCount: true },
        })
      : await tx.postComment.findUnique({
          where: { id },
          select: { likeCount: true },
        });

    return comment?.likeCount ?? 0;
  });

  return { commentId: id, liked: false, likeCount };
};

// ============================================
// Moderation
// ============================================

const setCommentStatus = async (
  staff: RequestUser,
  id: string,
  status: CommentStatus,
  reason: string | null,
  meta: IRequestMeta,
) => {
  const comment = await findCommentOrThrow(id);
  const removing = status === CommentStatus.REMOVED;

  if (removing && comment.status !== CommentStatus.VISIBLE) {
    throw new AppError(
      httpStatus.CONFLICT,
      "This comment is already deleted or removed",
    );
  }

  if (!removing && comment.status !== CommentStatus.REMOVED) {
    throw new AppError(httpStatus.CONFLICT, "This comment is not removed");
  }

  const updated = await prisma.$transaction(async (tx) => {
    const result = await tx.postComment.update({
      where: { id },
      data: {
        status,
        removedAt: removing ? new Date() : null,
        removedById: removing ? staff.userId : null,
        removedReason: removing ? reason : null,
      },
      include: commentInclude,
    });

    await moveCounters(tx, comment, removing ? -1 : 1);

    await createAuditLog(
      {
        userId: staff.userId,
        action: AuditAction.UPDATE,
        entity: "PostComment",
        entityId: id,
        oldData: {
          status: comment.status,
          removedReason: comment.removedReason,
        },
        newData: { status, reason },
        ...meta,
      },
      tx,
    );

    return result;
  });

  if (removing) {
    appEvents.emit("comment.removed", {
      commentId: id,
      postId: comment.postId,
      authorId: comment.authorId,
      reason: reason ?? "",
      bodyPreview: comment.body.slice(0, 80),
    });
  }

  return toComment(updated, staff, new Set());
};

const removeCommentByAdmin = (
  staff: RequestUser,
  id: string,
  payload: IRemoveCommentPayload,
  meta: IRequestMeta,
) => setCommentStatus(staff, id, CommentStatus.REMOVED, payload.reason, meta);

const restoreCommentByAdmin = (
  staff: RequestUser,
  id: string,
  meta: IRequestMeta,
) => setCommentStatus(staff, id, CommentStatus.VISIBLE, null, meta);

export const CommentService = {
  getComments,
  getReplies,
  createComment,
  updateComment,
  deleteComment,
  likeComment,
  unlikeComment,
  removeCommentByAdmin,
  restoreCommentByAdmin,
};
