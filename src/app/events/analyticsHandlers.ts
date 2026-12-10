import { AnalyticsService } from "../module/analytics/analytics.service";
import { appEvents, safeHandler } from "./appEvents";

/*
 * Engagement events → one +1 per event on the listing's daily stats row
 * (Phase 2 · Part 6). Sales are read from listings.soldAt, not counted here.
 */
export const registerAnalyticsHandlers = () => {
  appEvents.on(
    "listing.viewed",
    safeHandler("analytics:view", ({ listingId }) =>
      AnalyticsService.recordListingStat(listingId, "views"),
    ),
  );

  appEvents.on(
    "wishlist.added",
    safeHandler("analytics:save", ({ listingId }) =>
      AnalyticsService.recordListingStat(listingId, "saves"),
    ),
  );

  appEvents.on(
    "conversation.started",
    safeHandler("analytics:chat", ({ listingId }) =>
      AnalyticsService.recordListingStat(listingId, "chats"),
    ),
  );

  // a buyer's opening offer; counters (offer.countered) are part of the same negotiation
  appEvents.on(
    "offer.created",
    safeHandler("analytics:offer", ({ listingId }) =>
      AnalyticsService.recordListingStat(listingId, "offers"),
    ),
  );

  appEvents.on(
    "testRide.requested",
    safeHandler("analytics:testRide", ({ listingId }) =>
      AnalyticsService.recordListingStat(listingId, "testRides"),
    ),
  );
};
