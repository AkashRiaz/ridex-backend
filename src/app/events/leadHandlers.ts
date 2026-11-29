import { LeadSource } from "../../generated/prisma/enums";
import { formatPrice } from "../helper/formatPrice";
import { formatLocalDateTime } from "../helper/timeZone";
import { prisma } from "../lib/prisma";
import { redisClient } from "../lib/redis";
import { LeadService } from "../module/lead/lead.service";
import { appEvents, safeHandler } from "./appEvents";

/*
 * A buyer's activity on a dealer listing → the dealer's CRM pipeline.
 * - first buyer message in a thread → CHAT lead
 * - buyer's offer → OFFER lead, or a timeline entry on the open lead
 * - test ride request → TEST_RIDE lead, or the open lead moves to TEST_RIDE
 * Non-dealer sellers are ignored inside LeadService.recordSystemLead.
 */
export const registerLeadHandlers = () => {
  appEvents.on(
    "message.created",
    safeHandler("lead:message.created", async (event) => {
      const conversation = await prisma.conversation.findUnique({
        where: { id: event.conversationId },
        select: {
          buyerId: true,
          sellerId: true,
          listingId: true,
          listing: { select: { title: true } },
        },
      });

      // only the buyer's messages count as an inquiry
      if (!conversation || conversation.buyerId !== event.senderId) return;

      // one lead check per thread a day; the buyer's later messages stop here
      const isFirstToday = await redisClient.set(
        `lead-chat:${event.conversationId}`,
        "1",
        { condition: "NX", expiration: { type: "EX", value: 24 * 60 * 60 } },
      );

      if (!isFirstToday) return;

      await LeadService.recordSystemLead({
        sellerId: conversation.sellerId,
        buyerId: conversation.buyerId,
        listingId: conversation.listingId,
        conversationId: event.conversationId,
        source: LeadSource.CHAT,
        activity: `Started a chat about "${conversation.listing.title}"`,
        data: { messageId: event.messageId },
      });
    }),
  );

  appEvents.on(
    "offer.created",
    safeHandler("lead:offer.created", async (event) => {
      if (event.proposedById !== event.buyerId) return;

      await LeadService.recordSystemLead({
        sellerId: event.sellerId,
        buyerId: event.buyerId,
        listingId: event.listingId,
        conversationId: event.conversationId,
        source: LeadSource.OFFER,
        activity: `Made an offer of ${formatPrice(event.amount)}`,
        data: { offerId: event.offerId, amount: event.amount },
      });
    }),
  );

  appEvents.on(
    "testRide.requested",
    safeHandler("lead:testRide.requested", async (event) => {
      await LeadService.recordSystemLead({
        sellerId: event.sellerId,
        buyerId: event.buyerId,
        listingId: event.listingId,
        conversationId: event.conversationId,
        source: LeadSource.TEST_RIDE,
        activity: `Asked for a test ride on ${formatLocalDateTime(new Date(event.startsAt))}`,
        data: { testRideId: event.testRideId },
      });
    }),
  );
};
