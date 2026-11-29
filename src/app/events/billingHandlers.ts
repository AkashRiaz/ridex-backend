import { NotificationType, Role } from "../../generated/prisma/enums";
import { dashboardLink } from "../helper/dashboardPath";
import { formatPrice } from "../helper/formatPrice";
import { formatLocalDate } from "../helper/timeZone";
import { prisma } from "../lib/prisma";
import { BOOST_TYPE_TEXT } from "../module/boost/boost.utils";
import { NotificationService } from "../module/notification/notification.service";
import { ReferralService } from "../module/referral/referral.service";
import { appEvents, safeHandler } from "./appEvents";

/*
 * Billing events (Phase 2 · Part 5) → notifications and referral rewards.
 * The paid-invoice email is queued by the payment service itself.
 */

const invoiceLink = (role: Role, invoiceId: string) =>
  dashboardLink(role, `/billing/invoices/${invoiceId}`);

const billingLink = (role: Role) => dashboardLink(role, "/billing");

const boostLink = (role: Role) => dashboardLink(role, "/boosts");

// admins who handle money (never moderators)
const getBillingAdminIds = async () => {
  const admins = await prisma.user.findMany({
    where: { role: { in: [Role.SUPER_ADMIN, Role.ADMIN] }, isDeleted: false },
    select: { id: true },
  });

  return admins.map((admin) => admin.id);
};

