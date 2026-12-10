import bcrypt from "bcrypt";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../src/app";
import { prisma } from "../src/app/lib/prisma";
import { redisClient } from "../src/app/lib/redis";
import { commentRateKey } from "../src/app/module/comment/comment.utils";
import { postRateKey } from "../src/app/module/post/post.utils";
import { Role } from "../src/generated/prisma/enums";

/*
 * End-to-end community flow over HTTP: posts (text and shoppable),
 * likes / saves / shares, a nested comment thread, blocking, moderation
 * and reports. Text-only posts, so Cloudinary is never called.
 * Runs only when DATABASE_URL_TEST is set (see vitest.config.ts).
 * Every row it creates is removed afterwards.
 */
const isIntegration = process.env.RIDEX_INTEGRATION === "true";

// notification emails are never queued from tests
vi.mock("../src/app/lib/queue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/app/lib/queue")>()),
  enqueueJob: vi.fn(async () => undefined),
}));

const runId = Date.now();
const TEST_DOMAIN = "post.ridex.test";
const password = "Ride@2026x";
const api = "/api/v1";

const emailOf = (name: string) => `${name}.${runId}@${TEST_DOMAIN}`;

describe.skipIf(!isIntegration)("community flow (integration)", () => {
  const tokens: Record<string, string> = {};
  const userIds: Record<string, string> = {};
  let vehicleTypeId = "";
  let brandId = "";
  let listingId = "";

  let questionId = "";
  let shoppableId = "";

  const as = (name: string) => ({ Authorization: `Bearer ${tokens[name]}` });

  const createPost = (name: string, body: Record<string, unknown>) =>
    request(app).post(`${api}/posts`).set(as(name)).send(body);

  const comment = (name: string, body: Record<string, unknown>) =>
    request(app).post(`${api}/comments`).set(as(name)).send(body);

  const getPost = (id: string, name?: string) => {
    const req = request(app).get(`${api}/posts/${id}`);
    return name ? req.set(as(name)) : req;
  };

  beforeAll(async () => {
    await redisClient.connect();

    const hashed = await bcrypt.hash(password, 4);
    const users: [string, Role][] = [
      ["seller", Role.SELLER],
      ["buyer", Role.BUYER],
      ["buyer2", Role.BUYER],
      ["moderator", Role.MODERATOR],
    ];

    for (const [name, role] of users) {
      const user = await prisma.user.create({
        data: {
          name: `Post ${name}`,
          email: emailOf(name),
          password: hashed,
          role,
          emailVerified: true,
        },
      });
      userIds[name] = user.id;
    }

    const vehicleType = await prisma.vehicleType.create({
      data: { name: `Post type ${runId}`, slug: `post-type-${runId}` },
    });
    vehicleTypeId = vehicleType.id;
    const brand = await prisma.brand.create({
      data: { name: `Post brand ${runId}`, slug: `post-brand-${runId}` },
    });
    brandId = brand.id;

    const listing = await prisma.listing.create({
      data: {
        slug: `post-test-${runId}`,
        title: `Post test bike ${runId}`,
        sellerId: userIds.seller,
        vehicleTypeId,
        brandId,
        price: 150000,
        year: 2024,
        status: "APPROVED",
      },
    });
    listingId = listing.id;

    for (const [name] of users) {
      const res = await request(app)
        .post(`${api}/auth/login`)
        .send({ identifier: emailOf(name), password });
      expect(res.status).toBe(200);
      tokens[name] = res.body.data.accessToken;
    }
  });

  afterAll(async () => {
    const ids = Object.values(userIds);
    // posts cascade to media, likes, saves, comments and their reports
    await prisma.post.deleteMany({ where: { authorId: { in: ids } } });
    await prisma.report.deleteMany({ where: { reporterId: { in: ids } } });
    await prisma.listing.deleteMany({ where: { id: listingId } });
    await prisma.userBlock.deleteMany({ where: { blockerId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await prisma.brand.deleteMany({ where: { id: brandId } });
    await prisma.vehicleType.deleteMany({ where: { id: vehicleTypeId } });
    await redisClient.del([
      ...ids.map(postRateKey),
      ...ids.map(commentRateKey),
      ...ids.map((id) => `report-rate:${id}`),
    ]);
    await redisClient.quit();
    await prisma.$disconnect();
  });

  describe("creating posts", () => {
    it("publishes a text post", async () => {
      const res = await createPost("buyer", {
        body: "  FZ or Gixxer for daily rides?  ",
      });
      expect(res.status).toBe(201);
      expect(res.body.data.body).toBe("FZ or Gixxer for daily rides?");
      expect(res.body.data.isMine).toBe(true);
      expect(res.body.data.canEdit).toBe(true);
      questionId = res.body.data.id;
    });

    it("rejects an empty post and guests", async () => {
      expect((await createPost("buyer", { body: "   " })).status).toBe(400);
      expect(
        (await request(app).post(`${api}/posts`).send({ body: "Hi" })).status,
      ).toBe(401);
    });

    it("links only your own live listing (shoppable post)", async () => {
      expect(
        (await createPost("buyer", { body: "Look", listingId })).status,
      ).toBe(400);

      const res = await createPost("seller", { listingId });
      expect(res.status).toBe(201);
      expect(res.body.data.listing.id).toBe(listingId);
      expect(res.body.data.listing.isAvailable).toBe(true);
      shoppableId = res.body.data.id;
    });

    it("rejects someone else's video upload", async () => {
      const res = await createPost("buyer", {
        video: { publicId: `ridex/posts/videos/${userIds.seller}/clip` },
      });
      expect(res.status).toBe(400);
    });

    it("signs direct video uploads into the user's own folder", async () => {
      const res = await request(app)
        .post(`${api}/posts/video-signature`)
        .set(as("buyer"));
      expect(res.status).toBe(200);
      expect(res.body.data.folder).toContain(`/posts/videos/${userIds.buyer}`);
      expect(res.body.data.signature).toBeTruthy();
    });
  });

  describe("feed", () => {
    it("pages with a cursor, newest first", async () => {
      const first = await request(app)
        .get(`${api}/posts`)
        .query({ authorId: userIds.seller, limit: 1 });
      expect(first.status).toBe(200);
      expect(first.body.data[0].id).toBe(shoppableId);

      const all = await request(app).get(`${api}/posts`).query({ limit: 30 });
      const ids = all.body.data.map((post: { id: string }) => post.id);
      expect(ids.indexOf(shoppableId)).toBeLessThan(ids.indexOf(questionId));

      const page = await request(app).get(`${api}/posts`).query({ limit: 1 });
      expect(page.body.meta.limit).toBe(1);
      expect(page.body.meta.hasMore).toBe(true);
      const next = await request(app)
        .get(`${api}/posts`)
        .query({ limit: 1, cursor: page.body.meta.nextCursor });
      expect(next.body.data[0].id).not.toBe(page.body.data[0].id);
    });
  });

  describe("likes, saves and shares", () => {
    it("likes once however often it is sent", async () => {
      const like = () =>
        request(app).put(`${api}/posts/${questionId}/like`).set(as("seller"));
      expect((await like()).body.data.likeCount).toBe(1);
      expect((await like()).body.data.likeCount).toBe(1);

      const post = await getPost(questionId, "seller");
      expect(post.body.data.isLiked).toBe(true);

      const likers = await request(app).get(`${api}/posts/${questionId}/likes`);
      expect(likers.body.data[0].id).toBe(userIds.seller);

      const unlike = () =>
        request(app)
          .delete(`${api}/posts/${questionId}/like`)
          .set(as("seller"));
      expect((await unlike()).body.data.likeCount).toBe(0);
      expect((await unlike()).body.data.likeCount).toBe(0);
    });

    it("saves and lists saved posts", async () => {
      await request(app)
        .put(`${api}/posts/${shoppableId}/save`)
        .set(as("buyer"));
      await request(app)
        .put(`${api}/posts/${shoppableId}/save`)
        .set(as("buyer"));

      const saved = await request(app)
        .get(`${api}/posts/saved`)
        .set(as("buyer"));
      expect(saved.body.data).toHaveLength(1);
      expect(saved.body.data[0].isSaved).toBe(true);
      expect(saved.body.data[0].saveCount).toBe(1);

      await request(app)
        .delete(`${api}/posts/${shoppableId}/save`)
        .set(as("buyer"));
      const after = await request(app)
        .get(`${api}/posts/saved`)
        .set(as("buyer"));
      expect(after.body.data).toHaveLength(0);
    });

    it("counts one share per person per day", async () => {
      const share = () =>
        request(app).post(`${api}/posts/${shoppableId}/share`).set(as("buyer"));
      expect((await share()).body.data.shareCount).toBe(1);
      expect((await share()).body.data.shareCount).toBe(1);
    });
  });

  describe("comments with nested replies", () => {
    let topId = "";
    let replyId = "";

    it("builds a thread under one root", async () => {
      const top = await comment("buyer2", {
        postId: questionId,
        body: "FZ for mileage",
      });
      expect(top.status).toBe(201);
      topId = top.body.data.id;

      const reply = await comment("buyer", {
        postId: questionId,
        parentId: topId,
        body: "Thanks!",
      });
      replyId = reply.body.data.id;
      expect(reply.body.data.rootId).toBe(topId);

      const deep = await comment("seller", {
        postId: questionId,
        parentId: replyId,
        body: "Agreed",
      });
      expect(deep.body.data.rootId).toBe(topId);
      expect(deep.body.data.parentId).toBe(replyId);
      expect(deep.body.data.replyTo.id).toBe(userIds.buyer);

      const post = await getPost(questionId);
      expect(post.body.data.commentCount).toBe(3);

      const replies = await request(app).get(
        `${api}/comments/${topId}/replies`,
      );
      expect(replies.body.data.map((c: { id: string }) => c.id)[0]).toBe(
        replyId,
      );
      expect(replies.body.data).toHaveLength(2);
    });

    it("rejects comments on another post's thread", async () => {
      const res = await comment("buyer", {
        postId: shoppableId,
        parentId: topId,
        body: "Wrong post",
      });
      expect(res.status).toBe(400);
    });

    it("likes a comment idempotently", async () => {
      const like = () =>
        request(app).put(`${api}/comments/${topId}/like`).set(as("buyer"));
      await like();
      expect((await like()).body.data.likeCount).toBe(1);
    });

    it("edits only your own comment", async () => {
      expect(
        (
          await request(app)
            .patch(`${api}/comments/${topId}`)
            .set(as("buyer"))
            .send({ body: "Hacked" })
        ).status,
      ).toBe(404);
      const res = await request(app)
        .patch(`${api}/comments/${topId}`)
        .set(as("buyer2"))
        .send({ body: "FZ for mileage, definitely" });
      expect(res.status).toBe(200);
      expect(res.body.data.editedAt).toBeTruthy();
    });

    it("a deleted comment with replies stays as a placeholder", async () => {
      const res = await request(app)
        .delete(`${api}/comments/${topId}`)
        .set(as("buyer2"));
      expect(res.body.data.softDeleted).toBe(true);

      const list = await request(app)
        .get(`${api}/comments`)
        .query({ postId: questionId });
      const top = list.body.data.find((c: { id: string }) => c.id === topId);
      expect(top.status).toBe("DELETED");
      expect(top.body).toBe("");
      expect(top.author).toBeNull();

      expect((await getPost(questionId)).body.data.commentCount).toBe(2);
    });
  });

  describe("blocking", () => {
    it("hides posts both ways and stops interaction", async () => {
      await prisma.userBlock.create({
        data: { blockerId: userIds.buyer, blockedId: userIds.buyer2 },
      });

      expect((await getPost(questionId, "buyer2")).status).toBe(404);
      expect(
        (
          await request(app)
            .put(`${api}/posts/${questionId}/like`)
            .set(as("buyer2"))
        ).status,
      ).toBe(404);

      const feed = await request(app)
        .get(`${api}/posts`)
        .set(as("buyer2"))
        .query({ authorId: userIds.buyer });
      expect(feed.body.data).toHaveLength(0);

      await prisma.userBlock.deleteMany({
        where: { blockerId: userIds.buyer },
      });
    });
  });

  describe("moderation and reports", () => {
    it("only moderators remove posts, with a reason", async () => {
      expect(
        (
          await request(app)
            .patch(`${api}/posts/${questionId}/admin/remove`)
            .set(as("seller"))
            .send({ reason: "Spam" })
        ).status,
      ).toBe(403);

      const res = await request(app)
        .patch(`${api}/posts/${questionId}/admin/remove`)
        .set(as("moderator"))
        .send({ reason: "Off-topic spam" });
      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe("REMOVED");
    });

    it("a removed post is hidden from others, visible to its author", async () => {
      expect((await getPost(questionId)).status).toBe(404);
      const own = await getPost(questionId, "buyer");
      expect(own.body.data.removedReason).toBe("Off-topic spam");
      expect(own.body.data.canEdit).toBe(false);

      expect(
        (
          await request(app)
            .put(`${api}/posts/${questionId}/like`)
            .set(as("buyer"))
        ).status,
      ).toBe(409);
    });

    it("restores a removed post", async () => {
      const res = await request(app)
        .patch(`${api}/posts/${questionId}/admin/restore`)
        .set(as("moderator"));
      expect(res.body.data.status).toBe("PUBLISHED");
      expect((await getPost(questionId)).status).toBe(200);
    });

    it("lists posts for moderators", async () => {
      const res = await request(app)
        .get(`${api}/posts/admin`)
        .set(as("moderator"))
        .query({ authorId: userIds.buyer });
      expect(res.status).toBe(200);
      expect(res.body.meta.total).toBe(1);
    });

    it("resolving a post report removes the post", async () => {
      expect(
        (
          await request(app)
            .post(`${api}/reports`)
            .set(as("seller"))
            .send({ targetType: "POST", targetId: shoppableId, reason: "SPAM" })
        ).status,
      ).toBe(400);

      const report = await request(app)
        .post(`${api}/reports`)
        .set(as("buyer"))
        .send({ targetType: "POST", targetId: shoppableId, reason: "SPAM" });
      expect(report.status).toBe(201);

      const resolved = await request(app)
        .patch(`${api}/reports/${report.body.data.id}`)
        .set(as("moderator"))
        .send({
          status: "RESOLVED",
          action: "REMOVE_POST",
          resolutionNote: "Spam listing promotion",
        });
      expect(resolved.status).toBe(200);

      const post = await prisma.post.findUniqueOrThrow({
        where: { id: shoppableId },
      });
      expect(post.status).toBe("REMOVED");
      expect(post.removedReason).toBe("Spam listing promotion");
    });
  });

  describe("deleting", () => {
    it("only the author deletes; then it is gone", async () => {
      expect(
        (
          await request(app)
            .delete(`${api}/posts/${questionId}`)
            .set(as("seller"))
        ).status,
      ).toBe(404);

      const res = await request(app)
        .delete(`${api}/posts/${questionId}`)
        .set(as("buyer"));
      expect(res.status).toBe(200);
      expect((await getPost(questionId, "buyer")).status).toBe(404);
      expect(
        await prisma.postComment.count({ where: { postId: questionId } }),
      ).toBe(0);
    });
  });
});
