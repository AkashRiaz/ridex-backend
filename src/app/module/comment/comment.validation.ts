import { z } from "zod";
import { RemovePostZodSchema } from "../post/post.validation";
import { MAX_COMMENT_LENGTH } from "./comment.utils";

const body = z
  .string({ message: "Write a comment" })
  .trim()
  .min(1, "Write a comment")
  .max(
    MAX_COMMENT_LENGTH,
    `A comment can be at most ${MAX_COMMENT_LENGTH} characters`,
  );

export const CreateCommentZodSchema = z.object({
  postId: z.uuid("Invalid post ID"),
  parentId: z.uuid("Invalid comment ID").nullable().optional(),
  body,
});

export const UpdateCommentZodSchema = z.object({ body });

// same rules as removing a post
export const RemoveCommentZodSchema = RemovePostZodSchema;
