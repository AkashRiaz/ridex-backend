# Changelog

## [0.19.0] — Phase 3 · Part 1a: community posts and comments (2026-12-10)

### Added
- **Models** (migration `community_posts`, additive only): `Post`, `PostMedia`, `PostLike`, `PostSave`, `PostComment` and `PostCommentLike`, plus the enums `PostStatus`, `PostMediaType` and `CommentStatus`.
  - `ReportTargetType` gains POST and COMMENT, and reports have typed `postId` / `commentId` columns.
  - New notification category COMMUNITY (in-app on, email off) with POST_COMMENTED, COMMENT_REPLIED, POST_REMOVED and COMMENT_REMOVED.
- **`post` module** (`/api/v1/posts`). Buyers, sellers, dealers, dealer staff and inspectors can post:
  - **Content:** text (up to 3000 characters) with up to 10 photos or one video.
  - **Shoppable posts:** a post can link one of the author's own live listings; dealer staff can link the dealer's listings. If the listing is later sold, it stays on the post with `isAvailable: false`.
  - **Videos:**
    - The browser uploads straight to Cloudinary using `POST /posts/video-signature`. The signed folder is per user.
    - The API then reads the real format, size (at most 100 MB) and length (at most 3 minutes) from Cloudinary. A video whose length can't be read is rejected.
  - **Feed:** `GET /posts`, newest first, with cursor paging and `authorId` / `listingId` filters. It hides removed posts, blocked or deleted authors, and anyone the viewer blocked or who blocked the viewer.
  - **Lists:** `GET /posts/me` includes removed posts with the reason. `GET /posts/saved` is newest save first. `GET /posts/:id/likes` lists who liked a post.
  - **Interactions:** like and save are idempotent `PUT` / `DELETE`. Share counts once per person (or per IP for guests) per post per day.
  - **Editing and deleting:**
    - The author can edit text and the linked listing, and add or remove photos.
    - The author deletes their own post; admins can delete any post (audited).
    - Cloudinary files are deleted after the database commit.
  - **Rate limit:** 10 posts per hour.
- **`comment` module** (`/api/v1/comments`):
  - **Threads:** comments support nested replies. Every reply stores its parent and its thread's top-level comment, so a thread loads in one query at any depth and replies show "replying to".
  - **Lists:** top-level comments newest first; replies oldest first.
  - **Comment actions:** edit, like, and delete. A comment that has replies is kept as a "deleted" placeholder instead of being removed.
  - **Limits:** you can't reply to a deleted or removed comment, or to someone on either side of a block. 30 comments per 10 minutes.
- **Moderation:**
  - Moderators and admins can remove and restore posts and comments with a reason. Each change is audited and the author is notified.
  - `GET /posts/admin` lists posts with status counts and report counts.
- **Reports:**
  - Posts and comments can be reported.
  - New resolve actions: REMOVE_POST and REMOVE_COMMENT.
  - BLOCK_USER also works on the author of a reported post or comment.
  - The report queue includes the post or comment with its author.
- **Notifications:**
  - The post author is told about new comments.
  - The person replied to is told about the reply, once, even if they also wrote the post.
  - Authors are told when their post or comment is removed.
- **Helpers:**
  - `helper/cursorPagination.ts`: opaque `(createdAt, id)` cursors, `{ limit, nextCursor, hasMore }`.
  - `signDirectUpload` and `getCloudinaryVideo` in `uploadToCloudinary.ts`.
  - Image uploads now also return width and height.
  - `UserBlockService.getBlockedUserIds`.
- **Demo seed:** `seedDemoCommunity` adds five posts:
  - a question with a nested reply thread
  - two shoppable posts (seller and dealer) with photos
  - a ride post with a video (Cloudinary's public sample clip; skipped if it can't be fetched)
  - one removed post for the moderation page

  Likes and saves are seeded, and counters are recalculated from the rows.

### Tests
- `tests/post.rules.test.ts`: content, video and shoppable rules, access rules, validation, and the cursor helpers.
- `tests/comment.rules.test.ts`: threads, placeholders, permissions and validation.
- `tests/post.flow.test.ts`: integration over HTTP, covering posts, likes, saves, shares, a nested thread, blocking, moderation and post reports. It skips unless `DATABASE_URL_TEST` is set.

### Docs
- Postman: new "Posts" (18 requests) and "Comments" (10 requests) folders, and the report descriptions now list POST / COMMENT targets and the new actions.

## [0.18.1] — Phase 2 review (2026-12-10)

### Fixed
- **Forged webhooks:** a webhook with a bad signature no longer reserves its event ID. Before, a forged event sent first made the gateway's real, signed event with the same ID count as a duplicate, so the payment waited for the hourly reconcile job.
- `?range=constructor` (and other built-in object names) on the dashboard returned a 500 error; unknown ranges now fall back to the default.
- `/payments/callback/constructor` and `/payments/webhooks/constructor` matched a built-in object instead of a gateway. They now return 404 (webhook) or the "failed" result page (callback).

### Changed
- Payment service functions renamed to match their controllers (§A3): `handleCallback` → `paymentCallback`, `handleWebhook` → `paymentWebhook`.

### Tests
- `tests/offer.flow.test.ts` (integration, over HTTP): amount and listing rules, make → counter → counter → accept, one open offer per chat, outsiders, wrong side, decline with a reason, withdraw, expiry and the expiry sweep.
- `tests/payment.flow.test.ts` (integration, mock gateway): quote, server-priced invoice with a coupon, idempotent checkout, forged / signed / repeated webhooks, subscription and coupon redemption after payment, amount mismatch flagged for review, refund permissions and refund effects.
- Both skip unless `DATABASE_URL_TEST` is set, like `auth.flow.test.ts`.

### Docs
- Postman: added `GET /payments/bkash/callback` and the SSLCommerz form `POST /payments/callback/:gateway`.
- Postman: dates in example bodies (lead follow-ups, coupon end, scheduled post, blocked date) are now relative to the run time (`{{inTwoDays}}`, `{{inThreeDays}}`, `{{inThirtyDays}}`, `{{inTwoWeeksDate}}`), so the requests don't go stale. Every example body passes its route's zod schema.

## [0.18.0] — Phase 2 · Part 7a: CMS, blog and sitemap data (2026-12-04)

### Added
- **Models** (migration `cms_blog`): `Banner`, `HomeSection`, `CmsPage`, `BlogCategory` and `BlogPost`, plus the enums `BannerPlacement`, `HomeSectionType` and `ContentStatus`. Page and post bodies are Markdown. Pages and posts have SEO fields: `metaTitle`, `metaDescription`, `ogImageUrl`, `noIndex`.
- **`cms` module** (`/api/v1/cms`, managed by super admins and admins):
  - **Banners:** an image with an optional mobile crop, title, subtitle and an optional button. The button link must be a site path or an `https://` URL.
    - Placement is the top slider or the middle of the homepage, and a banner can be scheduled.
    - Admins can reorder banners. Replaced images are deleted from Cloudinary.
  - **Home sections:** either hand-picked listings in a set order, or a saved search filter that runs when the page loads. Only live listings are shown, and each section shows 4–12.
    - A saved filter is checked when it's saved: unknown keys are rejected, and unknown brands or vehicle types return a 400 instead of creating an empty section.
    - The admin view includes a preview of the listings the section would show.
  - **Pages:** draft or published, an optional footer link, SEO fields, and a slug generated from the title. A duplicate slug returns 409.
  - **`GET /cms/home` (public):** live banners and sections, cached in Redis for `HOME_CACHE_SECONDS` and cleared on every banner or section change. A section that fails is skipped, so it never breaks the homepage.
- **`blog` module** (`/api/v1/blog`):
  - **Posts:**
    - A cover image, a category, tags (lowercased and de-duplicated), draft or published, featured, and SEO fields.
    - Reading time is computed from the body, and an empty excerpt is filled in from the body.
    - A future publish date schedules the post.
  - **Public list:** search plus category, tag and featured filters. The post page counts one view per reader per 24 hours and shows up to 3 related posts; admins can preview drafts and scheduled posts.
  - **Admin list:** filters for draft, published and scheduled.
  - **Categories:** each shows its number of public posts. Deleting a category that still has posts returns 409.
- **`seo` module** (`/api/v1/seo`): sitemap counts and entries (5,000 per page) covering live listings, active dealers, public posts and published pages that aren't marked noIndex.
- **Admin changes** to banners, sections, pages, posts and categories are written to the audit log. Publishing is logged as `PUBLISH`.
- **Demo seed `seedDemoContent`:**
  - 6 pages (About, Safety tips, FAQ, Contact, Terms, Privacy).
  - 3 blog categories and 4 posts, one of them scheduled.
  - 3 generated banner images, and 2 home sections: one hand-picked, one saved filter.
  - It's idempotent and never overwrites admin edits.
- **Postman:** CMS, Blog and SEO folders.
- **Tests:** `tests/cms.rules.test.ts` covers link safety, schedules, validation, markdown helpers, publish rules and sitemap paging.

### Changed
- **`seedData/sampleDocument.ts`:** the PNG encoder is now exported as `encodeRgbPng`, so the new banner generator can use it. The sample document output is unchanged.

## [0.17.0] — Phase 2 · Part 6a: analytics (2026-12-04)

### Added
- **`ListingDailyStat` model** (`listing_daily_stats`, migration `analytics_listing_daily_stats`): one row per listing per local day (`TIMEZONE`) with `views`, `saves`, `chats`, `offers` and `testRides`. It stores counts only, never viewer identities. Sales come from `listings.soldAt`.
- **Engagement events:**
  - New events `listing.viewed`, `wishlist.added` and `conversation.started`.
  - `listing.viewed` fires on the same rule as `viewsCount` (once per viewer per 24h, never for the owner).
  - `events/analyticsHandlers.ts` adds 1 per event with one atomic upsert, including for the existing `offer.created` and `testRide.requested`.
