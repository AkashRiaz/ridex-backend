import { DealerService } from "../module/dealer/dealer.service";
import { appEvents, safeHandler } from "./appEvents";

/*
 * A dealer listing went live → its followers get an in-app notice
 * (email only if they turned it on). Once per listing.
 */
export const registerDealerHandlers = () => {
  appEvents.on(
    "listing.approved",
    safeHandler("dealer:listing.approved", async (event) => {
      await DealerService.notifyFollowersOfNewListing(event);
    }),
  );
};
