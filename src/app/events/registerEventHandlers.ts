import { config } from "../config";
import { registerAnalyticsHandlers } from "./analyticsHandlers";
import { TAppEvents, appEvents, safeHandler } from "./appEvents";
import { registerBillingHandlers } from "./billingHandlers";
import { registerDealerHandlers } from "./dealerHandlers";
import { registerLeadHandlers } from "./leadHandlers";
import { registerLoanLeadHandlers } from "./loanLeadHandlers";
import { registerNotificationHandlers } from "./notificationHandlers";
import { registerOfferHandlers } from "./offerHandlers";
import { registerSavedSearchHandlers } from "./savedSearchHandlers";
import { registerTestRideHandlers } from "./testRideHandlers";

/*
 * Development log for every event, plus the notification handlers
 * (Phase 1 · Part 5), offers, test rides and saved-search alerts
 * financing requests, billing and analytics (Phase 2), community posts and comments (Phase 3). Social auto-post handlers subscribe here later.
 * "listing.viewed" is left out of the development log (one line per page view).
 */
export const registerEventHandlers = () => {
  const events: (keyof TAppEvents)[] = [
    "listing.submitted",
    "listing.approved",
    "listing.rejected",
    "listing.sold",
    "listing.priceDropped",
    "listing.expired",
    "review.created",
    "review.replied",
    "report.created",
    "report.resolved",
    "verification.submitted",
    "verification.approved",
    "verification.rejected",
    "message.created",
    "conversation.started",
    "wishlist.added",
    "listing.deleted",
    "offer.created",
    "offer.countered",
    "offer.accepted",
    "offer.declined",
    "offer.withdrawn",
    "offer.expired",
    "offer.cancelled",
    "testRide.requested",
    "testRide.confirmed",
    "testRide.declined",
    "testRide.cancelled",
    "testRide.expired",
    "testRide.completed",
    "testRide.noShow",
    "testRide.reminder",
    "savedSearch.matched",
    "savedSearch.digest",
    "loanLead.submitted",
    "loanLead.withdrawn",
    "loanLead.sentToPartner",
    "loanLead.statusChanged",
    "lead.created",
    "lead.assigned",
    "lead.followUpDue",
    "inventoryImport.finished",
    "payment.completed",
    "payment.failed",
    "payment.refunded",
    "payment.needsReview",
    "subscription.activated",
    "subscription.expiring",
    "subscription.expired",
    "subscription.cancelled",
    "boost.activated",
    "boost.expiring",
    "boost.expired",
    "boost.cancelled",
    "referral.rewarded",
    "post.removed",
    "comment.created",
    "comment.removed",
  ];

  for (const event of events) {
    appEvents.on(
      event,
      safeHandler(`log:${event}`, (payload) => {
        if (config.node_env === "development") {
          console.log(`[event] ${event}`, JSON.stringify(payload));
        }
      }),
    );
  }

  registerNotificationHandlers();
  registerOfferHandlers();
  registerTestRideHandlers();
  registerSavedSearchHandlers();
  registerLoanLeadHandlers();
  registerDealerHandlers();
  registerLeadHandlers();
  registerBillingHandlers();
  registerAnalyticsHandlers();
};
