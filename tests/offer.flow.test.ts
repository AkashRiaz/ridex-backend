import bcrypt from "bcrypt";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../src/app";
import { config } from "../src/app/config";
import { prisma } from "../src/app/lib/prisma";
import { enqueueJob } from "../src/app/lib/queue";
import { redisClient } from "../src/app/lib/redis";
import { OfferService } from "../src/app/module/offer/offer.service";
import { offerRateKey } from "../src/app/module/offer/offer.utils";
import { Role } from "../src/generated/prisma/enums";

/*
 * End-to-end offer flow over HTTP:
 * make → counter → counter → accept, decline, withdraw, expiry,
 * plus the amount rules, one open offer per chat, and who may do what.
 * Runs only when DATABASE_URL_TEST is set (see vitest.config.ts).
 * Every row it creates is removed afterwards; Redis keys are unique to this run.
 */
const isIntegration = process.env.RIDEX_INTEGRATION === "true";

// expiry jobs are checked here, never added to the real queue
vi.mock("../src/app/lib/queue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/app/lib/queue")>()),
  enqueueJob: vi.fn(async () => undefined),
}));

const runId = Date.now();
const TEST_DOMAIN = "offer.ridex.test";
const password = "Ride@2026x";
const api = "/api/v1";
const PRICE = 100000;

const emailOf = (name: string) => `${name}.${runId}@${TEST_DOMAIN}`;