- **`analytics` module** (`/api/v1/analytics`). Every endpoint takes `?range=7d|30d|90d|12m`; `12m` returns monthly buckets.
  - `GET /me/overview`: totals with change vs the previous period, conversion rates, a funnel (Views → Saves → Chats → Offers / test rides → Sold), a series, lifetime views and the top 5 listings. For sellers, dealers and dealer managers.
  - `GET /me/listings`: a per-listing table, searchable, filterable by status, sortable (views, saves, chats, offers, test rides, chat rate, …) and paginated.
  - `GET /listings/:listingId`: one listing's funnel, series, lifetime counts and the seller's average per listing. Open to the owner, the dealer's managers and admins; anyone else gets 403.
  - `GET /platform/overview` (admins):
    - users by role group, active users
    - listings submitted, approved, sold and expired, sell-through rate, median days to sell, by vehicle type and division
    - platform-wide engagement
  - `GET /platform/revenue` (admins): collected, refunded and net, paying users and ARPPU, split by purpose, gateway and plan, plus a series.
  - `GET /platform/brands` (admins): brands ranked by supply (live, new, sold, median price) and demand (views, saves, chats), paginated.
- **`npm run analytics:backfill`:** rebuilds saves, chats, opening offers and test rides from existing rows. Safe to run again, because counts only go up. Views can't be backfilled and are tracked from deploy.
- **Demo seed `seedDemoListingStats`:** 90 days of deterministic view history for the demo seller's and dealer's listings, then the backfill.
- **Postman:** Analytics folder.
- **Tests (`tests/analytics.rules.test.ts`):** ranges and monthly buckets, series filling, funnel and rates, sort whitelist, listing access rule, event handlers.

### Changed
- `withCache`, `dailyCounts`, `utcTimestamp` and `localDay` moved from `dashboard.service.ts` to `helper/statsQuery.ts`, which the dashboard and analytics both use. Dashboard behaviour is unchanged. `dailyCounts` also takes an optional month bucket and upper bound.

## [0.16.0] — Phase 2 · Part 5a: plans, subscriptions, boosts, payments, coupons and referrals (2026-11-29)

### Added
- **Buying anything takes two steps:**
  1. `POST /invoices` prices the purchase on the server and reserves the coupon.
  2. `POST /payments/checkout` sends the customer to the gateway.

  The client never sends an amount.
- **`plan` module** (`/api/v1/plans`): admins configure the Free, Pro and Dealer plans.
  - Each plan has an audience (SELLER or DEALER), a monthly and a yearly price, an active-listing limit, monthly Featured and Top-of-search credits, a staff limit for dealers, perks and a sort order.
  - One default plan per audience. A default plan must be free and has no credits; making a plan the default demotes the old one.
  - A plan someone bought can't be deleted (409); deactivate it instead.
  - Public `GET /` and `GET /:id` return active plans with `yearlySavingPercent`. Admins get `GET /admin` plus create, edit and delete.
- **`subscription` module** (`/api/v1/subscriptions`). Billing is prepaid with no auto-debit.
  - Buying a plan does one of four things:
    - **new:** starts now
    - **renewal** (same plan): adds a period after the current end; the billing cycle may change
    - **upgrade** (pricier, compared month for month): starts now; the unused time of the old plan appears as a `PRORATION_CREDIT` line
    - **downgrade:** a SCHEDULED subscription that starts when the current one ends
  - Nothing can be bought while a downgrade is waiting to start.
  - `GET /me` returns the plan in effect, active listings against the limit, staff seats, credits and anything scheduled. Dealer staff see their dealer's plan.
  - `GET /me/history`. `POST /me/cancel` and `/me/resume` turn the renewal reminder off and on; the plan keeps running to its end either way.
  - **Admin:**
    - `GET /`, `GET /:id`
    - `POST /admin/grant` gives a free period. The same plan extends the current period; another plan replaces it now.
    - `PATCH /:id/admin/cancel` ends a subscription now. A downgrade waiting behind it starts at once.
  - **Credits** refill on the same day every month, yearly plans included. Unused credits don't roll over.
  - **Fallback:** without a paid plan a user is on the default plan of their audience. If no plans exist yet, built-in fallback limits apply (Free: 3 listings; Dealer Starter: 10 listings and 2 staff).
- **`boost` module** (`/api/v1/boosts`):
  - **FEATURED** listings come first in the homepage featured row, shuffled each cache window, and get an `isFeatured` badge on cards.
  - **TOP_SEARCH** listings fill up to `SPONSORED_SEARCH_SLOTS` (default 3) random slots that match the search, returned in `meta.sponsored` on page 1 of `GET /search/listings`. Organic order and pagination don't change.
  - Boosts can only be bought for live listings. A new boost of a type that is already running is queued after it (at most `BOOST_MAX_DAYS_AHEAD` days ahead), so paid time never overlaps.
  - `Listing.featuredUntil` and `topSearchUntil` store the end of each boost run. Search and the homepage compare them with the current time, so a boost ends on time even if the cron runs late.
  - **Packages:** public `GET /packages`; admins get `GET /packages/admin` plus create, edit and delete.
  - **Sellers:**
    - `POST /apply-credit` spends one plan credit on a `BOOST_CREDIT_DAYS` boost.
    - `GET /me` lists their boosts.
    - `GET /listing/:listingId` returns the current boost windows and the listing's boost history.
    - Dealer managers can do the same for the dealer's listings.
  - **Admin:** `GET /` (moderators too), with a `needsReview` filter. `PATCH /:id/admin/cancel` ends a boost and moves queued boosts of the same type earlier by its unused time.
  - If the listing is no longer live when the payment lands, the boost still runs and is flagged `needsReview` so an admin can decide on a refund.
- **`invoice` module** (`/api/v1/invoices`):
  - Invoice numbers are sequential (`INV-2026-000123`), drawn with `nextval()` before the insert.
  - **Totals:** a negative line for a proration credit, then the coupon discount, then `VAT_PERCENT` on what remains.
  - The coupon code and billing details are copied onto the invoice, so later edits don't change it.
  - An unpaid invoice expires after `INVOICE_EXPIRY_HOURS`, which also releases its coupon. A user can hold at most `INVOICE_MAX_OPEN` unpaid invoices.
  - A new checkout for the same thing replaces the older unpaid invoice. The API refuses (409) while that invoice's payment may still be going through.
  - **Endpoints:**
    - `POST /` creates an invoice; `GET /me` lists your own.
    - `POST /quote` takes the same body (coupon optional) and returns the price and what the purchase does, without reserving anything. The checkout dialog uses it.
    - `GET /:id` returns items, payments and the issuer.
    - `POST /:id/cancel` cancels an unpaid invoice.
    - Admins get `GET /`, with `meta.paidTotal`.
  - Dealer managers can buy boosts for the dealer and see the dealer's boost invoices, but not its plan invoices.
- **`payment` module** (`/api/v1/payments`), with one adapter per gateway in `module/payment/adapters/`. Each adapter implements `createCheckout`, `parseCallback`, `verifyPayment`, `parseWebhook` and `refund`.
  - **bKash:** tokenized checkout ported from the reference, with the token cache in `lib/bkash.ts`. A callback executes the payment; a repeated callback falls back to a status query. Refunds go through the refund API.
  - **SSLCommerz:** cards, mobile wallets and internet banking (`lib/sslcommerz.ts`).
    - Checkout is a hosted session. The page can be narrowed to the chosen method.
    - The customer's return POST is checked with the validation API.
    - The IPN webhook is checked with the `verify_sign` / `verify_key` md5 signature.
    - A transaction query is used for reconciling, and refunds use the refund API.
  - **MOCK:** a test gateway for development and tests that keeps its state in Redis. The frontend page `/payment/mock` calls `POST /mock/:paymentId/complete`. It is never enabled when `NODE_ENV=production`.
  - **INTERNAL:** an invoice with nothing to pay (for example a 100% coupon) completes at once without a gateway.
  - **Callbacks** (`GET|POST /callback/:gateway`) never trust the URL parameters. The API verifies with the gateway server to server, then redirects to `FRONTEND_URL/payment/success|failed|cancel|pending`.
  - **Webhooks** (`POST /webhooks/:gateway`): the signature is checked, each `(gateway, eventId)` is stored once in `PaymentWebhookEvent` (a repeat returns `duplicate: true`), and the payment is verified like a callback. A failed event gets a non-2xx response so the gateway retries.
  - **Idempotency:**
    - **Checkout key:** an `Idempotency-Key` header (unique per account) returns the same checkout for a retry, and a 422 when the same key is sent with a different body. A short Redis lock stops two concurrent clicks.
    - **Resuming:** an unfinished checkout on the same gateway and method is resumed rather than opening a second one.
    - **Completion** runs under a per-invoice lock and re-checks the state, so a repeated callback, webhook or sweep changes nothing.
  - **Money that can't be applied:** a duplicate payment, an amount that doesn't match, or an invoice cancelled before the money arrived.
    - The payment is still marked COMPLETED (the gateway took the money) and flagged `needsReview`; `failureReason` holds the reason.
    - Admins are notified (`PAYMENT_NEEDS_REVIEW`).
  - **Refunds:** `POST /:id/refund` is for SUPER_ADMIN. It is a full refund through the gateway, inside a per-payment lock. With `revokeBenefits`, the default, it also undoes what the invoice did, using the record saved in `Invoice.fulfilment`:
    - a renewal loses the period it added
    - a new plan or upgrade is cancelled, and a refunded upgrade restores the plan it replaced for its remaining time
    - a boost is cancelled
  - **Other endpoints:**
    - `GET /gateways` (public): enabled gateways and their methods
    - `GET /my-payments`
    - `GET /all-payments` (admin): with `meta.collectedTotal` and a `needsReview` filter
    - `GET /:id`
  - Zero-amount INTERNAL payments are left out of "my payments".
- **`coupon` module** (`/api/v1/coupons`):
  - **Discounts:** PERCENT (optionally capped by `maxDiscount`) or FIXED, never more than the amount.
  - **Rules:** applies to ALL, SUBSCRIPTION or BOOST, optionally to certain plans only, with start and end dates, a minimum amount, a total use limit and a per-user limit.
  - **Reservation:** a coupon is reserved when the invoice is created (under a per-coupon lock), redeemed when it's paid, and released when the invoice is cancelled or expires.
  - Personal coupons from referrals respond like unknown codes to everyone else.
  - `POST /validate` takes the same body as `POST /invoices` plus `couponCode` and returns the full quote without reserving anything.
  - **Admin:** list, get (with stats), uses, create, edit and delete. The code and discount type can't be changed, referral coupons can't be edited, and a used coupon can't be deleted.
