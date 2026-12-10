import { describe, expect, it } from "vitest";
import {
  buildCursorPage,
  cursorWhere,
  decodeCursor,
  encodeCursor,
  parseCursorLimit,
} from "../src/app/helper/cursorPagination";
import {
  CreatePostZodSchema,
  UpdatePostZodSchema,
} from "../src/app/module/post/post.validation";
import {
  MAX_POST_IMAGES,
  MAX_POST_VIDEO_BYTES,
  MAX_POST_VIDEO_SECONDS,
  canDeletePost,
  canEditPost,
  canInteractWithPost,
  canViewPost,
  evaluatePostContent,
  evaluatePostVideo,
  evaluateShoppableListing,
  postVideoFolder,
} from "../src/app/module/post/post.utils";
import { TCloudinaryVideo } from "../src/app/utils/uploadToCloudinary";
import { ListingStatus, PostStatus, Role } from "../src/generated/prisma/enums";

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

const author = { userId: USER, role: Role.BUYER };
const stranger = { userId: OTHER, role: Role.BUYER };
const moderator = { userId: OTHER, role: Role.MODERATOR };
const admin = { userId: OTHER, role: Role.ADMIN };

const published = { authorId: USER, status: PostStatus.PUBLISHED };
const removed = { authorId: USER, status: PostStatus.REMOVED };

describe("evaluatePostContent", () => {
  const base = { body: "", imageCount: 0, hasVideo: false, hasListing: false };

  it("needs text, media or a listing", () => {
    expect(evaluatePostContent(base).allowed).toBe(false);
    expect(evaluatePostContent({ ...base, body: "   " }).allowed).toBe(false);
    expect(evaluatePostContent({ ...base, body: "Hi" }).allowed).toBe(true);
    expect(evaluatePostContent({ ...base, imageCount: 1 }).allowed).toBe(true);
    expect(evaluatePostContent({ ...base, hasVideo: true }).allowed).toBe(true);
    expect(evaluatePostContent({ ...base, hasListing: true }).allowed).toBe(
      true,
    );
  });

  it("allows photos or one video, not both", () => {
    expect(
      evaluatePostContent({ ...base, imageCount: 2, hasVideo: true }).allowed,
    ).toBe(false);
  });

  it("caps the number of photos", () => {
    expect(
      evaluatePostContent({ ...base, imageCount: MAX_POST_IMAGES }).allowed,
    ).toBe(true);
    expect(
      evaluatePostContent({ ...base, imageCount: MAX_POST_IMAGES + 1 }).allowed,
    ).toBe(false);
  });
});

describe("evaluatePostVideo", () => {
  const video = (
    overrides: Partial<TCloudinaryVideo> = {},
  ): TCloudinaryVideo => ({
    publicId: `${postVideoFolder(USER)}/clip`,
    url: "https://res.cloudinary.com/x/video/upload/clip.mp4",
    format: "mp4",
    bytes: 5 * 1024 * 1024,
    width: 1280,
    height: 720,
    durationSeconds: 30,
    posterUrl: "https://res.cloudinary.com/x/video/upload/clip.jpg",
    ...overrides,
  });

  it("accepts the user's own upload within limits", () => {
    expect(evaluatePostVideo(video(), USER).allowed).toBe(true);
    expect(evaluatePostVideo(video({ format: "MOV" }), USER).allowed).toBe(
      true,
    );
  });

  it("rejects a missing video or someone else's upload", () => {
    expect(evaluatePostVideo(null, USER).allowed).toBe(false);
    expect(evaluatePostVideo(video(), OTHER).allowed).toBe(false);
    // a folder that only starts with the user's folder name
    expect(
      evaluatePostVideo(
        video({ publicId: `${postVideoFolder(USER)}-evil/clip` }),
        USER,
      ).allowed,
    ).toBe(false);
  });

  it("rejects a video whose length is unknown", () => {
    expect(
      evaluatePostVideo(video({ durationSeconds: null }), USER).allowed,
    ).toBe(false);
  });

  it("enforces format, size and length", () => {
    expect(evaluatePostVideo(video({ format: "avi" }), USER).allowed).toBe(
      false,
    );
    expect(
      evaluatePostVideo(video({ bytes: MAX_POST_VIDEO_BYTES + 1 }), USER)
        .allowed,
    ).toBe(false);
    expect(
      evaluatePostVideo(
        video({ durationSeconds: MAX_POST_VIDEO_SECONDS + 1 }),
        USER,
      ).allowed,
    ).toBe(false);
    expect(
      evaluatePostVideo(
        video({ durationSeconds: MAX_POST_VIDEO_SECONDS }),
        USER,
      ).allowed,
    ).toBe(true);
  });
});

