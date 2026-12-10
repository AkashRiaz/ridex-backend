import { z } from "zod";
import {
  MAX_POST_BODY_LENGTH,
  MAX_POST_IMAGES,
  MAX_REMOVE_REASON_LENGTH,
} from "./post.utils";

const body = z
  .string({ message: "Post text must be text" })
  .trim()
  .max(
    MAX_POST_BODY_LENGTH,
    `A post can be at most ${MAX_POST_BODY_LENGTH} characters`,
  );

const listingId = z.uuid("Invalid listing ID").nullable().optional();

export const CreatePostZodSchema = z.object({
  body: body.default(""),
  listingId,
  video: z
    .object({
      publicId: z
        .string({ message: "Video ID is required" })
        .trim()
        .min(1, "Video ID is required")
        .max(255, "Invalid video ID"),
    })
    .optional(),
});

export const UpdatePostZodSchema = z.object({
  body: body.optional(),
  listingId,
  removeMediaIds: z
    .array(z.uuid("Invalid media ID"))
    .max(MAX_POST_IMAGES, "Too many media IDs")
    .optional(),
});

export const RemovePostZodSchema = z.object({
  reason: z
    .string({ message: "Add a reason" })
    .trim()
    .min(3, "Add a reason (at least 3 characters)")
    .max(
      MAX_REMOVE_REASON_LENGTH,
      `Reason must be at most ${MAX_REMOVE_REASON_LENGTH} characters`,
    ),
});