- **`referral` module** (`/api/v1/referrals`):
  - Every user gets a referral code (`User.referralCode`) the first time they open `GET /me`. That endpoint also returns the share link `/register?ref=CODE`, counts, reward coupons, and the people referred (names shortened).
  - `POST /auth/register` accepts an optional `referralCode`. An unknown code, the user's own code or an inactive referrer is ignored and never blocks sign-up. A valid code gives the new user a personal welcome coupon (`REFERRAL_WELCOME_PERCENT`).
  - The new user's first paid payment gives the referrer a personal FIXED coupon (`REFERRAL_REWARD_AMOUNT`, valid `REFERRAL_COUPON_DAYS`).
  - A referrer earns at most `REFERRAL_MAX_REWARDS_PER_MONTH` rewards per 30 days. Referrals over the cap are marked QUALIFIED but not rewarded.
  - **Admin:** `GET /` and `PATCH /:id/admin/reject`, which also switches off the unused welcome coupon.
- **Plan limits now apply:**
  - Submitting or renewing a listing checks the plan's active-listing limit (PENDING + APPROVED) under a per-seller lock, and returns 409 with an upgrade hint when the limit is reached. Listings already over the limit stay live.
  - Dealer staff seats come from `plan.maxDealerStaff`, falling back to `DEALER_MAX_STAFF`.
- **Cards and detail:** `isFeatured` on listing cards and the listing detail, and `isSponsored` on the sponsored slots.
- **Events and notifications:**
  - New `BILLING` category: in-app is always on; email can be turned off.
  - **Events:**
    - `payment.completed`, `payment.failed`, `payment.refunded`, `payment.needsReview`
    - `subscription.activated`, `.expiring`, `.expired`, `.cancelled`
    - `boost.activated`, `.expiring`, `.expired`, `.cancelled`
    - `referral.rewarded`
  - A cancelled checkout sends no message.
  - **Receipt email:** the `invoice-paid` job on the notification-email queue sends `invoice-paid.ejs` to the verified billing email, whatever the notification settings.
- **Hourly cron `sweepBilling` (:45):**
  - expires plans and starts downgrades waiting behind them
  - refills credits and sends renewal reminders (`SUBSCRIPTION_REMINDER_DAYS`)
  - expires boosts and sends "ends tomorrow" notices
  - cancels expired invoices
  - **Reconciles payments:** a PROCESSING payment older than `PAYMENT_PENDING_TIMEOUT_MINUTES` is checked with the gateway; it is FAILED after 24h, or after 15 minutes if the checkout never reached the gateway.
- **Dashboard:**
  - The seller and dealer overview gets a `plan` block: plan, limit used, credits and running boosts.
  - The admin overview gets a `billing` block: collected and refunded amounts, change against the previous period, active subscriptions by plan, boosts sold, payments needing review and unpaid invoices.
- **Migration:** `billing_plans_payments` (additive only). It adds:
  - **Tables:** `plans`, `subscriptions`, `boost_packages`, `listing_boosts`, `invoices`, `invoice_items`, `payments`, `payment_webhook_events`, `coupons`, `coupon_redemptions`, `referrals`
  - **Columns:** `Listing.featuredUntil` / `topSearchUntil`, `User.referralCode`
  - **Enums:** the new billing enums, the `REFUND` audit action, the `BILLING` category and 11 notification types
- **Seed:**
  - **On every boot:** the default catalog is created only while the tables are empty, so admin edits are kept.
    - Plans: Free (3 listings), Pro (৳499 a month / ৳4,990 a year, 15 listings, 2 + 2 credits), Dealer Starter (10 listings, 2 staff) and Dealer (৳2,499 / ৳24,990, 200 listings, 10 staff, 10 + 10 credits)
    - Four boost packages: Featured or Top of search, 7 or 15 days
  - **`npm run seed`** adds:
    - the coupon `WELCOME10`
    - a Pro monthly subscription for the seller (paid with WELCOME10) and a Dealer yearly subscription for the dealer
    - three paid MOCK invoices
    - a paid Featured boost and a Top-of-search boost bought with a credit
    - referral codes `SELLER01` and `DEALER01`, with one rewarded and one pending referral
- **Postman:** Plans (6), Subscriptions (8), Boosts (10), Invoices (7), Payments (10, including a signed mock webhook and an idempotent retry), Coupons (7) and Referrals (3), plus 13 variables.
- **Tests:**
  - `payment.rules`: totals, invoice numbers, the completion decision, idempotency keys, gateway status mapping, SSLCommerz and mock signatures, validation
  - `subscription.rules`: month maths, plan changes, proration, purchased periods, the listing limit, reminders, plan rules
  - `boost.rules`: windows, eligibility, unused time, featured merge
  - `coupon.rules`: discounts, every eligibility rule, validation
  - `referral.rules`: codes, attach, reward decision, register schema
- **Env:**
  - Billing: `VAT_PERCENT`, `INVOICE_EXPIRY_HOURS`, `INVOICE_MAX_OPEN`, `BOOST_CREDIT_DAYS`, `BOOST_MAX_DAYS_AHEAD`, `SPONSORED_SEARCH_SLOTS`, `SUBSCRIPTION_REMINDER_DAYS`
  - Referrals: `REFERRAL_REWARD_AMOUNT`, `REFERRAL_WELCOME_PERCENT`, `REFERRAL_COUPON_DAYS`, `REFERRAL_MAX_REWARDS_PER_MONTH`
  - Gateways: `PAYMENT_GATEWAYS` (default `mock`), `PAYMENT_PENDING_TIMEOUT_MINUTES`, `BKASH_*`, `SSLCOMMERZ_STORE_ID`, `SSLCOMMERZ_STORE_PASSWORD`, `SSLCOMMERZ_IS_LIVE`, `MOCK_PAYMENT_WEBHOOK_SECRET`
- **No new packages:** gateways are called with `fetch` and signatures use `node:crypto`.

### Changed
- `app.ts`:
  - `express.json` and `urlencoded` keep `req.rawBody` for webhook signatures.
  - `/api/v1/payments/callback/*` and `/webhooks/*` bypass the CORS whitelist (no CORS headers, not rejected), because SSLCommerz posts its return form from its own origin.
- `GET /search/home`: paid FEATURED listings fill the featured row first, then the organic ranking.
- The demo dealer's staff limit now comes from its plan.

### Fixed
- `parseBkashPaymentDate` (copied from the reference) only fixed the milliseconds. V8 can't parse the ` GMT+0600` suffix either, so every bKash `paidAt` fell back to the current time. The suffix is now turned into `+06:00`.

## [0.15.0] — Phase 2 · Part 4a: dealer storefronts and lead CRM (2026-11-24)

### Added
- **`dealer` module** (`/api/v1/dealers`): one storefront per DEALER user (`Dealer` model). Listings stay owned by the dealer (`Listing.sellerId`), and the storefront's rating and "verified dealer" badge come from the owner's account.
  - **Public:**
    - `GET /` lists storefronts. Filters: search, division, district, `verified=true`. Sort: followers, rating, name or newest.
    - `GET /:slug` returns the storefront: profile, opening hours with `isOpenNow`, rating, badges, stats, and `isFollowing` / `isOwnTeam` for the viewer.
    - `GET /:slug/listings` returns live listings only, with filters, sorting and brand chips (`meta.brands`).
    - `GET /:slug/reviews` returns the owner's seller reviews with the rating summary.
    - A storefront is public while an admin hasn't suspended it and the owner is ACTIVE. The dealer's own team and platform staff can still preview it (`isPublic: false`).
  - **Followers:** `POST` / `DELETE /:slug/follow` are idempotent, and the owner and their staff can't follow (400). `GET /me/following` lists the dealers a user follows. `GET /me/followers` (dealer, manager) shows names and districts only.
  - **Storefront settings:**
    - `POST /me` creates the storefront and `PATCH /me` edits it (dealer only, multipart `data` + `logo` / `cover`). `GET /me` works for the dealer and their staff.
    - The slug is generated from the business name and can be changed. Reserved words and the app name are refused, and an old link stops working after a change.
    - Opening hours: one row per open day in local `TIMEZONE` time. The location must be a valid district.
  - **Staff accounts** (`DealerStaff`, roles `MANAGER` | `SALES`):
    - `GET /me/staff` for the dealer and managers. `POST`, `PATCH /:id` and `DELETE /:id` for the dealer only.
    - Adding staff creates a `DEALER_STAFF` user with a temporary password (`dealer-staff-invite.ejs`). They must change it at first login.
    - At most `DEALER_MAX_STAFF` accounts (default 10), checked under an advisory lock.
    - Deactivating a member sets the account INACTIVE, revokes its refresh tokens and unassigns its open leads. Removing a member also soft-deletes the account and frees the seat.
  - **Inventory:** `GET /me/inventory` lists all the dealer's listings by status, with open leads per listing. Sales staff get it read-only.
  - **CSV bulk upload** (dealer and managers):
    - `GET /me/imports/template?vehicleTypeId=` downloads a header-only CSV: fixed listing columns, then one `spec.<key>` column per attribute of that vehicle type.
    - `GET /me/imports/columns` returns the column guide for the upload page.
    - `POST /me/imports` takes a `.csv` file (max 1 MB and `INVENTORY_IMPORT_MAX_ROWS` rows, default 500). It checks every row and saves a **VALIDATED** preview with errors per row; nothing is created yet. Unknown, missing or repeated columns get a 400.
    - Row rules: brand and model match by name or slug, prices may include commas or "৳", yes/no fields accept the common spellings, and option labels map to option values.
    - An empty district falls back to the storefront's. Required specs may be missing: drafts are checked on submit, like the wizard.
    - `imageUrls` takes up to 10 `https` links. Cloudinary fetches them (`uploadUrlToCloudinary`), so the server never downloads user URLs.
    - `POST /me/imports/:id/confirm` queues the new `inventory-import` job, which creates one **DRAFT** listing per row, each in its own transaction. A failed image link is a warning, not a failed row. The uploader is notified when the job finishes.
    - `GET /me/imports` and `GET /me/imports/:id` show the history and details.
  - **Admin:** `GET /admin` (super admin, admin, moderator) and `PATCH /:id/admin/status` (suspend or restore; suspending needs a reason). The owner is notified either way.
