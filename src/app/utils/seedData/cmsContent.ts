/*
 * Demo CMS content (Phase 2 · Part 7). Markdown bodies; the brand name is
 * filled in by the seed from config.app_name ({{brand}}).
 */

export type TSeedPage = {
  slug: string;
  title: string;
  showInFooter: boolean;
  sortOrder: number;
  metaDescription: string;
  body: string;
};

export type TSeedPost = {
  slug: string;
  title: string;
  categorySlug: string;
  tags: string[];
  isFeatured: boolean;
  // days from now: negative = already published, positive = scheduled
  publishOffsetDays: number;
  metaDescription: string;
  body: string;
};

export const SEED_PAGES: TSeedPage[] = [
  {
    slug: "about",
    title: "About {{brand}}",
    showInFooter: true,
    sortOrder: 1,
    metaDescription:
      "{{brand}} is a marketplace and rider community for buying and selling bikes in Bangladesh, with verified sellers, test rides and fair price insights.",
    body: `{{brand}} helps riders buy and sell bikes with confidence.

## What we do

- **Verified sellers and dealers.** Phone, ID and dealer checks show up as badges on every listing.
- **Fair prices.** Every listing shows how its price compares with similar bikes.
- **Talk before you travel.** Chat, make offers and book test rides without sharing your number.

## Where we are going

We start with bikes and scooters. Cars and other vehicles come next, on the same platform.

Questions? Visit the [contact page](/pages/contact).`,
  },
  {
    slug: "safety-tips",
    title: "Safety tips for buyers and sellers",
    showInFooter: true,
    sortOrder: 2,
    metaDescription:
      "How to buy or sell a used bike safely: meet in public, check the papers, test ride, and never pay before you see the bike.",
    body: `Most deals go smoothly. These habits keep it that way.

## For buyers

1. **See the bike before you pay.** Never send an advance to "hold" a bike.
2. **Meet in a public place** in daylight, ideally near a busy market or service centre.
3. **Check the papers:** registration, tax token, fitness and insurance must match the chassis and engine numbers.
4. **Take a test ride** and listen for engine knock, chain noise or brake squeal.

## For sellers

- Keep chats on {{brand}} until you meet, so there is a record.
- Accept payment by bank transfer or mobile wallet only after it shows in your account.
- Hand over the papers and sign the transfer form together.

Something feels wrong? Use **Report** on the listing or chat and our team will look at it.`,
  },
  {
    slug: "faq",
    title: "Frequently asked questions",
    showInFooter: true,
    sortOrder: 3,
    metaDescription:
      "Answers about posting a listing, verification badges, boosts, test rides and payments on {{brand}}.",
    body: `## Is it free to sell?

Yes. The Free plan includes a few active listings. Pro and Dealer plans add more listings and monthly boost credits.

## How long does approval take?

Our moderators review new listings within a few hours during the day.

## What do the badges mean?

| Badge | Meaning |
| --- | --- |
| Phone verified | The seller confirmed their phone number |
| ID verified | Our team checked a national ID or passport |
| Verified dealer | A registered showroom with a trade licence |

## Can I pay for the bike on {{brand}}?

No. You pay the seller directly after you have seen the bike. {{brand}} only charges for plans and boosts.`,
  },
  {
    slug: "contact",
    title: "Contact us",
    showInFooter: true,
    sortOrder: 4,
    metaDescription: "How to reach the {{brand}} support team.",
    body: `We usually reply within one working day.

- **Email:** support@ridex.demo
- **Report a listing or user:** use the **Report** button on the listing, profile or chat.
- **Dealers:** ask about Dealer plans from **Plan & Billing** in your dashboard.`,
  },
  {
    slug: "terms",
    title: "Terms of use",
    showInFooter: true,
    sortOrder: 10,
    metaDescription: "The rules for using {{brand}}.",
    body: `_Demo text. Replace it with your own terms before going live._

## Listings

You may only list vehicles you own or are authorised to sell. Prices and details must be accurate.

## Conduct

No spam, fake listings, harassment or attempts to move payments off the platform to defraud other users.

## Accounts

We may suspend accounts that break these rules. Paid plans are prepaid and do not renew automatically.`,
  },
  {
    slug: "privacy",
    title: "Privacy policy",
    showInFooter: true,
    sortOrder: 11,
    metaDescription: "What {{brand}} collects and how it is used.",
    body: `_Demo text. Replace it with your own policy before going live._

## What we collect

Your name, contact details, listings, messages, and verification documents you upload.

## How we use it

To run your account, show your listings, keep the marketplace safe and send the notifications you choose.

## Documents

Verification documents are stored privately and deleted after review.`,
  },
];

