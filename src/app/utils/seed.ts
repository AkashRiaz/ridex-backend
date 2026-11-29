import bcrypt from "bcrypt";
import {
  AuthProvider,
  BoostType,
  PlanAudience,
  Role,
  UserStatus,
} from "../../generated/prisma/enums";
import { config } from "../config";
import { prisma } from "../lib/prisma";

// ============================================
// Seed Super Admin (runs on every boot, idempotent)
// ============================================

export const seedSuperAdmin = async () => {
  try {
    const isSuperAdminExist = await prisma.user.findFirst({
      where: {
        role: Role.SUPER_ADMIN,
      },
    });

    if (isSuperAdminExist) {
      console.log("Super Admin Already Exists!");
      return;
    }

    const name = config.super_admin_name;
    const email = config.super_admin_email;
    const password = config.super_admin_password;

    if (!name || !email || !password) {
      throw new Error(
        "Super Admin Name, Email, Password Missing In Env File!!!",
      );
    }

    const hashedPassword = await bcrypt.hash(
      password,
      Number(config.bcrypt_salt_rounds),
    );

    const superAdmin = await prisma.user.create({
      data: {
        name,
        email: email.trim().toLowerCase(),
        password: hashedPassword,
        role: Role.SUPER_ADMIN,
        authProvider: AuthProvider.CREDENTIALS,
        status: UserStatus.ACTIVE,
        needPasswordChange: false,
        emailVerified: true,
      },
    });

    console.log("Super Admin Created:", superAdmin.email);
  } catch (error) {
    console.log("Error Seeding Super Admin:", error);
  }
};

// ============================================
// Billing catalog (runs on every boot, idempotent)
// ============================================

/*
 * Admins own the catalog: plans and boost packages are only created when
 * their table is empty, so edits and deletions are never undone on boot.
 */
const DEFAULT_PLANS = [
  {
    code: "FREE",
    name: "Free",
    description: "For private sellers getting started.",
    audience: PlanAudience.SELLER,
    priceMonthly: 0,
    priceYearly: 0,
    maxActiveListings: 3,
    featuredCredits: 0,
    topSearchCredits: 0,
    maxDealerStaff: null,
    perks: ["3 active listings", "Chat, offers and test rides"],
    isDefault: true,
    sortOrder: 0,
  },
  {
    code: "PRO",
    name: "Pro",
    description: "For sellers with several bikes on sale.",
    audience: PlanAudience.SELLER,
    priceMonthly: 499,
    priceYearly: 4990,
    maxActiveListings: 15,
    featuredCredits: 2,
    topSearchCredits: 2,
    maxDealerStaff: null,
    perks: [
      "15 active listings",
      "2 Featured boosts every month",
      "2 Top-of-search boosts every month",
    ],
    isDefault: false,
    sortOrder: 1,
  },
  {
    code: "DEALER_STARTER",
    name: "Dealer Starter",
    description: "Every dealer storefront starts here.",
    audience: PlanAudience.DEALER,
    priceMonthly: 0,
    priceYearly: 0,
    maxActiveListings: 10,
    featuredCredits: 0,
    topSearchCredits: 0,
    maxDealerStaff: 2,
    perks: [
      "10 active listings",
      "2 staff accounts",
      "Storefront and lead CRM",
    ],
    isDefault: true,
    sortOrder: 0,
  },
  {
    code: "DEALER",
    name: "Dealer",
    description: "For showrooms with a full inventory.",
    audience: PlanAudience.DEALER,
    priceMonthly: 2499,
    priceYearly: 24990,
    maxActiveListings: 200,
    featuredCredits: 10,
    topSearchCredits: 10,
    maxDealerStaff: 10,
    perks: [
      "200 active listings",
      "10 staff accounts",
      "10 Featured + 10 Top-of-search boosts every month",
      "CSV bulk upload",
    ],
    isDefault: false,
    sortOrder: 1,
  },
];

const DEFAULT_BOOST_PACKAGES = [
  {
    name: "Featured, 7 days",
    description: "Homepage featured row and a Featured badge.",
    type: BoostType.FEATURED,
    durationDays: 7,
    price: 299,
    sortOrder: 0,
  },
  {
    name: "Featured, 15 days",
    description: "Homepage featured row and a Featured badge.",
    type: BoostType.FEATURED,
    durationDays: 15,
    price: 549,
    sortOrder: 1,
  },
  {
    name: "Top of search, 7 days",
    description: "A sponsored slot above matching search results.",
    type: BoostType.TOP_SEARCH,
    durationDays: 7,
    price: 199,
    sortOrder: 0,
  },
  {
    name: "Top of search, 15 days",
    description: "A sponsored slot above matching search results.",
    type: BoostType.TOP_SEARCH,
    durationDays: 15,
    price: 349,
    sortOrder: 1,
  },
];

export const seedBillingCatalog = async () => {
  try {
    if ((await prisma.plan.count()) === 0) {
      await prisma.plan.createMany({ data: DEFAULT_PLANS });
      console.log(`Default plans created: ${DEFAULT_PLANS.length}`);
    }

    if ((await prisma.boostPackage.count()) === 0) {
      await prisma.boostPackage.createMany({ data: DEFAULT_BOOST_PACKAGES });
      console.log(
        `Default boost packages created: ${DEFAULT_BOOST_PACKAGES.length}`,
      );
    }
  } catch (error) {
    console.log("Error Seeding Billing Catalog:", error);
  }
};