describe("evaluateShoppableListing", () => {
  const listing = {
    sellerId: USER,
    status: ListingStatus.APPROVED,
    isDeleted: false,
  };

  it("allows only your own live listing", () => {
    expect(
      evaluateShoppableListing({ listing, actingSellerId: USER }).allowed,
    ).toBe(true);
    expect(
      evaluateShoppableListing({ listing, actingSellerId: OTHER }).allowed,
    ).toBe(false);
    expect(
      evaluateShoppableListing({
        listing: { ...listing, status: ListingStatus.SOLD },
        actingSellerId: USER,
      }).allowed,
    ).toBe(false);
    expect(
      evaluateShoppableListing({
        listing: { ...listing, isDeleted: true },
        actingSellerId: USER,
      }).allowed,
    ).toBe(false);
    expect(
      evaluateShoppableListing({ listing: null, actingSellerId: USER }).allowed,
    ).toBe(false);
  });
});

describe("post access", () => {
  it("removed posts are visible only to the author and moderators", () => {
    expect(canViewPost(published, null)).toBe(true);
    expect(canViewPost(removed, null)).toBe(false);
    expect(canViewPost(removed, stranger)).toBe(false);
    expect(canViewPost(removed, author)).toBe(true);
    expect(canViewPost(removed, moderator)).toBe(true);
  });

  it("only the author edits, and only while published", () => {
    expect(canEditPost(published, author)).toBe(true);
    expect(canEditPost(published, admin)).toBe(false);
    expect(canEditPost(removed, author)).toBe(false);
  });

  it("the author or an admin deletes (not moderators)", () => {
    expect(canDeletePost(published, author)).toBe(true);
    expect(canDeletePost(removed, author)).toBe(true);
    expect(canDeletePost(published, admin)).toBe(true);
    expect(canDeletePost(published, moderator)).toBe(false);
    expect(canDeletePost(published, stranger)).toBe(false);
    expect(canDeletePost(published, null)).toBe(false);
  });

  it("likes, saves and comments only on published posts", () => {
    expect(canInteractWithPost(published)).toBe(true);
    expect(canInteractWithPost(removed)).toBe(false);
  });
});

describe("post validation", () => {
  it("defaults the body and accepts a video reference", () => {
    const result = CreatePostZodSchema.safeParse({
      video: { publicId: "ridex/posts/videos/x/clip" },
    });
    expect(result.success).toBe(true);
    expect(result.data?.body).toBe("");
  });

  it("rejects bad listing and media IDs", () => {
    expect(CreatePostZodSchema.safeParse({ listingId: "abc" }).success).toBe(
      false,
    );
    expect(
      UpdatePostZodSchema.safeParse({ removeMediaIds: ["abc"] }).success,
    ).toBe(false);
    expect(UpdatePostZodSchema.safeParse({ listingId: null }).success).toBe(
      true,
    );
  });
});

describe("cursor pagination", () => {
  const row = (seconds: number, id: string) => ({
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, seconds)),
    id,
  });

  it("round-trips a cursor", () => {
    const value = row(5, USER);
    expect(decodeCursor(encodeCursor(value))).toEqual(value);
  });

  it("ignores anything that is not our cursor", () => {
    expect(decodeCursor(undefined)).toBeNull();
    expect(decodeCursor("")).toBeNull();
    expect(decodeCursor("not-a-cursor")).toBeNull();
    expect(
      decodeCursor(Buffer.from("2026-01-01|abc").toString("base64url")),
    ).toBeNull();
    expect(
      decodeCursor(Buffer.from(`nope|${USER}`).toString("base64url")),
    ).toBeNull();
  });

  it("parses and caps the limit", () => {
    expect(parseCursorLimit({})).toBe(10);
    expect(parseCursorLimit({ limit: "5" })).toBe(5);
    expect(parseCursorLimit({ limit: "500" })).toBe(30);
    expect(parseCursorLimit({ limit: "-1" })).toBe(10);
    expect(parseCursorLimit({ limit: "x" }, 20)).toBe(20);
  });

  it("builds the next page from limit + 1 rows", () => {
    const rows = [row(3, USER), row(2, OTHER), row(1, USER)];

    const first = buildCursorPage(rows, 2);
    expect(first.data).toHaveLength(2);
    expect(first.meta.hasMore).toBe(true);
    expect(decodeCursor(first.meta.nextCursor)).toEqual(rows[1]);

    const last = buildCursorPage(rows.slice(0, 2), 2);
    expect(last.meta).toEqual({ limit: 2, nextCursor: null, hasMore: false });
  });

  it("breaks createdAt ties by id", () => {
    const cursor = row(2, USER);
    expect(cursorWhere(null, "desc")).toEqual({});
    expect(cursorWhere(cursor, "desc")).toEqual({
      OR: [
        { createdAt: { lt: cursor.createdAt } },
        { createdAt: cursor.createdAt, id: { lt: USER } },
      ],
    });
    expect(cursorWhere(cursor, "asc").OR?.[1]).toEqual({
      createdAt: cursor.createdAt,
      id: { gt: USER },
    });
  });
});
