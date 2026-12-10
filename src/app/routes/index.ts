import { Router } from "express";
import { AnalyticsRoutes } from "../module/analytics/analytics.route";
import { BlogRoutes } from "../module/blog/blog.route";
import { CmsRoutes } from "../module/cms/cms.route";
import { SeoRoutes } from "../module/seo/seo.route";
import { AuditLogRoutes } from "../module/auditLog/auditLog.route";
import { AuthRoutes } from "../module/auth/auth.route";
import { BrandRoutes } from "../module/brand/brand.route";
import { ChatRoutes } from "../module/chat/chat.route";
import { CompareRoutes } from "../module/compare/compare.route";
import { DashboardRoutes } from "../module/dashboard/dashboard.route";
import { DealerRoutes } from "../module/dealer/dealer.route";
import { ListingRoutes } from "../module/listing/listing.route";
import { NotificationRoutes } from "../module/notification/notification.route";
import { OfferRoutes } from "../module/offer/offer.route";
import { PriceInsightRoutes } from "../module/priceInsight/priceInsight.route";
import { QuickReplyRoutes } from "../module/quickReply/quickReply.route";
import { RecentlyViewedRoutes } from "../module/recentlyViewed/recentlyViewed.route";
import { ReportRoutes } from "../module/report/report.route";
import { ReviewRoutes } from "../module/review/review.route";
import { SavedSearchRoutes } from "../module/savedSearch/savedSearch.route";
import { FinancePartnerRoutes } from "../module/financePartner/financePartner.route";
import { LeadRoutes } from "../module/lead/lead.route";
import { LoanLeadRoutes } from "../module/loanLead/loanLead.route";
import { TestRideRoutes } from "../module/testRide/testRide.route";
import { SearchRoutes } from "../module/search/search.route";
import { UserRoutes } from "../module/user/user.route";
import { UserBlockRoutes } from "../module/userBlock/userBlock.route";
import { VehicleModelRoutes } from "../module/vehicleModel/vehicleModel.route";
import { VehicleTypeRoutes } from "../module/vehicleType/vehicleType.route";
import { VerificationRoutes } from "../module/verification/verification.route";
import { WishlistRoutes } from "../module/wishlist/wishlist.route";
import { BoostRoutes } from "../module/boost/boost.route";
import { CouponRoutes } from "../module/coupon/coupon.route";
import { InvoiceRoutes } from "../module/invoice/invoice.route";
import { PaymentRoutes } from "../module/payment/payment.route";
import { PlanRoutes } from "../module/plan/plan.route";
import { ReferralRoutes } from "../module/referral/referral.route";
import { SubscriptionRoutes } from "../module/subscription/subscription.route";
import { PostRoutes } from "../module/post/post.route";
import { CommentRoutes } from "../module/comment/comment.route";

const router = Router();

type TModuleRoute = {
  path: string;
  route: Router;
};

/*
 * Register every module router here.
 * Mounted under /api/v1 in app.ts.
 */
const moduleRoutes: TModuleRoute[] = [
  { path: "/auth", route: AuthRoutes },
  { path: "/users", route: UserRoutes },
  { path: "/vehicle-types", route: VehicleTypeRoutes },
  { path: "/brands", route: BrandRoutes },
  { path: "/vehicle-models", route: VehicleModelRoutes },
  { path: "/listings", route: ListingRoutes },
  { path: "/search", route: SearchRoutes },
  { path: "/wishlist", route: WishlistRoutes },
  { path: "/recently-viewed", route: RecentlyViewedRoutes },
  { path: "/reviews", route: ReviewRoutes },
  { path: "/reports", route: ReportRoutes },
  { path: "/verifications", route: VerificationRoutes },
  { path: "/conversations", route: ChatRoutes },
  { path: "/quick-replies", route: QuickReplyRoutes },
  { path: "/blocks", route: UserBlockRoutes },
  { path: "/notifications", route: NotificationRoutes },
  { path: "/dashboard", route: DashboardRoutes },
  { path: "/audit-logs", route: AuditLogRoutes },
  { path: "/offers", route: OfferRoutes },
  { path: "/test-rides", route: TestRideRoutes },
  { path: "/price-insights", route: PriceInsightRoutes },
  { path: "/compare", route: CompareRoutes },
  { path: "/saved-searches", route: SavedSearchRoutes },
  { path: "/finance-partners", route: FinancePartnerRoutes },
  { path: "/loan-leads", route: LoanLeadRoutes },
  { path: "/dealers", route: DealerRoutes },
  { path: "/leads", route: LeadRoutes },
  // billing (Phase 2 · Part 5)
  { path: "/plans", route: PlanRoutes },
  { path: "/subscriptions", route: SubscriptionRoutes },
  { path: "/boosts", route: BoostRoutes },
  { path: "/invoices", route: InvoiceRoutes },
  { path: "/payments", route: PaymentRoutes },
  { path: "/coupons", route: CouponRoutes },
  { path: "/referrals", route: ReferralRoutes },
  // analytics (Phase 2 · Part 6)
  { path: "/analytics", route: AnalyticsRoutes },
  // content & SEO (Phase 2 · Part 7)
  { path: "/cms", route: CmsRoutes },
  { path: "/blog", route: BlogRoutes },
  { path: "/seo", route: SeoRoutes },

  // Phase 3: community
  { path: "/posts", route: PostRoutes },
  { path: "/comments", route: CommentRoutes },
];

moduleRoutes.forEach((moduleRoute) => {
  router.use(moduleRoute.path, moduleRoute.route);
});

export const AppRoutes = router;
