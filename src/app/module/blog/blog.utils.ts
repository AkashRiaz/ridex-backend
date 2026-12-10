import { ContentStatus } from "../../../generated/prisma/enums";

/*
 * Pure helpers for the blog: reading time, excerpts from Markdown,
 * tag clean-up and the "is it public yet" rule.
 */

const WORDS_PER_MINUTE = 200;

const EXCERPT_LENGTH = 200;

/*
 * Markdown → plain text, good enough for word counts and excerpts:
 * drops code fences, images, link URLs, headings/quote/list markers and emphasis.
 */
export const stripMarkdown = (markdown: string) =>
  markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/(\*\*|__|\*|_|~~)(.*?)\1/g, "$2")
    .replace(/\|/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export const computeReadingMinutes = (markdown: string) => {
  const words = stripMarkdown(markdown).split(" ").filter(Boolean).length;
  return Math.max(1, Math.round(words / WORDS_PER_MINUTE));
};

/*
 * The first ~200 characters of the body, cut at a word boundary.
 */
export const buildExcerpt = (markdown: string, length = EXCERPT_LENGTH) => {
  const text = stripMarkdown(markdown);
  if (text.length <= length) return text;

  const cut = text.slice(0, length);
  const lastSpace = cut.lastIndexOf(" ");

  return `${(lastSpace > length * 0.6 ? cut.slice(0, lastSpace) : cut).trim()}…`;
};

/*
 * "  Riding Tips ", "riding-tips", "RIDING tips" → one "riding tips" tag.
 */
export const normalizeTags = (tags: string[]) =>
  Array.from(
    new Set(
      tags
        .map((tag) =>
          tag
            .trim()
            .toLowerCase()
            .replace(/[-_\s]+/g, " "),
        )
        .filter(Boolean),
    ),
  );

// a post is public when published and its date has come
export const publicPostWhere = (now = new Date()) => ({
  status: ContentStatus.PUBLISHED,
  publishedAt: { lte: now },
});

export const isPostPublic = (
  post: { status: ContentStatus; publishedAt: Date | null },
  now = new Date(),
) =>
  post.status === ContentStatus.PUBLISHED &&
  post.publishedAt !== null &&
  post.publishedAt <= now;

/*
 * Publishing without a date means "now"; a date on a draft is kept for later.
 */
export const resolvePublishedAt = (
  status: ContentStatus,
  requested: Date | null | undefined,
  existing: Date | null,
  now = new Date(),
) => {
  if (requested !== undefined && requested !== null) return requested;
  if (requested === null)
    return status === ContentStatus.PUBLISHED ? now : null;
  if (status === ContentStatus.PUBLISHED) return existing ?? now;
  return existing;
};