export const SEED_CATEGORIES = [
  {
    slug: "buying-guides",
    name: "Buying guides",
    description: "What to look for before you buy",
    sortOrder: 1,
  },
  {
    slug: "maintenance",
    name: "Maintenance",
    description: "Keep your bike running well",
    sortOrder: 2,
  },
  {
    slug: "riding-and-safety",
    name: "Riding & safety",
    description: "Ride smarter on city roads and highways",
    sortOrder: 3,
  },
];

export const SEED_POSTS: TSeedPost[] = [
  {
    slug: "used-bike-inspection-checklist",
    title: "The 10-minute used bike inspection checklist",
    categorySlug: "buying-guides",
    tags: ["used bikes", "inspection", "checklist"],
    isFeatured: true,
    publishOffsetDays: -12,
    metaDescription:
      "Check the papers, frame, engine, chain and brakes of a used bike in ten minutes before you pay.",
    body: `Buying a used bike? Bring a friend, a torch and this list.

## 1. Papers first

Match the **chassis and engine numbers** on the bike with the registration certificate. Check that the tax token and fitness are current.

## 2. Frame and fork

- Look for welding marks or fresh paint near the steering head: signs of an accident.
- Push the front brake and rock the bike: a clunk means worn fork seals or bearings.

## 3. Cold start

Ask the seller **not** to start the bike before you arrive. A cold start tells you more than a warm one.

## 4. Chain and sprockets

Pull the chain away from the rear sprocket. If you can see more than half a tooth, budget for a new chain set.

## 5. Test ride

Shift through every gear, brake hard once, and listen. Then check for oil on the engine afterwards.

> Found something? Use it to negotiate. {{brand}} offers let you propose a price right in the chat.`,
  },
  {
    slug: "first-service-what-to-expect",
    title: "Your bike's first service: what to expect and what it costs",
    categorySlug: "maintenance",
    tags: ["service", "new bikes", "oil change"],
    isFeatured: false,
    publishOffsetDays: -6,
    metaDescription:
      "What happens at a new bike's first service, when to book it and how to avoid paying for extras you don't need.",
    body: `Most manufacturers ask for the first service between **500 and 1,000 km**.

## What is done

1. Engine oil and filter change
2. Chain cleaning, lubrication and adjustment
3. Brake and clutch play check
4. Nut and bolt tightening after the running-in period

## Tips

- Keep the service book stamped: it helps resale value on {{brand}}.
- Ask for the old oil filter back. It shows the work was done.
- Decline "engine flush" add-ons on a new engine.`,
  },
  {
    slug: "monsoon-riding-tips",
    title: "Seven tips for riding safely in the monsoon",
    categorySlug: "riding-and-safety",
    tags: ["safety", "monsoon", "tyres"],
    isFeatured: false,
    publishOffsetDays: -2,
    metaDescription:
      "Tyres, brakes, visibility and waterlogged roads: how to stay upright when the rains arrive.",
    body: `Wet roads cut grip by up to half. Ride for the conditions.

1. **Check tread depth.** Below 2 mm, replace the tyre.
2. **Brake earlier and smoother.** Use both brakes together.
3. **Avoid painted lines and metal covers** when leaning.
4. **Be seen:** reflective jacket and a working tail light.
5. **Never ride through water deeper than your exhaust.**
6. **Dry your brakes** after a flooded stretch with a few light presses.
7. **Lube the chain** after every rainy week.`,
  },
  {
    slug: "how-to-price-your-bike",
    title: "How to price your bike so it sells in a week",
    categorySlug: "buying-guides",
    tags: ["selling", "pricing"],
    isFeatured: false,
    // scheduled: appears automatically in three days
    publishOffsetDays: 3,
    metaDescription:
      "Use comparable listings and the price insight badge to set a price that sells fast without leaving money on the table.",
    body: `A fair price is the fastest way to sell.

## Start from comparable listings

Search the same model and year on {{brand}}. The **price insight** badge on your listing shows whether you are below, at or above the market.

## Leave room to negotiate

Buyers expect to make an offer. Pricing 3–5% above your minimum leaves room without scaring buyers away.

## Refresh, don't repost

If a week passes without chats, lower the price. {{brand}} tells everyone who saved your bike about the price drop.`,
  },
];
