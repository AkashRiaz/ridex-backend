import { CommentStatus, Role } from "../../../generated/prisma/enums";
import { POST_DELETE_ADMIN_ROLES } from "../post/post.utils";

// ============================================
// Constants
// ============================================

export const MAX_COMMENT_LENGTH = 1000;

// 30 comments per 10 minutes
export const COMMENT_RATE_LIMIT = 30;

export const COMMENT_RATE_WINDOW_SECONDS = 10 * 60;

export const commentRateKey = (userId: string) => `comment-rate:${userId}`;

// ============================================
// Rules (pure, unit-tested)
// ============================================

type TCommentAccess = { authorId: string; status: CommentStatus };
type TViewer = { userId: string; role: Role } | null | undefined;

/*
 * Every reply hangs off the top-level comment of its thread, so a thread
 * loads in one query however deep the "reply to a reply" chain goes.
 */
export const threadRootId = (parent: { id: string; rootId: string | null }) =>
  parent.rootId ?? parent.id;

export const evaluateReplyParent = (input: {
  parent: { postId: string; status: CommentStatus } | null;
  postId: string;
}): { allowed: true } | { allowed: false; reason: string } => {
  if (!input.parent || input.parent.postId !== input.postId) {
    return {
      allowed: false,
      reason: "The comment you replied to was not found",
    };
  }

  if (input.parent.status !== CommentStatus.VISIBLE) {
    return {
      allowed: false,
      reason: "You can't reply to a deleted or removed comment",
    };
  }

  return { allowed: true };
};

/*
 * A comment with replies keeps its place as "deleted" so the thread still
 * makes sense; one without replies is deleted outright.
 */
export const shouldSoftDelete = (directReplyCount: number) =>
  directReplyCount > 0;

export const canEditComment = (comment: TCommentAccess, viewer: TViewer) =>
  viewer?.userId === comment.authorId &&
  comment.status === CommentStatus.VISIBLE;

export const canDeleteComment = (comment: TCommentAccess, viewer: TViewer) =>
  comment.status === CommentStatus.VISIBLE &&
  Boolean(
    viewer &&
      (viewer.userId === comment.authorId ||
        POST_DELETE_ADMIN_ROLES.includes(viewer.role)),
  );

// top-level placeholders stay while they still have replies
export const isShownAsPlaceholder = (comment: {
  status: CommentStatus;
  replyCount: number;
}) => comment.status !== CommentStatus.VISIBLE && comment.replyCount > 0;