- **`lead` module** (`/api/v1/leads`): the dealer's mini CRM (`Lead` + `LeadActivity`).
  - **Pipeline:** `NEW → CONTACTED → TEST_RIDE → SOLD`.
    - A lead can go to SOLD or LOST from any open stage. A walk-in buyer can buy on the spot.
    - TEST_RIDE can step back to CONTACTED, and LOST → CONTACTED reopens a lead (owner or manager only).
    - LOST needs a reason. SOLD records a price, which defaults to the listing price.
    - Each stage has its own timestamp. Writes are status-guarded (409).
  - **Visibility:** the dealer and managers see every lead. Sales staff see only the leads assigned to them; anything else is a 404.
  - **Endpoints:**
    - `POST /` adds a manual lead (PHONE, WALK_IN or OTHER; a phone or email is required). Sales staff are assigned the leads they add.
    - `GET /` lists leads with filters for status (or OPEN / CLOSED), source, assignee (`me`, `none` or an id), listing, follow-up (due or scheduled) and search. `meta.statusCounts` gives the tab counts.
    - `GET /board` returns five columns of 20 cards each. SOLD and LOST show the last 30 days.
    - `GET /summary` feeds the sidebar badge and tiles. `GET /assignees` lists who a lead can be assigned to.
    - `GET /:id` returns the lead with its timeline and the viewer's permissions.
    - `PATCH /:id` edits contact details, the listing and the follow-up. `PATCH /:id/status` and `PATCH /:id/assign` (dealer, manager) change the stage and the assignee.
    - `POST /:id/activities` adds a note or logs a call. `DELETE /:id` (dealer only) works for manual leads only.
  - **Automatic leads** (`events/leadHandlers.ts`): a buyer's first message, offer or test ride request on a dealer listing creates a lead. If an open lead already exists, the activity is added to its timeline instead, under an advisory lock (one open lead per dealer, buyer and listing).
    - A test ride request moves NEW or CONTACTED leads to TEST_RIDE.
    - A chat within 30 days of a closed lead doesn't open a new one. An offer or test ride always does.
    - Chat is checked once per thread per day (Redis), so ordinary messages never reach the CRM.
  - **Follow-ups:** setting `nextFollowUpAt` queues `lead-follow-up` on the `scheduled` queue, which notifies the assignee (or the dealer). The job is skipped if the lead closed or the date changed. An hourly sweep catches reminders Redis lost.
- **Managers act for the dealer on listings** (`helper/dealerContext.ts` → `resolveActingSellerId`): `DEALER_STAFF` managers can create, edit, photograph, submit, mark sold, renew and delete the dealer's listings, and preview unpublished ones. Sales staff get 403.
- **Events and notifications:**
  - `lead.created` goes to the dealer and managers. `lead.assigned` goes to the assignee, `lead.followUpDue` to the assignee or dealer, and `inventoryImport.finished` to the uploader.
  - `listing.approved` on a dealer listing notifies followers (`DEALER_NEW_LISTING`), once per listing.
  - New categories: `FOLLOWING` (in-app on, email off by default) and `LEADS`.
- **Dashboard:** `GET /dashboard/seller/overview` gets a `dealer` block for dealers: followers, new followers, leads by stage, leads, sales and losses in the range, win rate and follow-ups due.
- **Listing detail:** `seller.storefront` (slug, name, logo) for dealer sellers with a live storefront. `GET /users/:id/public` gets `dealerSlug`, so `/sellers/:id` can redirect.
- **Cron:** the hourly `sweepDealerJobs` (:30) marks stuck imports FAILED and sends missed follow-up reminders.
- **Migration:** `dealers_and_leads` adds `dealers`, `dealer_staff`, `dealer_followers`, `inventory_imports`, `leads` and `lead_activities`, the enums `DealerStaffRole`, `InventoryImportStatus`, `LeadSource`, `LeadStatus` and `LeadActivityType`, five notification types and two categories.
- **Seed:**
  - "Demo Motors" (`/dealers/demo-motors`) with its hours, `dealer.staff@ridex.demo` (sales) and the new `dealer.manager@ridex.demo` (manager).
  - Three followers, one finished CSV import, and six leads across every stage (one follow-up overdue, one scheduled).
  - "Northside Bikes" (dealer2) is public but has no verified badge yet.
- **Postman:** "Dealers" (24 requests) and "Leads" (11 requests) folders, "Login as Dealer Manager", and the variables `dealerSlug`, `dealerId`, `dealerStaffId`, `inventoryImportId` and `leadId`.
- **Tests:**
  - `tests/dealer.rules.test.ts` covers storefront visibility, reserved slugs, follow rules, the staff limit, manager rights, opening hours, validation, the CSV template, file parsing and row normalisation.
  - `tests/lead.rules.test.ts` covers pipeline moves, who sees which leads, lead creation from chats, offers and test rides, and validation.
- **Package:** `csv-parse` (CSV parsing for the bulk upload, approved in CONVENTIONS Part E).
- **Env:** `DEALER_MAX_STAFF`, `INVENTORY_IMPORT_MAX_ROWS`.

### Changed (Part 4b)
- `GET /auth/me` also returns `dealer` (id, slug, businessName) for dealer owners and `staffMembership` (staffRole, isActive, dealer) for staff, so dashboards can show manager-only items.

### Fixed
- `PUT /notifications/preferences` only accepted 5 of the 8 categories, so saving OFFERS, TEST_RIDES or FINANCING settings returned 400. The validator now takes every category from the Prisma enum.
- A CSV over 1 MB now says "Maximum size is 1MB" instead of the image upload limit.

### Notes
- Staff can't answer the dealer's chats, offers or test rides yet. Conversations still go to the dealer owner. This is planned as Part 4c.
- A dealer with many followers gets one notification batch per 500 followers, inside the event handler. A queue job would be better beyond tens of thousands of followers.

## [0.14.0] — Phase 2 · Part 3a: finance partners and loan leads (2026-11-22)

### Added
- **`financePartner` module** (`/api/v1/finance-partners`): the banks and finance companies that receive leads.
  - **Public:** `GET /active` returns active partners with their rate range, minimum down payment and maximum tenure (never contact details), plus the platform defaults for the EMI calculator.
  - **Admin (ADMIN, SUPER_ADMIN):** `POST /` (logo upload, same as brands) · `GET /` (search, `isActive`, `openLeadsCount`) · `GET /:id` · `PATCH /:id` · `DELETE /:id`. Delete returns 409 while any lead refers to the partner; deactivate it instead.
- **`loanLead` module** (`/api/v1/loan-leads`): a buyer's financing request for one listing.
  - **Buyer** (buyer, seller, dealer, dealer staff, inspector):
    - `POST /` sends a request.
    - `GET /my` lists their own requests, with `?listingId=` and `?status=OPEN`.
    - `GET /:id` returns one request.
    - `PATCH /:id/withdraw` works while the request is NEW or SENT_TO_PARTNER.
  - **Admin** (ADMIN and SUPER_ADMIN only; moderators are excluded because leads hold income and phone data):
    - `GET /` lists requests with search, status, partner, listing and date filters; `meta.statusCounts` gives the counts for the tabs.
    - `PATCH /:id/assign` sends a request to a partner.
    - `PATCH /:id/status` updates the status.
  - **Workflow:** `NEW → SENT_TO_PARTNER → CONTACTED → APPROVED → DISBURSED`, plus `REJECTED`, `WITHDRAWN` and `CLOSED`.
    - Sending only happens through assign. It can be re-sent to another partner before the partner has called.
    - Final statuses never change.
    - REJECTED and CLOSED need a reason, which the buyer sees.
    - Each step has its own timestamp (`sentAt`, `contactedAt`, `approvedAt`, `disbursedAt`, `closedAt`).
    - Writes are status-guarded: if the request changed meanwhile, the caller gets a 409.
  - **Rules (`loanLead.utils.ts`, pure):**
    - The listing must be live, and buyers can't request financing for their own listing.
    - One open request per listing, and at most `LOAN_LEAD_MAX_OPEN` open requests (default 5). Both checks run under an advisory lock per buyer.
    - The down payment must be at least `LOAN_MIN_DOWN_PAYMENT_PERCENT` of the price (default 10) and less than the price.
    - Tenure is 6–60 months and the rate 0–40%.
    - If the buyer picks a partner, that partner's minimum down payment, maximum tenure and rate range apply.
    - Consent is required and stored as `consentAt`.
  - **Terms:** the price is taken from the listing. `loanAmount` and `estimatedEmi` are computed on the server with the reducing-balance formula (`calculateEmi`, the same one the frontend calculator uses).
  - **Privacy:** buyers never see `adminNote` or the partner's contact details.
- **Events (after commit):**
  - `loanLead.submitted` and `loanLead.withdrawn` notify admins.
  - `loanLead.sentToPartner` and `loanLead.statusChanged` notify the buyer.
  - `events/loanLeadHandlers.ts`: when a listing is sold, expires, is taken down or removed, only its **NEW** requests are closed with a reason. Requests already with a partner stay open.
- **Partner email:** the new `loan-lead-partner` job on the `notification-email` queue sends `templates/loan-lead-partner.ejs` to the partner's contact address. The job re-checks the request first, so a withdrawn or re-assigned request is never sent.
- **Notifications:** `LOAN_LEAD_SUBMITTED` (admins) and `LOAN_LEAD_UPDATED` (buyer), in the new `FINANCING` category (in-app and email, both optional).
- **Sidebar badge:** `loanLeads` in `GET /dashboard/staff/queue-counts` counts NEW requests for admins (null for moderators).
- **Audit log:** partner create/update/delete, assign and status changes.
- **Config:** `LOAN_LEAD_MAX_OPEN`, `LOAN_MIN_DOWN_PAYMENT_PERCENT`, `LOAN_DEFAULT_INTEREST_RATE` (in `.env.example`).
- **Migration:** `loan_leads` adds `finance_partners`, `loan_leads`, `LoanLeadStatus`, `EmploymentType`, the two notification types and the `FINANCING` category.
- **Seed:**
  - 3 made-up partners: Swift Wheels Finance, Green Road Credit, and Harbor Motor Loans (inactive).
  - 2 requests for the demo buyer: one NEW, and one CONTACTED with Swift Wheels.
