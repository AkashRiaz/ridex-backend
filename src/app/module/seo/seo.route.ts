import { Router } from "express";
import { SeoController } from "./seo.controller";

const router = Router();

/*
 * Public data for the frontend's sitemap.xml (Next generateSitemaps).
 */
router.get("/sitemap", SeoController.getSitemapIndex);

// :type = listings | dealers | blog | pages · ?page=1 (5,000 URLs per page)
router.get("/sitemap/:type", SeoController.getSitemapEntries);

export const SeoRoutes = router;
