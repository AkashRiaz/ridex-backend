import { EventEmitter } from "node:events";
import { LoanLeadStatus } from "../../generated/prisma/enums";
import { IInventoryImportFinishedEvent } from "../module/dealer/dealer.interface";
import { ILeadRef } from "../module/lead/lead.interface";
import { ILoanLeadRef } from "../module/loanLead/loanLead.interface";
import { IOfferRef } from "../module/offer/offer.interface";
import {
  ISavedSearchDigestEvent,
  ISavedSearchMatchedEvent,
} from "../module/savedSearch/savedSearch.interface";
import { ITestRideRef } from "../module/testRide/testRide.interface";
import { TReminderKind } from "../module/testRide/testRide.utils";
import { IBoostRef } from "../module/boost/boost.interface";
import {
  IPaymentFailedEvent,
  IPaymentRef,
} from "../module/payment/payment.interface";
import { IReferralRewardedEvent } from "../module/referral/referral.interface";
import { IPostRemovedEvent } from "../module/post/post.interface";
import {
  ICommentCreatedEvent,
  ICommentRemovedEvent,
} from "../module/comment/comment.interface";
import { ISubscriptionRef } from "../module/subscription/subscription.interface";
import { TPlanChangeKind } from "../module/subscription/subscription.utils";

/*
 * Internal domain events (core rule 5). Services emit AFTER commit;
 * notification / saved-search / social-post / analytics handlers subscribe.
 * Handlers must never throw into the emitter — wrap with `safeHandler`.
 */

type TListingRef = {
  listingId: string;
  sellerId: string;
  title: string;
  slug: string;
};

export type TAppEvents = {
  "listing.submitted": TListingRef;
  "listing.approved": TListingRef & { approvedById: string };
  "listing.rejected": TListingRef & { reason: string; rejectedById: string };
  "listing.sold": TListingRef;
  "listing.priceDropped": TListingRef & { oldPrice: number; newPrice: number };
  "listing.expired": TListingRef;
  "listing.deleted": TListingRef & { deletedById: string };
  // a new unique view (once per viewer per 24h, never the owner) → analytics
  "listing.viewed": { listingId: string; sellerId: string };
  // a buyer saved a listing → analytics
  "wishlist.added": { listingId: string; sellerId: string; userId: string };
  "review.created": {
    reviewId: string;
    sellerId: string;
    reviewerId: string;
    rating: number;
  };
  "review.replied": { reviewId: string; sellerId: string; reviewerId: string };
  "report.created": {
    reportId: string;
    targetType: string;
    targetId: string;
    reporterId: string;
  };
  "report.resolved": {
    reportId: string;
    reporterId: string;
    targetType: string;
    status: "RESOLVED" | "DISMISSED";
    actionTaken: string | null;
  };
  "verification.submitted": { requestId: string; userId: string; type: string };
  "verification.approved": { requestId: string; userId: string; type: string };
  "verification.rejected": {
    requestId: string;
    userId: string;
    type: string;
    reason: string;
  };
  // a buyer opened a new conversation about a listing → analytics
  "conversation.started": {
    conversationId: string;
    listingId: string;
    buyerId: string;
    sellerId: string;
  };
  "message.created": {
    messageId: string;
    conversationId: string;
    senderId: string;
    recipientId: string;
  };
  "offer.created": IOfferRef;
  "offer.countered": IOfferRef & { counteredOfferId: string };
  "offer.accepted": IOfferRef;
  "offer.declined": IOfferRef & { reason: string | null };
  "offer.withdrawn": IOfferRef;
  "offer.expired": IOfferRef;
  "offer.cancelled": IOfferRef & { reason: string };
  "testRide.requested": ITestRideRef;
  "testRide.confirmed": ITestRideRef & { note: string };
  "testRide.declined": ITestRideRef & { reason: string };
  // cancelledById null = cancelled by the system (listing sold, removed, …)
  "testRide.cancelled": ITestRideRef & {
    cancelledById: string | null;
    reason: string;
  };
  "testRide.expired": ITestRideRef;
  "testRide.completed": ITestRideRef;
  "testRide.noShow": ITestRideRef;
  "testRide.reminder": ITestRideRef & { kind: TReminderKind };
  // a live listing matched a saved search with instant alerts
  "savedSearch.matched": ISavedSearchMatchedEvent;
  // daily digest of matches not announced yet
  "savedSearch.digest": ISavedSearchDigestEvent;
  // a buyer asked for financing (→ admins)
  "loanLead.submitted": ILoanLeadRef & { fullName: string; loanAmount: number };
  // the buyer withdrew it (→ admins)
  "loanLead.withdrawn": ILoanLeadRef & {
    previousStatus: LoanLeadStatus;
    partnerName: string | null;
  };
  // an admin sent it (or re-sent it to another partner) (→ partner email, buyer)
  "loanLead.sentToPartner": ILoanLeadRef & {
    partnerId: string;
    partnerName: string;
    isResend: boolean;
  };
  // an admin or the system moved it on (→ buyer)
  "loanLead.statusChanged": ILoanLeadRef & {
    previousStatus: LoanLeadStatus;
    closeReason: string | null;
    partnerName: string | null;
  };
  // a new inquiry in a dealer's pipeline (→ dealer + managers)
  // createdById null = created by the system from chat, an offer or a test ride
  "lead.created": ILeadRef & { createdById: string | null };
  // a lead was given to someone (→ the assignee, unless they assigned it)
  "lead.assigned": ILeadRef & { assignedToId: string; assignedById: string };
  // the follow-up date was reached (→ the assignee, or the dealer)
  "lead.followUpDue": ILeadRef & { recipientId: string; dueAt: Date };
  // a CSV upload finished in the inventory-import job (→ whoever started it)
  "inventoryImport.finished": IInventoryImportFinishedEvent;
  // ---- billing (Phase 2 · Part 5) ----
  "payment.completed": IPaymentRef;
  "payment.failed": IPaymentFailedEvent;
  "payment.refunded": IPaymentRef & {
    refundAmount: number;
    revoked: boolean;
    reason: string;
  };
  // money arrived that could not be applied: admins review a refund
  "payment.needsReview": IPaymentRef & { reason: string };
  "subscription.activated": ISubscriptionRef & {
    kind: TPlanChangeKind | "grant";
  };
  "subscription.expiring": ISubscriptionRef;
  "subscription.expired": ISubscriptionRef;
  "subscription.cancelled": ISubscriptionRef & { reason: string };
  "boost.activated": IBoostRef;
  "boost.expiring": IBoostRef;
  "boost.expired": IBoostRef;
  "boost.cancelled": IBoostRef & { reason: string };
  "referral.rewarded": IReferralRewardedEvent;

  // community (Phase 3)
  "post.removed": IPostRemovedEvent;
  "comment.created": ICommentCreatedEvent;
  "comment.removed": ICommentRemovedEvent;
};

class TypedEmitter {
  private emitter = new EventEmitter();

  emit<K extends keyof TAppEvents>(event: K, payload: TAppEvents[K]) {
    this.emitter.emit(event, payload);
  }

  on<K extends keyof TAppEvents>(
    event: K,
    handler: (payload: TAppEvents[K]) => void | Promise<void>,
  ) {
    this.emitter.on(event, handler);
  }
}

export const appEvents = new TypedEmitter();

export const safeHandler =
  <T>(name: string, handler: (payload: T) => void | Promise<void>) =>
  async (payload: T) => {
    try {
      await handler(payload);
    } catch (error) {
      console.error(`Event handler "${name}" failed:`, error);
    }
  };