- **Postman:** "Finance Partners" (6 requests) and "Loan Leads" (7 requests) folders, with the `financePartnerId` and `loanLeadId` variables.
- **Tests:** `tests/loanLead.rules.test.ts` covers the EMI formula, terms against platform and partner limits, who can apply, status transitions, and request and partner validation.

## [0.13.0] — Phase 2 · Part 2b: saved searches and alerts (2026-11-22)

### Added
- **`savedSearch` module** (`/api/v1/saved-searches`), for buyers, sellers, dealers, dealer staff and inspectors (the roles with a Saved Searches page):
  - **Endpoints:** `POST /` save the current search · `GET /` my saved searches · `GET /lookup?<search params>` "is this search saved?" · `GET /:id` with its 20 latest matches · `PATCH /:id` rename, frequency, price drops · `PATCH /:id/seen` clear the "new" badge · `DELETE /:id`.
  - **Query:** the search page's own params (`spec.*` included), canonicalised.
    - Paging, sorting and unknown keys are dropped. Lists and keys are sorted, the search term is lowercased, and "near me" coordinates are rounded to about 100 m.
    - The same filters in another order are the same search: `@@unique([userId, queryHash])`, and a second save gets 409.
    - The query is checked with the search page's own rules. An empty search, invalid specs, or filters that no longer exist get a 400.
  - **Name:** generated from the first three readable filter chips when it isn't given, e.g. "Yamaha · R15 V4 · Under BDT 500,000".
  - **List:** every item has `summary` chips, a `searchUrl` to the newest results, `newMatchesCount` (live matches since `lastViewedAt`) and `totalMatchesCount`.
  - **Limit:** at most `SAVED_SEARCH_MAX_PER_USER` saved searches per user (default 20).
- **Alerts through the internal event system:**
  - **Flow:** `listing.approved` and `listing.priceDropped` go to `events/savedSearchHandlers.ts`. They enqueue `match-listing` on the new `saved-search` queue (`jobs/savedSearchAlert.job.ts`), never in the request cycle.
  - **Candidates:** saved searches with alerts on, the same (or no) vehicle type, an active owner who isn't the seller, and no block either way with the seller.
  - **Price drops** also skip owners who wishlisted the listing (they already get `WISHLIST_PRICE_DROP`) and searches with price-drop alerts off.
  - **Matching:** each candidate runs the search page's exact SQL, restricted to that listing.
  - **NEW_LISTING:** recorded once per search, so a listing approved again after an edit never alerts twice.
  - **PRICE_DROP:** updated on every new drop, and a retried job doesn't alert again.
  - **INSTANT** emits `savedSearch.matched`, which becomes an in-app + email notification by preference. It is capped at `SAVED_SEARCH_INSTANT_MAX_PER_DAY` per search per 24h (default 10, Redis counter). Further matches wait for the digest.
  - **DAILY:** the cron at `SAVED_SEARCH_DIGEST_HOUR` (default 09:00, `TIMEZONE`) emits one `savedSearch.digest` per search with matches not announced yet. It checks each listing is still live and links to the dashboard's saved search page.
  - **OFF:** no matching.
- **Notifications:** `SAVED_SEARCH_MATCH` and `SAVED_SEARCH_PRICE_DROP` in the `PRICE_ALERTS` category.
- **Seed:** two saved searches for the demo buyer, and one with alerts off for buyer2. Matches are found with the real matcher SQL.
  - "Yamaha · R15 V4 · Under BDT 500,000" (instant) has two new matches and a price drop.
  - "Bajaj · Pulsar N160 · Dhaka" (daily) has 4 matches waiting for the digest.
- **Postman:** "Saved Searches" folder (7 requests, `savedSearchId` variable).
- **Tests:** `tests/savedSearch.rules.test.ts` covers canonical query and hash, filter chips, the generated name, the results link, the stored-query guard and validation.
- **Env:** `SAVED_SEARCH_MAX_PER_USER`, `SAVED_SEARCH_INSTANT_MAX_PER_DAY`, `SAVED_SEARCH_DIGEST_HOUR`.

### Changed
- Migration `saved_searches` adds:
  - `SavedSearch` and `SavedSearchMatch` models.
  - `SavedSearchAlertFrequency` and `SavedSearchMatchKind` enums.
  - Two notification types.
- `SearchService`:
  - Filter resolution (slugs → ids, spec filters) moved into the exported `resolveSearchFilters()`.
  - New `listingMatchesFilters()`.
  - `buildSearchSql` accepts an optional `listingIds`.
  - `/search/listings` behaves exactly as before.

### Notes
- Matching runs one indexed query per candidate saved search. That is fine for thousands of saved searches; a reverse index would be needed beyond that.

## [0.12.0] — Phase 2 · Part 2a: price insight and compare (2026-11-22)

### Added
- **`priceInsight` module** (`/api/v1/price-insights`): `GET /listings/:idOrSlug` rates a listing's price as `GOOD_DEAL`, `FAIR`, `HIGH` or `INSUFFICIENT_DATA`.
  - **Visibility:** public for live and sold listings. The owner and staff also see unpublished ones, so a seller can check a draft's price.
  - **Comparables:** same vehicle type and model, and the same condition group (new, or used + reconditioned). Live listings count, and so do listings sold within `PRICE_INSIGHT_SOLD_LOOKBACK_DAYS` (default 180).
  - **Tiers:** year ±1 and mileage ±50% (5,000 km floor), then year ±2, then year ±3. The first tier with `PRICE_INSIGHT_MIN_SAMPLE` comparables (default 5) is used.
  - **Outliers:** prices below 0.4× or above 2.5× the raw median are dropped before counting.
  - **Rating:** `PRICE_INSIGHT_DEAL_PERCENT` (default 10) or more below the median is a good deal; that much above is high.
  - **Response:** `median`, `p25`, `p75` (rounded to 100), `diffPercent`, `sampleSize`, and a readable `basis` ("Yamaha R15 V4 · 2022–2023 · used") built from the comparables' real year span.
  - **Without a rating:** `reason` is `NO_MODEL` or `TOO_FEW_COMPARABLES`.
  - **Cache:** Redis key `price-insight:<listingId>:<price>` for `PRICE_INSIGHT_CACHE_SECONDS` (default 6h, 0 turns it off). A price change never serves a stale rating.
- **`compare` module** (`/api/v1/compare`): `GET /?ids=a,b,c,d`, public, 1–4 listings.
  - **Order:** columns come back in the order sent.
  - **Same vehicle type:** all listings must share one vehicle type, otherwise 400.
  - **Stale ids:** live and sold listings only. Ids that are gone come back in `missingIds`, because the compare list lives in the browser.
  - **listings:** card fields plus description, colour and price insight.
  - **specRows:** one per attribute that has a value, in schema order, with formatted values per column and `isDifferent`.
  - **highlights:** lowest price, lowest mileage, newest year and best deal (lowest `diffPercent`). Ties are shared, and a row where everyone is equal has no highlight.
- **Seed:** 14 market listings (used R15 V4 and Pulsar N160, three of them recently sold), so the demo shows every rating. The seller's 2023 R15 is fair, the dealer's 2022 one is a good deal, and the 2023 one at BDT 5,65,000 is high.
- **Postman:** "Price Insights" and "Compare" folders.
- **Tests:** `tests/priceInsight.rules.test.ts` (statistics, outliers, tiers, rating bounds) and `tests/compare.rules.test.ts` (query parsing, order, highlights, spec rows).
- **Env:** `PRICE_INSIGHT_MIN_SAMPLE`, `PRICE_INSIGHT_DEAL_PERCENT`, `PRICE_INSIGHT_SOLD_LOOKBACK_DAYS`, `PRICE_INSIGHT_CACHE_SECONDS`.

