import { Router } from "express";
import { Role } from "../../../generated/prisma/enums";
import { upload } from "../../lib/multer";
import { auth } from "../../middleware/checkAuth";
import { optionalAuth } from "../../middleware/optionalAuth";
import { validateRequest } from "../../middleware/validateRequest";
import { BlogController } from "./blog.controller";
import {
  CreateBlogCategoryZodSchema,
  CreateBlogPostZodSchema,
  UpdateBlogCategoryZodSchema,
  UpdateBlogPostZodSchema,
} from "./blog.validation";

const router = Router();

const ADMIN_ROLES = [Role.SUPER_ADMIN, Role.ADMIN];

const coverUpload = upload.fields([{ name: "coverImage", maxCount: 1 }]);

// ============================================
// Posts
// ============================================

router.post(
  "/posts",
  auth(...ADMIN_ROLES),
  coverUpload,
  validateRequest(CreateBlogPostZodSchema),
  BlogController.createBlogPost,
);

// public: published posts. ?searchTerm, category, tag, featured, page, limit
router.get("/posts", BlogController.getAllBlogPosts);

// admin: every status. ?status=DRAFT|PUBLISHED|SCHEDULED, categoryId, searchTerm
router.get(
  "/posts/admin",
  auth(...ADMIN_ROLES),
  BlogController.getAllBlogPostsByAdmin,
);

// public (admins can preview drafts)
router.get(
  "/posts/slug/:slug",
  optionalAuth(),
  BlogController.getBlogPostBySlug,
);

router.get("/posts/:id", auth(...ADMIN_ROLES), BlogController.getBlogPostById);

router.patch(
  "/posts/:id",
  auth(...ADMIN_ROLES),
  coverUpload,
  validateRequest(UpdateBlogPostZodSchema),
  BlogController.updateBlogPost,
);

router.delete(
  "/posts/:id",
  auth(...ADMIN_ROLES),
  BlogController.deleteBlogPost,
);

// ============================================
// Categories
// ============================================

router.post(
  "/categories",
  auth(...ADMIN_ROLES),
  validateRequest(CreateBlogCategoryZodSchema),
  BlogController.createBlogCategory,
);

// public, with public post counts (?all=true counts drafts too)
router.get("/categories", BlogController.getAllBlogCategories);

router.patch(
  "/categories/:id",
  auth(...ADMIN_ROLES),
  validateRequest(UpdateBlogCategoryZodSchema),
  BlogController.updateBlogCategory,
);

router.delete(
  "/categories/:id",
  auth(...ADMIN_ROLES),
  BlogController.deleteBlogCategory,
);

export const BlogRoutes = router;
