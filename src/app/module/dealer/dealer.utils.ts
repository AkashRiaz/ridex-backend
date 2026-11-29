import { Role, UserStatus } from "../../../generated/prisma/enums";
import { config } from "../../config";
import {
  dayOfWeekOf,
  timeToMinutes,
  toLocalDateKey,
} from "../../helper/timeZone";
import { IOpeningHour } from "./dealer.interface";

// ============================================
// Constants
// ============================================

// dealer-side dashboards: the owner and their staff
export const DEALER_SIDE_ROLES: Role[] = [Role.DEALER, Role.DEALER_STAFF];

export const DEALER_ADMIN_ROLES: Role[] = [Role.SUPER_ADMIN, Role.ADMIN];

export const DEALER_STAFF_VIEW_ROLES: Role[] = [
  Role.SUPER_ADMIN,
  Role.ADMIN,
  Role.MODERATOR,
];

export const SLUG_MIN = 3;

export const SLUG_MAX = 60;

export const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// would clash with /dealers/<path> routes or read as official pages
export const RESERVED_DEALER_SLUGS = [
  "me",
  "admin",
  "new",
  "create",
  "edit",
  "settings",
  "dashboard",
  "api",
  "ridex",
  "official",
  "support",
  "help",
];

export const isReservedDealerSlug = (slug: string) =>
  RESERVED_DEALER_SLUGS.includes(slug) ||
  slug.includes(config.app_name.toLowerCase());

// ============================================
// Visibility (pure, unit-tested)
// ============================================

/*
 * A storefront is public while an admin has not suspended it and the
 * owner can sell (an unverified dealer is PENDING until approved).
 */
export const isStorefrontPublic = (dealer: {
  isActive: boolean;
  owner: { status: UserStatus; isDeleted: boolean };
}) =>
  dealer.isActive &&
  !dealer.owner.isDeleted &&
  dealer.owner.status === UserStatus.ACTIVE;

export type TFollowRuleResult =
  | { allowed: true }
  | { allowed: false; reason: string };

/*
 * Anyone signed in may follow, except the dealer's own team.
 */
export const evaluateFollow = (input: {
  userId: string;
  ownerId: string;
  staffUserIds: string[];
}): TFollowRuleResult => {
  if (input.userId === input.ownerId) {
    return { allowed: false, reason: "You cannot follow your own storefront" };
  }

  if (input.staffUserIds.includes(input.userId)) {
    return {
      allowed: false,
      reason: "Staff cannot follow the dealer they work for",
    };
  }

  return { allowed: true };
};

export const canAddStaff = (
  currentCount: number,
  max = config.dealer_max_staff,
) => currentCount < max;

// ============================================
// Opening hours (pure, unit-tested)
// ============================================

export const DAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

export const parseOpeningHours = (value: unknown): IOpeningHour[] =>
  Array.isArray(value)
    ? (value as IOpeningHour[])
        .filter(
          (item) =>
            item &&
            Number.isInteger(item.dayOfWeek) &&
            typeof item.open === "string" &&
            typeof item.close === "string",
        )
        .sort((a, b) => a.dayOfWeek - b.dayOfWeek)
    : [];

// "HH:mm" of an instant in the given time zone
export const toLocalTime = (date: Date, timeZone = config.timezone) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);

/*
 * Open right now, in the app's time zone. Closing time is exclusive.
 */
export const isOpenAt = (
  hours: IOpeningHour[],
  now: Date,
  timeZone = config.timezone,
) => {
  const day = dayOfWeekOf(toLocalDateKey(now, timeZone));
  const minutes = timeToMinutes(toLocalTime(now, timeZone));
  const today = hours.find((item) => item.dayOfWeek === day);

  return Boolean(
    today &&
      minutes >= timeToMinutes(today.open) &&
      minutes < timeToMinutes(today.close),
  );
};

// ============================================
// Copy
// ============================================

export const dealerStorefrontPath = (slug: string) => `/dealers/${slug}`;