### Notes
- Neither module has a Prisma model or a `.validation.ts` for a body. `priceInsight` has no input to validate; `compare` validates its query in `compare.validation.ts`. The same exception as `dashboard`.
- Run tests from an uppercase `E:\` path. In a lowercase `e:\` working directory, vitest 5 loads its runner twice, and every suite fails with "Cannot read properties of undefined (reading 'config')".

## [0.11.0] — Phase 2 · Part 1b: test rides (2026-11-22)

### Added
- **`testRide` module** (`/api/v1/test-rides`):
  - **Sellers and dealers:** `GET`/`PUT /availability/me` (the whole week at once), `POST /blocked-dates` and `DELETE /blocked-dates/:id`.
  - **Public:** `GET /slots?listingId=`.
  - **Buyers (the chat roles):** `POST /` to book, `GET /` and `GET /:id` to read.
  - **Status changes:** `PATCH /:id/confirm | decline | cancel | complete | no-show`.
- **Availability:**
  - Weekly rules use local wall time (`TIMEZONE`): a day, start/end time, slot length of 15–120 minutes, and capacity 1–10.
  - Rules without a listing are the seller's defaults. Rules for a listing replace the defaults for that listing.
  - Blocked dates remove whole days. Overlapping ranges are rejected.
- **Slots:**
  - Free slots run from today up to `TEST_RIDE_BOOKING_DAYS` ahead (default 14), starting at least `TEST_RIDE_MIN_LEAD_HOURS` from now (default 2).
  - Capacity counts every requested or confirmed booking of the seller across all listings.
  - Buyers never see the capacity numbers.
- **Booking safety:** the requested time is checked again inside a transaction under an advisory lock on the seller. Two buyers racing for the last place give one 201 and one 409. One upcoming booking per buyer per listing.
- **Lifecycle:**
  - The seller confirms (with an optional meeting note) or declines with a reason. Either side can cancel with a reason before the start.
  - After the start, the seller marks the ride completed or no-show.
  - A request that isn't confirmed by its start time expires.
  - Upcoming rides are cancelled by the system when the listing is sold, expires, is rejected or is deleted.
- **Chat:**
  - A `TEST_RIDE` card (`Message.testRideId`) is posted on booking, and a SYSTEM notice on each status change. Messages now include the live `testRide` state.
  - Socket event `testRide:updated`.
  - The chat list preview and email digest show "🏍️ Test ride request: …".
- **Jobs:** the `scheduled` queue gains `test-ride-expire` (at the start time) and `test-ride-reminder` (24h and 2h before a confirmed ride; reminders already in the past are skipped). The hourly sweep now also expires unconfirmed requests.
- **Notifications:** new `TEST_RIDES` category (in-app and email, both optional) for requested, confirmed, declined, cancelled, expired and reminder. Reminders go to both sides.
- **Seed:** weekly hours for the demo seller (Sat–Thu 10:00–18:00) and dealer (10:00–20:00, 2 at once), one requested ride (buyer ↔ seller) and one confirmed ride (buyer2 ↔ dealer).
- **Postman:** "Test Rides" folder (13 requests). The slots request saves the first free slot as `slotStartsAt`.
- **Tests:** `tests/testRide.rules.test.ts` covers time zones (including DST), slot generation, capacity, lead time, the booking window, the action rules and validation.

### Changed
- Migration `test_rides`: `TestRideAvailability`, `TestRideBlockedDate` and `TestRide` models, the `TestRideStatus` enum, `Message.testRideId`, `MessageType.TEST_RIDE`, the `TEST_RIDES` notification category and its types.
- Time zone helpers moved from `dashboard.utils.ts` to the shared `helper/timeZone.ts`, adding `localTimeToUtc`, `dayOfWeekOf` and `formatLocalDateTime`. `dashboard.utils.ts` re-exports the two it published, so dashboard behaviour is unchanged.
- `ChatService.postOfferCard` / `postOfferNotice` are now `postCardMessage` / `postCardNotice` and take an `offerId` or a `testRideId`.
- The conversation summary's `listing` now includes `isNegotiable`, so the chat composer knows when to offer "Make an offer".

## [0.10.0] — Phase 2 · Part 1a: offers (2026-11-22)

### Added
- **`offer` module** (`/api/v1/offers`) for buyers, sellers, dealers, dealer staff and inspectors (the chat roles):
  - `POST /` make an offer · `GET /` my offers · `GET /:id` one offer with the conversation's full history
  - `POST /:id/counter` · `PATCH /:id/accept` · `PATCH /:id/decline` · `PATCH /:id/withdraw`
- **Rules:**
  - Offers are allowed on APPROVED, negotiable listings only, never your own.
  - The amount must be between `OFFER_MIN_PERCENT` (default 50%) of the price and the asking price.
  - One open offer per conversation, and no new offer after one was accepted.
  - Counters must move towards the other side. At most `OFFER_MAX_ROUNDS` (default 5) rounds.
  - Offers expire after `OFFER_EXPIRY_HOURS` (default 48).
  - Accepting does not reserve the listing. Other buyers keep their open offers and get a notification.
- **Race safety:** every change runs in a transaction under an advisory lock on the conversation, and the status update only applies while the offer is still PENDING. Two parallel accepts give one 200 and one 409.
- **Chat:**
  - Each offer or counter is an `OFFER` card message (`Message.offerId`). Messages now include the live `offer` state.
  - Accept, decline, withdraw, expiry and cancellation post a SYSTEM notice with the offer linked.
  - The socket event `offer:updated` updates cards live.
  - The conversation preview and email digest show "💰 Offer: BDT …".
- **Expiry:** a delayed `offer-expire` job runs on the new `scheduled` queue (`jobs/scheduled.job.ts`). An hourly cron sweep (`expireOffers`) catches lost jobs.
- **Cancellation:** open offers close automatically when their listing is sold, expires, is rejected or is deleted. `deleteListing` now emits a new `listing.deleted` event.
- **Notifications:** new `OFFERS` category (in-app and email, both optional) with 8 types: received, countered, accepted, declined, withdrawn, expired, cancelled, and "another offer accepted".
- **Seed:** three demo negotiations: an open offer (buyer ↔ seller), a countered one waiting for buyer2, and an accepted one.
- **Postman:** "Offers" folder with 7 requests and an `offerId` variable.
- **Tests:** `tests/offer.rules.test.ts` covers the make/action/counter rules, helpers and validation.

### Changed
- Migration `offers`: `Offer` model, `OfferStatus` enum, `Message.offerId`, `MessageType.OFFER`, the `OFFERS` notification category and the new notification types.
- `ChatService` adds `findOrCreateConversation`, `assertCanReplyInConversation`, `postOfferCard` and `postOfferNotice`. Existing endpoints behave as before; message payloads gain `offerId` and `offer`.

## [0.9.1] — Fix notification-email worker TimeoutError loop (2026-11-21)

### Fixed
- **Worker `TimeoutError` flood:** BullMQ workers now get a Redis connection with the node-redis command timeout turned off (`lib/queue.ts`, `createWorkerConnection`).
  - **Cause:** node-redis cancels commands after 5s by default, and a worker keeps its connection busy with long blocking waits for jobs. An idle `notification-email` worker therefore logged about 16 `TimeoutError`s per second and retried in a tight loop, which could make the dev server stop responding.
  - **Result:** in a 70s idle test, errors went from 1,123 to 0, and a job is still picked up within a second.
  - **Unchanged:** the queue connection and the app Redis client keep the 5s timeout.

## [0.9.0] — Phase 1 review: conventions, demo seed, docs (2026-11-21)

### Changed
- **Timestamps (CONVENTIONS §A8):** `updatedAt` added to ListingImage, Message, Notification, RefreshToken, UserBlock, VerificationDocument, WishlistItem and BrandVehicleType; RecentlyViewed gets `createdAt` + `updatedAt` (it keeps `viewedAt`). Migration `timestamps_updated_at` backfills existing rows from `createdAt` / `viewedAt`.
- **Formatting:** Biome `format --write` over `src/` and `tests/` (91 files, layout only). `format:check` now passes.
- **Lint:** Node built-ins use the `node:` prefix; unused handler parameters are `_req` / `_res`. The remaining 6 warnings are `process.env.X!` in `config`, kept to match the reference.

### Added
- **`npm run seed`** now also creates (all steps idempotent):
  - Extra accounts: `buyer2@ridex.demo`, `dealer2@ridex.demo` (unverified dealer), `blocked@ridex.demo` (BLOCKED) and `deleted@ridex.demo` (soft-deleted).
  - Listings in every status: 3 pending, 1 rejected with a reason, 1 draft, 2 sold, 2 approved listings that expire within 7 days.
  - Trust: the seller is phone + ID verified and the dealer is phone + dealer verified, each with an approved request and an audit entry.
  - Pending ID (buyer2) and dealer (dealer2) verification requests. Their documents are generated placeholder PNGs uploaded privately to Cloudinary (skipped when Cloudinary is not configured).
  - Moderation history: audit APPROVE / REJECT entries by the demo moderator for the seeded decisions.
  - Saved bikes (one already sold), recently viewed, a block (buyer2 → blocked) and 3 seller quick replies.
  - Reviews: 5★ with a seller reply, 4★ for the dealer, and a 1★ review hidden by the moderator.
  - Reports: open (listing, message), in review (user), resolved (review hidden) and dismissed (listing).
  - A table of every demo login at the end (passwords are never printed).
- **Postman:** a "Demo Logins" folder (one request per seeded role). Login-type requests save `accessToken` / `refreshToken`, and create requests save the new id (`listingId`, `brandId`, …). New `RideX.postman_environment.json` ("RideX Local") with empty password placeholders.

## [0.8.0] — Phase 1 · Part 7: public homepage data (2026-11-21)

### Added
- **`GET /search/home`** (public): everything the homepage needs in one call.
  - `featured`: up to 12 approved listings. Until paid boosts arrive (Phase 2) they are ranked by saves ×3 + chats ×2 (both over the last 30 days) + views ÷ 50, with bonuses for having photos, a verified seller (ID or dealer) and freshness (fades out over 14 days). The most viewed and the newest 40 listings are ranked together, so a new listing can be featured before it has views.
  - `categories`: every option of the bike `bikeCategory` attribute, in schema order, with its live listing count.
  - `brands`: the top 12 active brands (popular first, then by live listings) with counts.
  - `vehicleTypes`: active types with live listing counts.
  - `stats`: live listings, verified sellers, districts with live listings, and bikes sold in the last 30 days.
- Cached in Redis under `search:home` for `HOME_CACHE_SECONDS` (default 300, 0 turns it off). A Redis failure falls back to the database.
- **Config/env**: `HOME_CACHE_SECONDS`.
- **Tests**: featured scoring and ranking (weights, bonuses, ties, limit) and category count mapping.
- **Postman**: Search → Homepage Data.

## [0.7.0] — Phase 1 · Part 6: role dashboards + audit log (2026-11-21)

### Added
- **dashboard module** (`/dashboard`): one overview per role. Every overview takes `?range=7d|30d|90d` (default 30d) and returns daily series with one point per local day (0 for empty days).
  - `GET /admin/overview` (super admin, admin):
    - Users by role and status, listings by status, open reports, pending verifications and chat totals, each with change vs the previous period.
    - Daily new users, listings submitted and approved, reports and new chats.
    - Top brands, live listings by division, average submit-to-approve time, and recent audit activity.
  - `GET /moderator/overview` (moderator, plus admins):
    - Queue sizes, plus my approvals, rejections and closed reports in the range.
    - Open reports by reason and type, and the 5 oldest items in each queue. Verifications are shown to admins only.
  - `GET /seller/overview` (seller, dealer):
    - Listings by status, views, saves, chats and unread messages, and the chat-to-sale rate.
    - Rating and verification status, daily chats, saves and sales.
    - Top 5 listings, listings expiring within 7 days, and the latest reviews.
  - `GET /buyer/overview` (buyer, dealer staff, inspector): saved listings (available and unavailable), recently viewed, active chats, my reports, reviews written, verification status, daily activity, latest saved listings and saved listings by brand.
  - `GET /staff/queue-counts` (staff): pending listings, open reports and pending verifications for the sidebar badges.
  - The admin and moderator overviews are cached in Redis for `DASHBOARD_CACHE_SECONDS` (default 60). The cache never breaks a request.
  - Days are bucketed in `TIMEZONE` (default Asia/Dhaka) with parameterised SQL.
- **auditLog module** (`/audit-logs`, read-only, super admin and admin):
  - List with search, action, entity, entity ID, user and date filters, plus a list of entities for the filter dropdown.
  - One entry by ID.
  - Admins never see entries made by a super admin; a hidden entry returns 404.
  - Keys containing password, secret, token or otp are returned as `[redacted]`.
- **Audit helpers** (`utils/auditLogger.ts`): `getAuditActor(req)` and `buildAuditDiff()`, which keeps only the fields that changed.
- **Config/env**: `TIMEZONE`, `DASHBOARD_CACHE_SECONDS`.
- **Tests**: range parsing and local-day boundaries (UTC+6), empty-day filling, ratios and change, redaction, admin vs super admin visibility, audit date filters, audit diffs.
- **Postman**: Dashboard and Audit Logs folders.

### Changed
- **Audit logging now covers the catalog and report decisions**:
  - Vehicle types, brands and models: create, update (only the changed fields) and delete. Attribute schema changes are logged in the same transaction.
  - Report decisions: in review, resolve and dismiss, with the action taken and the number of reports closed.
- Catalog services take an extra `actor` argument for the audit entry. Behaviour is otherwise unchanged.

## [0.6.0] — Phase 1 · Part 5: chat + notifications (2026-11-21)

### Added
- **Migration `chat_notifications`**:
  - New tables: `Conversation`, `Message`, `QuickReply`, `UserBlock`, `Notification` and `NotificationPreference`.
  - New enums: `MessageType`, `NotificationCategory` and `NotificationType`.
  - `Report.messageId` is now a real relation to `Message`.
- **Socket.io** (`lib/socket.ts`), on the same HTTP server and CORS whitelist as the API:
  - The browser connects with a short-lived socket token from `POST /auth/socket-token`, signed with the new `JWT_SOCKET_SECRET`. REST `auth()` never accepts it, and the httpOnly access token never reaches browser JavaScript.
  - The handshake runs the same user checks as `auth()`. Writes re-check the user and disconnect the socket if they were blocked or signed out.
  - Each user has a `user:<id>` room, and online status comes from the room size.
- **BullMQ** (`lib/queue.ts`), on the existing node-redis client (no ioredis):
  - A `notification-email` queue with 3 retries and exponential backoff.
  - The worker runs in the API process (`jobs/notificationEmail.job.ts`).
- **chat module** (`/conversations`, for buyer, seller, dealer, dealer staff and inspector):
  - One thread per buyer per listing. New threads can only be started on approved listings, never your own, and never when either side has blocked the other.
  - Threads stay open when a listing is sold, expired or back in review. They become read-only when the listing is taken down or deleted, or when the other account is gone.
  - Text messages over the socket (`message:send` with an ack) or REST, both through the same service. A client `clientId` makes retries idempotent.
  - Photo messages: up to 4 per send, images only, all-or-nothing upload, one message per photo.
  - Typing indicators (throttled), read receipts (`conversation:read`), and unread counters per side, updated in the same transaction as the message.
  - Per-side archive. A new message moves the thread back to the inbox.
  - Cursor pagination for messages: `meta: { limit, hasMore, nextCursor }`. `sendResponse` accepts this meta shape.
  - Rate limits in Redis: `CHAT_MESSAGE_RATE_LIMIT` per minute and `CHAT_NEW_CONVERSATION_LIMIT` per hour.
  - When a listing is marked sold, a SYSTEM message is posted in its threads.
- **quickReply module**:
  - Built-in buyer and seller replies, sent by key and resolved on the server.
  - Up to 10 custom replies per user.
- **userBlock module** (`/blocks`): block and unblock (both directions) and a list of blocked users. Both users get a `block:changed` socket event.
- **notification module**:
  - In-app notifications pushed live (`notification:new`, `notification:unread`), plus list, unread count, mark read, mark all read and delete.
  - Preferences per category and channel. ACCOUNT and in-app MESSAGES are always on.
  - One-click email unsubscribe with a signed token (`POST /notifications/unsubscribe`).
  - Domain events trigger notifications:
    - The seller hears when a listing is approved, rejected or expired.
    - Users who saved a listing hear about price drops and sales.
    - Sellers hear about new reviews; reviewers hear about replies.
    - Reporters hear when their report is resolved or dismissed.
    - Users hear about verification decisions.
  - Unread-message email digest: a delayed job per conversation and recipient (`CHAT_EMAIL_DELAY_MINUTES`). It is sent only if the messages are still unread, the user is offline and email is on, at most once an hour.
- **Reports for messages**: participants can report a message (not their own, and not system messages). Staff see it with the 5 messages before it. Resolving with `BLOCK_USER` blocks the sender.
- **Events**: `review.replied`, `report.resolved` (one per closed report) and `message.created`.
- **Email templates**: `notification` and `unread-messages`.
- **Cron**: read notifications are deleted daily at 04:00, after `NOTIFICATION_RETENTION_DAYS` (default 90).
- **Seed**: demo conversations between the demo buyer and the demo seller and dealer, plus sample notifications.
- **Helpers**: `utils/redisRateLimit.ts`, `helper/dashboardPath.ts` (role → dashboard path for links) and `helper/formatPrice.ts`.
- **Config/env**: `JWT_SOCKET_SECRET`, `SOCKET_TOKEN_EXPIRES_IN`, `CHAT_MESSAGE_RATE_LIMIT`, `CHAT_NEW_CONVERSATION_LIMIT`, `CHAT_EMAIL_DELAY_MINUTES`, `NOTIFICATION_RETENTION_DAYS`, `CURRENCY` and `CURRENCY_LOCALE`.
- **Tests**:
  - Chat: start and reply rules, unread counter updates, message normalisation and validation, quick replies.
  - Socket tokens: rejected by REST, and the handshake rejects missing, access-type and untyped tokens.
  - Notifications: preference resolution and locked channels, unsubscribe tokens, digest skip rules.
  - Reports: message report actions.
- **Postman**: Conversations (with the socket event reference), Quick Replies, Blocks and Notifications folders, plus Socket Token and Report Message.

### Changed
- `checkAuth`: the user checks moved into `loadAuthUser()`, which REST and the socket handshake share. Behaviour is unchanged.
- Review eligibility: a conversation about the listing now also counts as an interaction.
- `server.ts` uses `http.createServer(app)` for Socket.io, starts the email worker, and closes the sockets and queues on shutdown.

## [0.5.0] — Phase 1 · Part 4: engagement + trust (2026-11-21)

### Added
- **Migration `engagement_trust`**:
  - New tables: `WishlistItem`, `RecentlyViewed`, `Review`, `Report`, `VerificationRequest` and `VerificationDocument`.
  - New enums for report targets, reasons and statuses, and for verification types, statuses and document kinds.
  - New `User` fields: `ratingAverage`, `ratingCount`, `idVerifiedAt` and `dealerVerifiedAt`.
- **wishlist module**:
  - Save and remove listings (approved only, never your own; saving is idempotent).
  - My wishlist returns cards with `isAvailable`, and a list of saved IDs for heart icons.
- **recentlyViewed module**:
  - A view is recorded when a signed-in user opens a listing they don't own. Only the latest 50 are kept.
  - Users can list, remove one or clear all.
- **review module** (seller ratings):
  - One review per listing. The reviewer needs a verified email or phone and must have viewed or saved the listing.
  - The eligibility endpoint returns reason codes.
  - Authors can edit within 30 days. Authors and admins can delete; admin deletes are audit-logged.
  - Sellers can reply once.
  - Moderators can hide or unhide a review, with a reason.
  - The seller rating counts visible reviews only.
  - The public list returns an average, a count and a 1–5 distribution.
- **report module**:
  - Users can report listings, users and reviews. Message reports arrive with chat.
  - Limits: one open report per target, and 10 reports per hour (Redis).
  - The staff queue is sorted by priority (most-reported targets first) and shows the number of open reports per target.
  - Resolving a report can take down the listing, hide the review or block the user (admins only). It also closes the other open reports on the same target.
- **verification module**:
  - ID verification: NID front, back and selfie. Only the last 4 NID digits are stored.
  - Dealer verification: trade license, an optional TIN certificate and up to 4 showroom photos. PDFs are allowed for the license and TIN only.
  - Files go to Cloudinary as private uploads, and admins view them through signed links that expire after 10 minutes.
  - Admins approve or reject (rejecting needs a reason). Admins can't review their own request.
  - Approving a dealer also activates a PENDING dealer account.
  - Every decision is audit-logged.
- **Verified badges**: `helper/sellerBadges.ts` adds phone, ID and dealer badges and the seller rating to listing cards, listing detail and the new public seller profile (`GET /users/:id/public`).
- **Cron**: verification documents are purged daily at 03:00, 30 days after a decision.
- **Events**: review.created, report.created, and verification.submitted, approved and rejected.
- **Tests**: review eligibility and edit window, report target mapping, action rules and priority sort, verification document rules, NID masking, purge timing, and payload validation.
- **Postman**: Wishlist, Recently Viewed, Reviews, Reports and Verifications folders, plus Public Seller Profile.

### Changed
- `uploadToCloudinary` supports private uploads and returns the public ID, resource type, format and size. New helpers: `deleteFromCloudinary` options and `getPrivateDownloadUrl`.

## [0.4.0] — Phase 1 · Part 3: listing + search (2026-11-20)

### Added
- **Migration `listings_and_search`**:
  - `Listing` with a dynamic `specs` JSON column, location with optional exact coordinates, the status lifecycle fields and `viewsCount`.
  - `ListingImage`, with sort order and a cover flag.
  - New enums `ListingStatus` and `ListingCondition`.
  - GIN indexes on `specs` (`jsonb_path_ops`) and on `search_vector` (tsvector). Both are declared in the Prisma schema, so they never drift.
- **listing module** (owner):
  - Create a draft; specs auto-fill from the model and location from the seller's profile.
  - Autosave updates. Approved listings return to review on major edits; price, negotiable, description, video and color edits stay live.
  - Photos: upload (all-or-nothing, max 15), reorder and set cover, delete (the cover moves to the next photo).
  - Submit, with a checklist of everything missing; mark sold; renew; soft delete.
  - My listings, with counts per status.
- **listing module** (staff and public):
  - Moderation queue (`/manage`), approve, and reject with a reason (approved listings can also be taken down). Every moderation action is audit-logged.
  - Public detail: unapproved listings are visible only to the owner and staff. A view is counted once per viewer per 24 hours, never for the owner.
  - Similar listings, scored by same model, then same brand, then closest price.
- **search module**:
  - One parameterised SQL query built with `Prisma.sql`.
  - Full-text search with prefix matching and relevance ranking; it supports Bangla.
  - Filters: brand and model lists, price, year, mileage, condition, negotiable, division and district.
  - Radius search: a bounding box, then the Haversine distance.
  - Dynamic spec filters (`spec.<key>.min/.max`, `spec.<key>=a,b`) that use the GIN index.
  - 7 sort options.
  - `/search/filters` returns the data for the filter sidebar, with counts.
- **Events** (`events/appEvents.ts`): listing submitted, approved, rejected, sold, price dropped and expired. Handlers only log for now.
- **Cron**: listings expire daily once past `expiresAt` (`LISTING_DURATION_DAYS`, default 60).
- **Become seller**: `POST /users/me/become-seller` (BUYER → SELLER, fresh tokens).
- **Middleware**: `optionalAuth` for public routes that recognise signed-in users.
- **Data**:
  - `helper/bdLocations.ts`: 8 divisions and 64 districts with centre coordinates.
  - Seed: 24 approved sample listings. The seed is now resumable per listing.
- **Tests**: status flow, edit rules, ownership, submit checklist, search SQL building (bound parameters, injection), tsquery building (including Bangla), spec filter parsing, query validation, locations.
- **Postman**: Listings and Search folders, plus Become Seller.

### Changed
- vehicleType schema changes are now also checked against listing specs.
- Deleting a vehicle type, brand or model returns 409 while listings use it.
- `sendResponse` meta allows extra keys, such as `statusCounts`.

### Fixed
- Bangla vowel signs (combining marks) were split out of search words.

## [0.3.0] — Phase 1 · Part 2: vehicleType + brand + vehicleModel (2026-11-20)

### Added
- **Migration `catalog_vehicle_types_brands_models`**:
  - `VehicleType` stores its attribute schema as validated JSON in `attributes`.
  - `Brand`.
  - `BrandVehicleType`, the many-to-many join between brands and vehicle types.
  - `VehicleModel`, with `defaultSpecs` JSON, unique by brand + name and by brand + slug.
- **vehicleType module**:
  - Create, list, get by id or slug, update, and delete. Delete returns 409 while brands or models use the type.
  - `PUT /:id/attributes` replaces the whole schema in one transaction. It is rejected with 409, naming the models, when any model's default specs would become invalid.
  - Attribute types: TEXT, NUMBER, SELECT, MULTI_SELECT, BOOLEAN. Each can set unit, options, min/max/step, required, filterable, showInCard, group, sortOrder, placeholder and helpText.
- **brand module**:
  - CRUD with a multipart logo; the old logo is deleted from Cloudinary when replaced.
  - Linking to vehicle types. A type can't be unlinked while the brand still has models of that type.
  - Filters: `vehicleType`, `isPopular`, `isActive`. Delete returns 409 while the brand has models.
- **vehicleModel module**:
  - CRUD. The brand must be linked to the vehicle type, and `defaultSpecs` are validated against the type's schema (partial).
  - Filters: `brand`, `vehicleType`, `year`, `isActive`.
  - `GET /:idOrSlug?brand=` returns the type's attribute schema too, for auto-fill.
- **Public reads** for every catalog list and detail. Lists show active items only unless `isActive=all` is passed.
- **Helpers**:
  - `buildDynamicSpecSchema` / `validateSpecs`: builds a Zod validator at runtime from an attribute schema. Unknown keys are rejected, form strings are coerced, empty values are dropped, and `partial` mode is supported. Listings will reuse it.
  - `generateSlug` / `generateUniqueSlug` and `isUuid`.
- **Seed** (`npm run seed`): the Bike vehicle type with 20 attributes in 4 groups, 12 brands and 38 models with approximate demo specs. Idempotent, and existing records are never overwritten.
- **Tests**: dynamic spec validation, schema-change conflict detection, attribute schema rules, slugs, and a check that every seeded model is valid.
- **Postman**: Vehicle Types, Brands and Vehicle Models folders.

### Changed
- `uploadToCloudinary` is used with per-entity folders.

## [0.2.0] — Phase 1 · Part 1: auth + user (2026-11-20)

### Added
- **auth module**:
  - Public register (BUYER / SELLER / DEALER; a DEALER starts as `PENDING`).
  - Email verification OTP and phone OTP, for verifying a number and for passwordless login.
  - Login with email or phone plus password.
  - Google login behind `ENABLE_GOOGLE_LOGIN`; unknown emails become BUYER accounts.
  - Refresh-token rotation with reuse detection: replaying an old token revokes every session.
  - Logout, `/me`, change password, and forgot/reset password by email or SMS.
- **user module**:
  - Self-service: `/users/me` (profile and avatar upload through multipart `avatar` + `data`) and soft-delete of your own account.
  - Admin: create staff users (temporary password emailed, `needPasswordChange`), list with search, filters and pagination, get by id, block/unblock with a reason, change role (super admin only), soft delete and restore.
- **Permission guards** (`user.utils.ts`):
  - Nobody can manage their own account through the admin endpoints.
  - SUPER_ADMIN accounts cannot be modified.
  - Only SUPER_ADMIN can manage ADMIN accounts.
  - Allowed roles per creator are listed in `CREATABLE_ROLES`.
- **OTP rules**: 6-digit codes in Redis with a TTL, a resend cooldown, and a maximum number of wrong attempts.
- **Auth rate limit** on every OTP, login and password endpoint (`AUTH_RATE_LIMIT_MAX`).
- **Audit log** entries for login, logout, password change and reset, user create, status change, role change, delete and restore (`utils/auditLogger.ts`).
- **Helpers**:
  - `lib/sms.ts`: SMS adapter; the console provider is used in development.
  - `utils/sendEmail.ts`: the EJS + nodemailer flow in one place.
  - `helper/normalizePhone.ts`: turns BD numbers into the +880 format.
  - `deleteFromCloudinary`.
- **Email templates**: verify-email-otp, forgot-password-otp, password-changed, staff-welcome, plus shared partials.
- **Cron** (`lib/cron.ts`): deletes self-registered accounts with no verified email or phone after `UNVERIFIED_USER_TTL_HOURS` (default 24).
- **Migration `auth_user_fields`**:
  - `User` gains profile fields (bio, gender, dateOfBirth, division/district/area), blocking fields (blockedReason/At/ById) and `createdById`.
  - `RefreshToken` gains `userAgent` and `ipAddress`.
  - New `Gender` enum.
- **Tests**:
  - Unit tests (run without a database): permissions, validation, phone normalization, OTP lifecycle.
  - End-to-end auth and user flow, which runs only when `DATABASE_URL_TEST` is set.
- **Postman**: Auth and Users folders. The collection stores the access token automatically.

### Changed
- `checkAuth`: tokens carry a password version (`pwdAt`), and any token issued before a password change is rejected. This is precise to the millisecond, unlike a comparison with `iat`.
- Auth cookies use `COOKIE_SAME_SITE` and `COOKIE_DOMAIN`, and are `secure` in production or whenever SameSite is `none`.
- `uploadToCloudinary` accepts an optional `{ folder }`.
- `vitest.config.ts` never uses the real `DATABASE_URL`, and tests never send real email or SMS.

## [0.1.0] — Foundation (2026-11-20)

### Added
- Project setup from the reference backend: Express 5, Prisma 7 + PostgreSQL (multi-file schema), node-redis, Biome, tsup, tsx.
- Base Prisma models: `User` (email or phone, soft delete, 8 roles), `RefreshToken`, `AuditLog`, and the shared enums.
- Reference helpers: `catchAsync`, `sendResponse`, `AppError`, `jwtUtils`, `hashToken`, `uploadToCloudinary`, `generateRandomPassword`.
- Middleware: `auth(...roles)`, `validateRequest`, `globalErrorHandler`, `notFound`, plus new `globalRateLimiter` and `authRateLimiter`.
- `helper/queryBuilder.ts`: pagination, sort, search and select helpers that return the reference `meta` shape.
- `routes/index.ts` with a `moduleRoutes` array, mounted at `/api/v1`.
- Security: helmet, CORS whitelist (`CORS_ORIGINS`), rate limiting, JSON body size limit, multer file size and type limits.
- Seeds: `seedSuperAdmin` runs on boot. `npm run seed` creates one demo user per role and has placeholders for later steps.
- Vitest + supertest foundation tests. Postman collection skeleton. Documented `.env.example`.

### Changed vs reference (approved fixes, CONVENTIONS.md Part D)
- `auth`: returns 401/403 through `AppError` instead of 500, no longer logs tokens, looks the user up by id only, and rejects tokens issued before a password change.
- `validateRequest`: returns 400 instead of 500, and accepts multipart JSON sent in a `data` field.
- `globalErrorHandler`: P2002 → 409, P2025 → 404. Logs only in development. Hides 5xx messages in production. Handles multer and malformed-JSON errors.
- `notFound`: now uses the standard `{ success, statusCode, message }` error shape.
- Server: real DB check at startup (`SELECT 1`). SMTP is optional in development. Graceful shutdown.
- Redis client uses RESP2 so it works with any Redis server version.
- Biome set to 2-space indentation to match the code style.
