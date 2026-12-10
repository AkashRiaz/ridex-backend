import { Router } from "express";
import { auth } from "../../middleware/checkAuth";
import { optionalAuth } from "../../middleware/optionalAuth";
import { validateRequest } from "../../middleware/validateRequest";
import { POST_MODERATOR_ROLES, POST_ROLES } from "../post/post.utils";
import { CommentController } from "./comment.controller";
import {
  CreateCommentZodSchema,
  RemoveCommentZodSchema,
  UpdateCommentZodSchema,
} from "./comment.validation";

const router = Router();

// authors may delete their own; admins anyone's (checked in the service)
const DELETE_ROLES = [...new Set([...POST_ROLES, ...POST_MODERATOR_ROLES])];

router.get("/", optionalAuth(), CommentController.getComments);

router.post(
  "/",
  auth(...POST_ROLES),
  validateRequest(CreateCommentZodSchema),
  CommentController.createComment,
);

router.get("/:id/replies", optionalAuth(), CommentController.getReplies);

router.patch(
  "/:id",
  auth(...POST_ROLES),
  validateRequest(UpdateCommentZodSchema),
  CommentController.updateComment,
);

router.delete("/:id", auth(...DELETE_ROLES), CommentController.deleteComment);

router.put("/:id/like", auth(...POST_ROLES), CommentController.likeComment);

router.delete(
  "/:id/like",
  auth(...POST_ROLES),
  CommentController.unlikeComment,
);

router.patch(
  "/:id/admin/remove",
  auth(...POST_MODERATOR_ROLES),
  validateRequest(RemoveCommentZodSchema),
  CommentController.removeCommentByAdmin,
);

router.patch(
  "/:id/admin/restore",
  auth(...POST_MODERATOR_ROLES),
  CommentController.restoreCommentByAdmin,
);

export const CommentRoutes = router;