describe.skipIf(!isIntegration)("offer flow (integration)", () => {
  const tokens: Record<string, string> = {};
  const userIds: Record<string, string> = {};
  let vehicleTypeId = "";
  let brandId = "";
  let listingId = "";
  let fixedListingId = "";

  const as = (name: string) => ({ Authorization: `Bearer ${tokens[name]}` });
  const makeOffer = (name: string, body: Record<string, unknown>) =>
    request(app)
      .post(`${api}/offers`)
      .set(as(name))
      .send({ listingId, ...body });
  const act = (
    name: string,
    id: string,
    action: "accept" | "decline" | "withdraw",
    body = {},
  ) =>
    request(app)
      .patch(`${api}/offers/${id}/${action}`)
      .set(as(name))
      .send(body);
  const counter = (name: string, id: string, amount: number) =>
    request(app)
      .post(`${api}/offers/${id}/counter`)
      .set(as(name))
      .send({ amount });

  beforeAll(async () => {
    await redisClient.connect();

    const hashed = await bcrypt.hash(password, 4);
    const users: [string, Role][] = [
      ["seller", Role.SELLER],
      ["buyer", Role.BUYER],
      ["buyer2", Role.BUYER],
      ["buyer3", Role.BUYER],
      ["outsider", Role.BUYER],
    ];

    for (const [name, role] of users) {
      const user = await prisma.user.create({
        data: {
          name: `Offer ${name}`,
          email: emailOf(name),
          password: hashed,
          role,
          emailVerified: true,
        },
      });
      userIds[name] = user.id;
    }

    const vehicleType = await prisma.vehicleType.create({
      data: { name: `Test type ${runId}`, slug: `test-type-${runId}` },
    });
    vehicleTypeId = vehicleType.id;
    const brand = await prisma.brand.create({
      data: { name: `Test brand ${runId}`, slug: `test-brand-${runId}` },
    });
    brandId = brand.id;

    const listing = (slug: string, isNegotiable: boolean) =>
      prisma.listing.create({
        data: {
          slug,
          title: `Test bike ${slug}`,
          sellerId: userIds.seller,
          vehicleTypeId,
          brandId,
          price: PRICE,
          year: 2024,
          status: "APPROVED",
          isNegotiable,
        },
      });
    listingId = (await listing(`offer-test-${runId}`, true)).id;
    fixedListingId = (await listing(`offer-fixed-${runId}`, false)).id;

    for (const [name] of users) {
      const res = await request(app)
        .post(`${api}/auth/login`)
        .send({ identifier: emailOf(name), password });
      expect(res.status).toBe(200);
      tokens[name] = res.body.data.accessToken;
    }
  });

  afterAll(async () => {
    // listings cascade to conversations, messages and offers
    await prisma.listing.deleteMany({
      where: { id: { in: [listingId, fixedListingId] } },
    });
    await prisma.user.deleteMany({
      where: { id: { in: Object.values(userIds) } },
    });
    await prisma.brand.deleteMany({ where: { id: brandId } });
    await prisma.vehicleType.deleteMany({ where: { id: vehicleTypeId } });
    await redisClient.del(Object.values(userIds).map(offerRateKey));
    await redisClient.quit();
    await prisma.$disconnect();
  });

  describe("amount and listing rules", () => {
    it("rejects an offer on your own listing", async () => {
      const res = await makeOffer("seller", { amount: 80000 });
      expect(res.status).toBe(400);
    });

    it("rejects offers on fixed-price listings", async () => {
      const res = await makeOffer("buyer", {
        listingId: fixedListingId,
        amount: 80000,
      });
      expect(res.status).toBe(400);
    });

    it("enforces the floor and the asking price", async () => {
      const floor = Math.ceil((PRICE * config.offer_min_percent) / 100);
      expect((await makeOffer("buyer", { amount: floor - 1 })).status).toBe(
        400,
      );
      expect((await makeOffer("buyer", { amount: PRICE + 1 })).status).toBe(
        400,
      );
    });

    it("validates the body", async () => {
      expect((await makeOffer("buyer", { amount: 70000.5 })).status).toBe(400);
      expect(
        (
          await request(app)
            .post(`${api}/offers`)
            .set(as("buyer"))
            .send({ amount: 70000 })
        ).status,
      ).toBe(400);
    });

    it("needs a signed-in user", async () => {
      expect(
        (
          await request(app)
            .post(`${api}/offers`)
            .send({ listingId, amount: 70000 })
        ).status,
      ).toBe(401);
    });

    it("a rejected offer never opens an empty chat", async () => {
      expect(await prisma.conversation.count({ where: { listingId } })).toBe(0);
    });
  });

  describe("negotiation: make → counter → counter → accept", () => {
    let firstId = "";
    let sellerCounterId = "";
    let buyerCounterId = "";

    it("makes an offer, opens the chat and schedules its expiry", async () => {
      vi.mocked(enqueueJob).mockClear();
      const res = await makeOffer("buyer", {
        amount: 70000,
        message: "Cash today",
      });

      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({
        status: "PENDING",
        amount: 70000,
        buyerId: userIds.buyer,
        sellerId: userIds.seller,
        proposedById: userIds.buyer,
        round: 1,
        isMine: true,
      });
      firstId = res.body.data.id;

      const hours =
        (new Date(res.body.data.expiresAt).getTime() - Date.now()) / 3_600_000;
      expect(hours).toBeGreaterThan(config.offer_expiry_hours - 1);
      expect(hours).toBeLessThanOrEqual(config.offer_expiry_hours);

      const conversation = await prisma.conversation.findFirstOrThrow({
        where: { listingId, buyerId: userIds.buyer },
      });
      expect(conversation.id).toBe(res.body.data.conversationId);
      expect(
        await prisma.message.count({
          where: { conversationId: conversation.id },
        }),
      ).toBeGreaterThan(0);

      expect(enqueueJob).toHaveBeenCalledWith(
        expect.any(String),
        "offer-expire",
        { offerId: firstId },
        expect.objectContaining({ jobId: `offer-expire-${firstId}` }),
      );
    });

    it("allows only one open offer per chat", async () => {
      const res = await makeOffer("buyer", { amount: 72000 });
      expect(res.status).toBe(409);
    });

    it("hides the offer from outsiders", async () => {
      expect(
        (await request(app).get(`${api}/offers/${firstId}`).set(as("outsider")))
          .status,
      ).toBe(404);
      expect((await act("outsider", firstId, "accept")).status).toBe(404);
    });

    it("the buyer cannot accept their own offer", async () => {
      const res = await act("buyer", firstId, "accept");
      expect(res.status).toBe(403);
    });

    it("the seller's counter must be above the offer and within the asking price", async () => {
      expect((await counter("seller", firstId, 65000)).status).toBe(400);
      expect((await counter("seller", firstId, PRICE + 5000)).status).toBe(400);
    });

    it("the seller counters", async () => {
      const res = await counter("seller", firstId, 90000);

      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({
        status: "PENDING",
        amount: 90000,
        proposedById: userIds.seller,
        parentOfferId: firstId,
        round: 2,
      });
      sellerCounterId = res.body.data.id;

      const original = await prisma.offer.findUniqueOrThrow({
        where: { id: firstId },
      });
      expect(original.status).toBe("COUNTERED");
    });

    it("the countered offer can no longer be answered", async () => {
      expect((await act("seller", firstId, "accept")).status).toBe(409);
    });

    it("the buyer's counter must go up, but stay below the seller's", async () => {
      expect((await counter("buyer", sellerCounterId, 68000)).status).toBe(400);
      expect((await counter("buyer", sellerCounterId, 95000)).status).toBe(400);

      const res = await counter("buyer", sellerCounterId, 80000);
      expect(res.status).toBe(201);
      expect(res.body.data.round).toBe(3);
      buyerCounterId = res.body.data.id;
    });

    it("lists the latest offer of each chain for both sides", async () => {
      const res = await request(app)
        .get(`${api}/offers?as=seller&listingId=${listingId}`)
        .set(as("seller"));

      expect(res.status).toBe(200);
      expect(res.body.meta).toMatchObject({ page: 1, total: 1 });
      expect(res.body.data[0].id).toBe(buyerCounterId);
    });

    it("the seller accepts", async () => {
      const res = await act("seller", buyerCounterId, "accept");

      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe("ACCEPTED");
      expect(res.body.data.respondedAt).not.toBeNull();
    });

    it("an accepted offer cannot be answered again or withdrawn", async () => {
      expect((await act("seller", buyerCounterId, "decline")).status).toBe(409);
      expect((await act("buyer", buyerCounterId, "withdraw")).status).toBe(409);
    });

    it("no new offers in that chat after an accept", async () => {
      expect((await makeOffer("buyer", { amount: 75000 })).status).toBe(409);
    });
  });

  describe("decline and withdraw", () => {
    it("the seller declines with a reason, then the buyer may offer again", async () => {
      const offered = await makeOffer("buyer2", { amount: 60000 });
      expect(offered.status).toBe(201);

      const declined = await act("seller", offered.body.data.id, "decline", {
        reason: "Too low for this one",
      });
      expect(declined.status).toBe(200);
      expect(declined.body.data).toMatchObject({
        status: "DECLINED",
        declineReason: "Too low for this one",
      });

      expect((await makeOffer("buyer2", { amount: 66000 })).status).toBe(201);
    });

    it("only the proposer can withdraw", async () => {
      const open = await prisma.offer.findFirstOrThrow({
        where: { buyerId: userIds.buyer2, status: "PENDING" },
      });

      expect((await act("seller", open.id, "withdraw")).status).toBe(403);

      const res = await act("buyer2", open.id, "withdraw");
      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe("WITHDRAWN");
    });
  });

  describe("expiry", () => {
    let offerId = "";

    it("an offer past its expiry can't be accepted, and the sweep expires it", async () => {
      const offered = await makeOffer("buyer3", { amount: 61000 });
      expect(offered.status).toBe(201);
      offerId = offered.body.data.id;

      await prisma.offer.update({
        where: { id: offerId },
        data: { expiresAt: new Date(Date.now() - 60_000) },
      });

      expect((await act("seller", offerId, "accept")).status).toBe(409);

      expect(await OfferService.expireDueOffers()).toBeGreaterThanOrEqual(1);
      const expired = await prisma.offer.findUniqueOrThrow({
        where: { id: offerId },
      });
      expect(expired.status).toBe("EXPIRED");
    });

    it("expiring twice is a no-op", async () => {
      await OfferService.expireOffer(offerId);
      const offer = await prisma.offer.findUniqueOrThrow({
        where: { id: offerId },
      });
      expect(offer.status).toBe("EXPIRED");
    });
  });
});
