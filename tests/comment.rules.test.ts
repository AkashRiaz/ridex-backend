import { describe, expect, it } from "vitest";
import {
  canDeleteComment,
  canEditComment,
  evaluateReplyParent,
  isShownAsPlaceholder,
  shouldSoftDelete,
  threadRootId,
} from "../src/app/module/comment/comment.utils";
import {
  CreateCommentZodSchema,
  RemoveCommentZodSchema,
  UpdateCommentZodSchema,
} from "../src/app/module/comment/comment.validation";
import { CommentStatus, Role } from "../src/generated/prisma/enums";

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const POST = "33333333-3333-4333-8333-333333333333";

const author = { userId: USER, role: Role.SELLER };
const stranger = { userId: OTHER, role: Role.BUYER };
const moderator = { userId: OTHER, role: Role.MODERATOR };
const admin = { userId: OTHER, role: Role.SUPER_ADMIN };

const visible = { authorId: USER, status: CommentStatus.VISIBLE };

describe("threads", () => {
  it("every reply belongs to the top-level comment of its thread", () => {
    expect(threadRootId({ id: "top", rootId: null })).toBe("top");
    expect(threadRootId({ id: "reply", rootId: "top" })).toBe("top");
  });

  it("replies only to a visible comment on the same post", () => {
    const parent = { postId: POST, status: CommentStatus.VISIBLE };
    expect(evaluateReplyParent({ parent, postId: POST }).allowed).toBe(true);
    expect(evaluateReplyParent({ parent, postId: OTHER }).allowed).toBe(false);
    expect(evaluateReplyParent({ parent: null, postId: POST }).allowed).toBe(
      false,
    );
    expect(
      evaluateReplyParent({
        parent: { ...parent, status: CommentStatus.REMOVED },
        postId: POST,
      }).allowed,
    ).toBe(false);
  });

  it("keeps a placeholder only while there are replies", () => {
    expect(shouldSoftDelete(0)).toBe(false);
    expect(shouldSoftDelete(2)).toBe(true);
    expect(
      isShownAsPlaceholder({ status: CommentStatus.DELETED, replyCount: 1 }),
    ).toBe(true);
    expect(
      isShownAsPlaceholder({ status: CommentStatus.DELETED, replyCount: 0 }),
    ).toBe(false);
    expect(
      isShownAsPlaceholder({ status: CommentStatus.VISIBLE, replyCount: 3 }),
    ).toBe(false);
  });
});

describe("comment access", () => {
  it("only the author edits a visible comment", () => {
    expect(canEditComment(visible, author)).toBe(true);
    expect(canEditComment(visible, admin)).toBe(false);
    expect(
      canEditComment({ ...visible, status: CommentStatus.DELETED }, author),
    ).toBe(false);
  });

  it("the author or an admin deletes; moderators remove instead", () => {
    expect(canDeleteComment(visible, author)).toBe(true);
    expect(canDeleteComment(visible, admin)).toBe(true);
    expect(canDeleteComment(visible, moderator)).toBe(false);
    expect(canDeleteComment(visible, stranger)).toBe(false);
    expect(canDeleteComment(visible, null)).toBe(false);
    expect(
      canDeleteComment({ ...visible, status: CommentStatus.REMOVED }, author),
    ).toBe(false);
  });
});

describe("comment validation", () => {
  it("trims and requires a body", () => {
    expect(
      CreateCommentZodSchema.safeParse({ postId: POST, body: "   " }).success,
    ).toBe(false);
    expect(
      CreateCommentZodSchema.safeParse({ postId: POST, body: " Nice " }).data
        ?.body,
    ).toBe("Nice");
    expect(
      UpdateCommentZodSchema.safeParse({ body: "x".repeat(1001) }).success,
    ).toBe(false);
  });

  it("checks IDs and the removal reason", () => {
    expect(
      CreateCommentZodSchema.safeParse({ postId: "x", body: "Hi" }).success,
    ).toBe(false);
    expect(
      CreateCommentZodSchema.safeParse({
        postId: POST,
        parentId: "x",
        body: "Hi",
      }).success,
    ).toBe(false);
    expect(RemoveCommentZodSchema.safeParse({ reason: "no" }).success).toBe(
      false,
    );
    expect(
      RemoveCommentZodSchema.safeParse({ reason: "Spam link" }).success,
    ).toBe(true);
  });
});
