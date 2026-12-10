import {
  ListingStatus,
  PostStatus,
  Role,
} from "../../../generated/prisma/enums";
import { config } from "../../config";
import { TCloudinaryVideo } from "../../utils/uploadToCloudinary";
import { CHAT_ROLES } from "../chat/chat.utils";

// ============================================
// Constants
// ============================================

// who can post, like, save and comment: the same people who can chat
export const POST_ROLES: Role[] = CHAT_ROLES;

// remove / restore posts and comments
export const POST_MODERATOR_ROLES: Role[] = [
  Role.SUPER_ADMIN,
  Role.ADMIN,
  Role.MODERATOR,
];

// delete anyone's post outright
export const POST_DELETE_ADMIN_ROLES: Role[] = [Role.SUPER_ADMIN, Role.ADMIN];

export const MAX_POST_BODY_LENGTH = 3000;

export const MAX_POST_IMAGES = 10;

export const MAX_POST_VIDEO_BYTES = 100 * 1024 * 1024;

export const MAX_POST_VIDEO_SECONDS = 180;

export const POST_VIDEO_FORMATS = ["mp4", "mov", "webm", "m4v"];

export const POST_RATE_LIMIT_PER_HOUR = 10;

// one share per person (or browser) per post per day
export const POST_SHARE_WINDOW_SECONDS = 24 * 60 * 60;

export const MAX_REMOVE_REASON_LENGTH = 300;

// ============================================
// Keys and folders
// ============================================

const appFolder = () => config.app_name.toLowerCase();

export const postImageFolder = () => `${appFolder()}/posts/images`;

// per user, so a signed upload can only be used by the user it was made for
export const postVideoFolder = (userId: string) =>
  `${appFolder()}/posts/videos/${userId}`;

export const postRateKey = (userId: string) => `post-rate:${userId}`;

export const postShareKey = (postId: string, viewerKey: string) =>
  `post-share:${postId}:${viewerKey}`;

// ============================================
// Rules (pure, unit-tested)
// ============================================

export type TRuleResult =
  | { allowed: true }
  | { allowed: false; reason: string };

const allow: TRuleResult = { allowed: true };
const deny = (reason: string): TRuleResult => ({ allowed: false, reason });

/*
 * A post needs something to show, and holds images OR one video.
 */
export const evaluatePostContent = (input: {
  body: string;
  imageCount: number;
  hasVideo: boolean;
  hasListing: boolean;
}): TRuleResult => {
  if (input.imageCount > MAX_POST_IMAGES) {
    return deny(`A post can have at most ${MAX_POST_IMAGES} photos`);
  }

  if (input.imageCount > 0 && input.hasVideo) {
    return deny("A post can have photos or one video, not both");
  }

  if (
    !input.body.trim() &&
    input.imageCount === 0 &&
    !input.hasVideo &&
    !input.hasListing
  ) {
    return deny("Write something or add a photo, video or listing");
  }

  return allow;
};

/*
 * The uploaded video must be the user's own upload, and within the limits.
 */
export const evaluatePostVideo = (
  video: TCloudinaryVideo | null,
  userId: string,
): TRuleResult => {
  if (!video) return deny("The video was not found. Please upload it again");

  if (!video.publicId.startsWith(`${postVideoFolder(userId)}/`)) {
    return deny("The video was not found. Please upload it again");
  }

  if (!POST_VIDEO_FORMATS.includes(video.format.toLowerCase())) {
    return deny("Videos must be MP4, MOV or WebM");
  }

  if (video.bytes > MAX_POST_VIDEO_BYTES) {
    return deny(
      `Videos can be at most ${MAX_POST_VIDEO_BYTES / 1024 / 1024} MB`,
    );
  }

  // an unknown length is never let through
  if (video.durationSeconds === null) {
    return deny("We couldn't read the video's length. Please try another file");
  }

  if (video.durationSeconds > MAX_POST_VIDEO_SECONDS) {
    return deny(
      `Videos can be at most ${MAX_POST_VIDEO_SECONDS / 60} minutes long`,
    );
  }

  return allow;
};

/*
 * Shoppable post: only your own live listing (dealer staff: the dealer's).
 */
export const evaluateShoppableListing = (input: {
  listing: {
    sellerId: string;
    status: ListingStatus;
    isDeleted: boolean;
  } | null;
  actingSellerId: string;
}): TRuleResult => {
  if (!input.listing || input.listing.isDeleted) {
    return deny("Listing not found");
  }

  if (input.listing.sellerId !== input.actingSellerId) {
    return deny("You can only link your own listings");
  }

  if (input.listing.status !== ListingStatus.APPROVED) {
    return deny("Only live listings can be linked");
  }

  return allow;
};

type TPostAccess = { authorId: string; status: PostStatus };
type TViewer = { userId: string; role: Role } | null | undefined;

export const isPostModerator = (viewer: TViewer) =>
  Boolean(viewer && POST_MODERATOR_ROLES.includes(viewer.role));

// removed posts stay visible to their author (with the reason) and to moderators
export const canViewPost = (post: TPostAccess, viewer: TViewer) =>
  post.status === PostStatus.PUBLISHED ||
  viewer?.userId === post.authorId ||
  isPostModerator(viewer);

export const canEditPost = (post: TPostAccess, viewer: TViewer) =>
  viewer?.userId === post.authorId && post.status === PostStatus.PUBLISHED;

export const canDeletePost = (post: TPostAccess, viewer: TViewer) =>
  Boolean(
    viewer &&
      (viewer.userId === post.authorId ||
        POST_DELETE_ADMIN_ROLES.includes(viewer.role)),
  );

// likes, saves and comments only on published posts
export const canInteractWithPost = (post: TPostAccess) =>
  post.status === PostStatus.PUBLISHED;
