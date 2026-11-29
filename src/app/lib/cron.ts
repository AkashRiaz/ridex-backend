import cron from "node-cron";
import { config } from "../config";
import { BoostService } from "../module/boost/boost.service";
import { DealerService } from "../module/dealer/dealer.service";
import { InvoiceService } from "../module/invoice/invoice.service";
import { PaymentService } from "../module/payment/payment.service";
import { SubscriptionService } from "../module/subscription/subscription.service";
import { LeadService } from "../module/lead/lead.service";
import { ListingService } from "../module/listing/listing.service";
import { NotificationService } from "../module/notification/notification.service";
import { OfferService } from "../module/offer/offer.service";
import { SavedSearchService } from "../module/savedSearch/savedSearch.service";
import { TestRideService } from "../module/testRide/testRide.service";
import { VerificationService } from "../module/verification/verification.service";
import { prisma } from "./prisma";

/*
 * Self-registered accounts that never verified their email or phone
 * are removed after UNVERIFIED_USER_TTL_HOURS. Admin-created and
 * Google accounts are never touched.
 */
export const deleteUnverifiedUsers = async () => {
  cron.schedule("0 * * * *", async () => {
    try {
      const cutoff = new Date(
        Date.now() - config.unverified_user_ttl_hours * 60 * 60 * 1000,
      );

      const deletedUsers = await prisma.user.deleteMany({
        where: {
          emailVerified: false,
          phoneVerified: false,
          googleId: null,
          createdById: null,
          createdAt: {
            lt: cutoff,
          },
        },
      });

      if (deletedUsers.count > 0) {
        console.log(`Deleted ${deletedUsers.count} unverified users.`);
      }
    } catch (error) {
      console.error("Error deleting unverified users:", error);
    }
  });
};

/*
 * Daily at 02:00: approved listings past expiresAt become EXPIRED.
 */
export const expireListings = async () => {
  cron.schedule("0 2 * * *", async () => {
    try {
      const count = await ListingService.expireListings();

      if (count > 0) {
        console.log(`Expired ${count} listing(s).`);
      }
    } catch (error) {
      console.error("Error expiring listings:", error);
    }
  });
};

/*
 * Daily at 03:00: delete verification document files 30 days after a decision.
 */
export const purgeVerificationDocuments = async () => {
  cron.schedule("0 3 * * *", async () => {
    try {
      const count = await VerificationService.purgeReviewedDocuments();

      if (count > 0) {
        console.log(`Purged documents of ${count} verification request(s).`);
      }
    } catch (error) {
      console.error("Error purging verification documents:", error);
    }
  });
};

/*
 * Hourly at :15: expire open offers past expiresAt and test ride requests
 * that were never confirmed before their start. The delayed jobs normally
 * do this on time; the sweep catches jobs Redis may have lost.
 */
export const expireOffers = async () => {
  cron.schedule("15 * * * *", async () => {
    try {
      const offers = await OfferService.expireDueOffers();
      const testRides = await TestRideService.expireDueTestRides();

      if (offers > 0) {
        console.log(`Expired ${offers} offer(s).`);
      }

      if (testRides > 0) {
        console.log(`Expired ${testRides} test ride request(s).`);
      }
    } catch (error) {
      console.error("Error expiring offers and test rides:", error);
    }
  });
};

/*
 * Daily at 04:00: delete read notifications older than NOTIFICATION_RETENTION_DAYS.
 */
export const deleteOldNotifications = async () => {
  cron.schedule("0 4 * * *", async () => {
    try {
      const count = await NotificationService.deleteOldNotifications();

      if (count > 0) {
        console.log(`Deleted ${count} old notification(s).`);
      }
    } catch (error) {
      console.error("Error deleting old notifications:", error);
    }
  });
};

/*
 * Daily at SAVED_SEARCH_DIGEST_HOUR (local TIMEZONE): one digest per saved
 * search with matches that were not announced yet.
 */
export const sendSavedSearchDigests = async () => {
  cron.schedule(
    `0 ${config.saved_search_digest_hour} * * *`,
    async () => {
      try {
        const count = await SavedSearchService.sendDailyDigests();

        if (count > 0) {
          console.log(`Sent ${count} saved-search digest(s).`);
        }
      } catch (error) {
        console.error("Error sending saved-search digests:", error);
      }
    },
    { timezone: config.timezone },
  );
};

/*
 * Hourly at :30: CSV imports stuck in the queue or a crashed worker are
 * marked FAILED, and lead follow-up reminders Redis may have lost are sent.
 */
export const sweepDealerJobs = async () => {
  cron.schedule("30 * * * *", async () => {
    try {
      const imports = await DealerService.failStaleImports();
      const followUps = await LeadService.sendDueFollowUps();

      if (imports > 0) {
        console.log(`Marked ${imports} stale inventory import(s) as failed.`);
      }

      if (followUps > 0) {
        console.log(`Sent ${followUps} missed lead follow-up reminder(s).`);
      }
    } catch (error) {
      console.error("Error sweeping dealer jobs:", error);
    }
  });
};

/*
 * Hourly at :45, billing housekeeping. Each step re-checks state, so a
 * late or repeated run is harmless:
 * - plans past their end expire; downgrades waiting behind them start
 * - monthly boost credits refill; renewal reminders go out
 * - boosts past their end expire; "ends tomorrow" notices go out
 * - unpaid invoices past expiresAt are cancelled (coupons released)
 * - unfinished checkouts are re-checked with the gateway
 */
export const sweepBilling = async () => {
  cron.schedule("45 * * * *", async () => {
    const steps: [string, () => Promise<unknown>][] = [
      [
        "expired subscriptions",
        () => SubscriptionService.expireSubscriptions(),
      ],
      [
        "started scheduled plans",
        () => SubscriptionService.activateScheduledSubscriptions(),
      ],
      ["credit refills", () => SubscriptionService.refillSubscriptionCredits()],
      ["renewal reminders", () => SubscriptionService.sendRenewalReminders()],
      ["expired boosts", () => BoostService.expireBoosts()],
      ["boost expiry notices", () => BoostService.sendExpiringBoostNotices()],
      ["expired invoices", () => InvoiceService.expireInvoices()],
      ["reconciled payments", () => PaymentService.reconcilePayments()],
    ];

    // one failing step never stops the others
    for (const [label, run] of steps) {
      try {
        const result = await run();
        // reconcile returns { abandoned, checked, settled }
        const count =
          typeof result === "number"
            ? result
            : (result as { settled: number; abandoned: number }).settled +
              (result as { settled: number; abandoned: number }).abandoned;

        if (count > 0) console.log(`Billing sweep: ${count} ${label}.`);
      } catch (error) {
        console.error(`Billing sweep failed (${label}):`, error);
      }
    }
  });
};
