import { Router } from "express";
import { upload } from "../../lib/multer";
import { auth } from "../../middleware/checkAuth";
import { optionalAuth } from "../../middleware/optionalAuth";
import { validateRequest } from "../../middleware/validateRequest";
import { PostController } from "./post.controller";
import {
  MAX_POST_IMAGES,
  POST_MODERATOR_ROLES,
  POST_ROLES,
} from "./post.utils";
import {
  CreatePostZodSchema,
  RemovePostZodSchema,
  UpdatePostZodSchema,
} from "./post.validation";

const router = Router();

// photos come through the API; a video goes from the browser to Cloudinary
const postImages = upload.fields([
  { name: "images", maxCount: MAX_POST_IMAGES },
]);

// authors may delete their own; admins anyone's (checked in the service)
const DELETE_ROLES = [...new Set([...POST_ROLES, ...POST_MODERATOR_ROLES])];

router.post(
  "/",
  auth(...POST_ROLES),
  postImages,
  validateRequest(CreatePostZodSchema),
  PostController.createPost,
);

router.post(
  "/video-signature",
  auth(...POST_ROLES),
  PostController.getVideoUploadSignature,
);

router.get("/", optionalAuth(), PostController.getAllPosts);

router.get("/me", auth(...POST_ROLES), PostController.getMyPosts);

router.get("/saved", auth(...POST_ROLES), PostController.getSavedPosts);

router.get(
  "/admin",
  auth(...POST_MODERATOR_ROLES),
  PostController.getAllPostsByAdmin,
);

router.get("/:id", optionalAuth(), PostController.getPostById);

router.patch(
  "/:id",
  auth(...POST_ROLES),
  postImages,
  validateRequest(UpdatePostZodSchema),
  PostController.updatePost,
);

router.delete("/:id", auth(...DELETE_ROLES), PostController.deletePost);

router.put("/:id/like", auth(...POST_ROLES), PostController.likePost);

router.delete("/:id/like", auth(...POST_ROLES), PostController.unlikePost);

router.put("/:id/save", auth(...POST_ROLES), PostController.savePost);

router.delete("/:id/save", auth(...POST_ROLES), PostController.unsavePost);

router.post("/:id/share", optionalAuth(), PostController.sharePost);

router.get("/:id/likes", optionalAuth(), PostController.getPostLikes);

router.patch(
  "/:id/admin/remove",
  auth(...POST_MODERATOR_ROLES),
  validateRequest(RemovePostZodSchema),
  PostController.removePostByAdmin,
);

router.patch(
  "/:id/admin/restore",
  auth(...POST_MODERATOR_ROLES),
  PostController.restorePostByAdmin,
);

export const PostRoutes = router;
