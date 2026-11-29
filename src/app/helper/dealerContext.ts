import httpStatus from "http-status";
import { DealerStaffRole, Role } from "../../generated/prisma/enums";
import { prisma } from "../lib/prisma";
import { RequestUser } from "../middleware/checkAuth";
import { AppError } from "../utils/AppError";

/*
 * Who a dealer-side request acts for.
 * - DEALER: the owner. dealerId is null until the storefront is set up.
 * - DEALER_STAFF: an active member of exactly one dealer.
 * Dealer listings stay owned by the owner (Listing.sellerId = ownerId).
 */
export type TDealerContext = {
  dealerId: string | null;
  ownerId: string;
  // null for the owner
  staffRole: DealerStaffRole | null;
  isOwner: boolean;
};

export const resolveDealerContext = async (
  user: RequestUser,
): Promise<TDealerContext> => {
  if (user.role === Role.DEALER) {
    const dealer = await prisma.dealer.findUnique({
      where: { ownerId: user.userId },
      select: { id: true },
    });

    return {
      dealerId: dealer?.id ?? null,
      ownerId: user.userId,
      staffRole: null,
      isOwner: true,
    };
  }

  if (user.role === Role.DEALER_STAFF) {
    const membership = await prisma.dealerStaff.findUnique({
      where: { userId: user.userId },
      select: {
        isActive: true,
        staffRole: true,
        dealer: { select: { id: true, ownerId: true } },
      },
    });

    if (!membership?.isActive) {
      throw new AppError(
        httpStatus.FORBIDDEN,
        "Your staff account is not linked to an active dealer",
      );
    }

    return {
      dealerId: membership.dealer.id,
      ownerId: membership.dealer.ownerId,
      staffRole: membership.staffRole,
      isOwner: false,
    };
  }

  throw new AppError(
    httpStatus.FORBIDDEN,
    "Only dealers and their staff can do this",
  );
};

/*
 * The owner, or a staff member with one of the given roles.
 */
export const canActAs = (
  context: TDealerContext,
  staffRoles: DealerStaffRole[] = [DealerStaffRole.MANAGER],
) =>
  context.isOwner ||
  Boolean(context.staffRole && staffRoles.includes(context.staffRole));

export const assertDealerPermission = (
  context: TDealerContext,
  staffRoles: DealerStaffRole[] = [DealerStaffRole.MANAGER],
) => {
  if (!canActAs(context, staffRoles)) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "Only the dealer or a manager can do this",
    );
  }
};

export const requireDealerId = (context: TDealerContext) => {
  if (!context.dealerId) {
    throw new AppError(
      httpStatus.CONFLICT,
      "Set up your storefront first (Dashboard → Storefront)",
    );
  }

  return context.dealerId;
};

/*
 * True when the staff user is an active manager of the dealer `ownerId` owns
 * (owner previews of unpublished listings).
 */
export const isDealerManagerOf = async (
  staffUserId: string,
  ownerId: string,
) => {
  const membership = await prisma.dealerStaff.findUnique({
    where: { userId: staffUserId },
    select: {
      isActive: true,
      staffRole: true,
      dealer: { select: { ownerId: true } },
    },
  });

  return Boolean(
    membership?.isActive &&
      membership.staffRole === DealerStaffRole.MANAGER &&
      membership.dealer.ownerId === ownerId,
  );
};

/*
 * The seller id a listing request acts for: the user themselves, or the
 * dealer owner for a manager. Sales staff cannot manage listings.
 */
export const resolveActingSellerId = async (user: RequestUser) => {
  if (user.role !== Role.DEALER_STAFF) return user.userId;

  const context = await resolveDealerContext(user);
  assertDealerPermission(context);

  return context.ownerId;
};