export const registerBillingHandlers = () => {
  // ============================================
  // Payments
  // ============================================

  appEvents.on(
    "payment.completed",
    safeHandler("notify:payment.completed", async (event) => {
      if (event.amount <= 0) return;

      await NotificationService.notify(event.userId, {
        type: NotificationType.PAYMENT_SUCCEEDED,
        title: `Payment received: ${formatPrice(event.amount)}`,
        body: `Invoice ${event.invoiceNumber} is paid. Thank you!`,
        link: (role) => invoiceLink(role, event.invoiceId),
        data: { invoiceId: event.invoiceId, paymentId: event.paymentId },
        ctaLabel: "View invoice",
      });
    }),
  );

  // the referee's first real payment rewards the person who invited them
  appEvents.on(
    "payment.completed",
    safeHandler("referral:payment.completed", async (event) => {
      await ReferralService.qualifyReferral({
        userId: event.userId,
        paymentId: event.paymentId,
        amount: event.amount,
      });
    }),
  );

  appEvents.on(
    "payment.failed",
    safeHandler("notify:payment.failed", async (event) => {
      // a cancelled checkout is the user's own choice: no message
      if (event.status !== "FAILED") return;

      await NotificationService.notify(event.userId, {
        type: NotificationType.PAYMENT_FAILED,
        title: "Your payment did not go through",
        body: `${formatPrice(event.amount)} for invoice ${event.invoiceNumber}${event.reason ? `: ${event.reason}` : ""}. You can try again with another method.`,
        link: (role) => invoiceLink(role, event.invoiceId),
        data: { invoiceId: event.invoiceId, paymentId: event.paymentId },
        ctaLabel: "Try again",
      });
    }),
  );

  appEvents.on(
    "payment.refunded",
    safeHandler("notify:payment.refunded", async (event) => {
      await NotificationService.notify(event.userId, {
        type: NotificationType.PAYMENT_REFUNDED,
        title: `Refund of ${formatPrice(event.refundAmount)} sent`,
        body: `Invoice ${event.invoiceNumber} was refunded to your ${event.gateway === "BKASH" ? "bKash account" : "payment method"}. Reason: ${event.reason}`,
        link: (role) => invoiceLink(role, event.invoiceId),
        data: { invoiceId: event.invoiceId, paymentId: event.paymentId },
        ctaLabel: "View invoice",
      });
    }),
  );

  appEvents.on(
    "payment.needsReview",
    safeHandler("notify:payment.needsReview", async (event) => {
      await NotificationService.notifyUsers(await getBillingAdminIds(), {
        type: NotificationType.PAYMENT_NEEDS_REVIEW,
        title: `Payment needs review: ${formatPrice(event.amount)}`,
        body: `${event.invoiceNumber}: ${event.reason}. Decide whether to refund it.`,
        link: (role) => dashboardLink(role, `/payments/${event.paymentId}`),
        data: { invoiceId: event.invoiceId, paymentId: event.paymentId },
        ctaLabel: "Review payment",
      });
    }),
  );

  // ============================================
  // Subscriptions
  // ============================================

  appEvents.on(
    "subscription.activated",
    safeHandler("notify:subscription.activated", async (event) => {
      const copy = {
        new: `Your ${event.planName} plan is active`,
        upgrade: `You're now on ${event.planName}`,
        renewal: `${event.planName} renewed`,
        downgrade: `${event.planName} has started`,
        grant: `You've been given ${event.planName}`,
      }[event.kind];

      await NotificationService.notify(event.userId, {
        type: NotificationType.SUBSCRIPTION_ACTIVATED,
        title: copy,
        body:
          event.periodStart.getTime() > Date.now()
            ? `It starts on ${formatLocalDate(event.periodStart)} and runs until ${formatLocalDate(event.periodEnd)}.`
            : `Active until ${formatLocalDate(event.periodEnd)}.`,
        link: billingLink,
        data: { subscriptionId: event.subscriptionId, planId: event.planId },
        ctaLabel: "See your plan",
      });
    }),
  );

  appEvents.on(
    "subscription.expiring",
    safeHandler("notify:subscription.expiring", async (event) => {
      await NotificationService.notify(event.userId, {
        type: NotificationType.SUBSCRIPTION_EXPIRING,
        title: `Your ${event.planName} plan ends on ${formatLocalDate(event.periodEnd)}`,
        body: "Renew now to keep your listing limit and monthly boost credits.",
        link: billingLink,
        data: { subscriptionId: event.subscriptionId, planId: event.planId },
        ctaLabel: "Renew plan",
      });
    }),
  );

  appEvents.on(
    "subscription.expired",
    safeHandler("notify:subscription.expired", async (event) => {
      await NotificationService.notify(event.userId, {
        type: NotificationType.SUBSCRIPTION_EXPIRED,
        title: `Your ${event.planName} plan has ended`,
        body: "You're back on the free plan. Your live listings stay up; new ones count against the free limit.",
        link: billingLink,
        data: { subscriptionId: event.subscriptionId, planId: event.planId },
        ctaLabel: "Choose a plan",
      });
    }),
  );

  appEvents.on(
    "subscription.cancelled",
    safeHandler("notify:subscription.cancelled", async (event) => {
      await NotificationService.notify(event.userId, {
        type: NotificationType.SUBSCRIPTION_EXPIRED,
        title: `Your ${event.planName} plan was ended`,
        body: `Reason: ${event.reason}`,
        link: billingLink,
        data: { subscriptionId: event.subscriptionId, planId: event.planId },
        ctaLabel: "See your plan",
      });
    }),
  );

  // ============================================
  // Boosts
  // ============================================

  appEvents.on(
    "boost.activated",
    safeHandler("notify:boost.activated", async (event) => {
      const label = BOOST_TYPE_TEXT[event.type];
      const startsLater = event.startsAt.getTime() > Date.now() + 60_000;

      await NotificationService.notify(event.sellerId, {
        type: NotificationType.BOOST_ACTIVATED,
        title: startsLater
          ? `${label} boost queued for "${event.listingTitle}"`
          : `"${event.listingTitle}" is boosted: ${label}`,
        body: startsLater
          ? `It starts on ${formatLocalDate(event.startsAt)}, right after the current boost, and runs until ${formatLocalDate(event.endsAt)}.`
          : `Runs until ${formatLocalDate(event.endsAt)}.`,
        link: boostLink,
        data: { boostId: event.boostId, listingId: event.listingId },
        ctaLabel: "View boosts",
      });
    }),
  );

  appEvents.on(
    "boost.expiring",
    safeHandler("notify:boost.expiring", async (event) => {
      await NotificationService.notify(event.sellerId, {
        type: NotificationType.BOOST_EXPIRING,
        title: `${BOOST_TYPE_TEXT[event.type]} boost ends tomorrow`,
        body: `"${event.listingTitle}" stops being boosted on ${formatLocalDate(event.endsAt)}. Extend it to stay on top.`,
        link: boostLink,
        data: { boostId: event.boostId, listingId: event.listingId },
        ctaLabel: "Extend boost",
      });
    }),
  );

  appEvents.on(
    "boost.expired",
    safeHandler("notify:boost.expired", async (event) => {
      await NotificationService.notify(event.sellerId, {
        type: NotificationType.BOOST_EXPIRED,
        title: `${BOOST_TYPE_TEXT[event.type]} boost ended`,
        body: `"${event.listingTitle}" is no longer boosted.`,
        link: boostLink,
        data: { boostId: event.boostId, listingId: event.listingId },
        ctaLabel: "Boost again",
      });
    }),
  );

  appEvents.on(
    "boost.cancelled",
    safeHandler("notify:boost.cancelled", async (event) => {
      await NotificationService.notify(event.sellerId, {
        type: NotificationType.BOOST_EXPIRED,
        title: `${BOOST_TYPE_TEXT[event.type]} boost stopped`,
        body: `"${event.listingTitle}": ${event.reason}`,
        link: boostLink,
        data: { boostId: event.boostId, listingId: event.listingId },
        ctaLabel: "View boosts",
      });
    }),
  );

  // ============================================
  // Referrals
  // ============================================

  appEvents.on(
    "referral.rewarded",
    safeHandler("notify:referral.rewarded", async (event) => {
      await NotificationService.notify(event.referrerId, {
        type: NotificationType.REFERRAL_REWARDED,
        title: `You earned ${formatPrice(event.amount)} off`,
        body: `${event.refereeName} joined with your link. Use code ${event.couponCode} before ${formatLocalDate(event.expiresAt)}.`,
        link: (role) => dashboardLink(role, "/referrals"),
        data: { referralId: event.referralId, couponCode: event.couponCode },
        ctaLabel: "See rewards",
      });
    }),
  );
};
