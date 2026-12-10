import { Router } from "express";
import { Role } from "../../../generated/prisma/enums";
import { upload } from "../../lib/multer";
import { auth } from "../../middleware/checkAuth";
import { validateRequest } from "../../middleware/validateRequest";
import { CmsController } from "./cms.controller";
import {
  CreateBannerZodSchema,
  CreateCmsPageZodSchema,
  CreateHomeSectionZodSchema,
  ReorderBannersZodSchema,
  UpdateBannerZodSchema,
  UpdateCmsPageZodSchema,
  UpdateHomeSectionZodSchema,
} from "./cms.validation";

const router = Router();

const ADMIN_ROLES = [Role.SUPER_ADMIN, Role.ADMIN];

const bannerUpload = upload.fields([
  { name: "image", maxCount: 1 },
  { name: "mobileImage", maxCount: 1 },
]);

// ============================================
// Public
// ============================================

// live banners + home sections with their listings (cached)
router.get("/home", CmsController.getCmsHome);

// published pages (title + slug) for the footer and sitemap
router.get("/pages/public", CmsController.getPublicCmsPages);

router.get("/pages/slug/:slug", CmsController.getCmsPageBySlug);

// ============================================
// Banners (admin)
// ============================================

router.post(
  "/banners",
  auth(...ADMIN_ROLES),
  bannerUpload,
  validateRequest(CreateBannerZodSchema),
  CmsController.createBanner,
);

router.get("/banners", auth(...ADMIN_ROLES), CmsController.getAllBanners);

router.patch(
  "/banners/reorder",
  auth(...ADMIN_ROLES),
  validateRequest(ReorderBannersZodSchema),
  CmsController.reorderBanners,
);

router.get("/banners/:id", auth(...ADMIN_ROLES), CmsController.getBannerById);

router.patch(
  "/banners/:id",
  auth(...ADMIN_ROLES),
  bannerUpload,
  validateRequest(UpdateBannerZodSchema),
  CmsController.updateBanner,
);

router.delete("/banners/:id", auth(...ADMIN_ROLES), CmsController.deleteBanner);

// ============================================
// Home sections (admin)
// ============================================

router.post(
  "/sections",
  auth(...ADMIN_ROLES),
  validateRequest(CreateHomeSectionZodSchema),
  CmsController.createHomeSection,
);

router.get("/sections", auth(...ADMIN_ROLES), CmsController.getAllHomeSections);

router.get(
  "/sections/:id",
  auth(...ADMIN_ROLES),
  CmsController.getHomeSectionById,
);

router.patch(
  "/sections/:id",
  auth(...ADMIN_ROLES),
  validateRequest(UpdateHomeSectionZodSchema),
  CmsController.updateHomeSection,
);

router.delete(
  "/sections/:id",
  auth(...ADMIN_ROLES),
  CmsController.deleteHomeSection,
);

// ============================================
// Pages (admin)
// ============================================

router.post(
  "/pages",
  auth(...ADMIN_ROLES),
  validateRequest(CreateCmsPageZodSchema),
  CmsController.createCmsPage,
);

router.get("/pages", auth(...ADMIN_ROLES), CmsController.getAllCmsPages);

router.get("/pages/:id", auth(...ADMIN_ROLES), CmsController.getCmsPageById);

router.patch(
  "/pages/:id",
  auth(...ADMIN_ROLES),
  validateRequest(UpdateCmsPageZodSchema),
  CmsController.updateCmsPage,
);

router.delete("/pages/:id", auth(...ADMIN_ROLES), CmsController.deleteCmsPage);

export const CmsRoutes = router;
