import {
  BannerPlacement,
  ContentStatus,
  HomeSectionType,
} from "../../../generated/prisma/enums";

// ============================================
// Banners
// ============================================

export interface ICreateBannerPayload {
  title: string;
  subtitle?: string;
  ctaLabel?: string;
  ctaUrl?: string;
  placement: BannerPlacement;
  sortOrder: number;
  isActive: boolean;
  startsAt?: Date | null;
  endsAt?: Date | null;
}

export interface IUpdateBannerPayload {
  title?: string;
  subtitle?: string | null;
  ctaLabel?: string | null;
  ctaUrl?: string | null;
  placement?: BannerPlacement;
  sortOrder?: number;
  isActive?: boolean;
  startsAt?: Date | null;
  endsAt?: Date | null;
  // drop the mobile crop (the desktop image is used everywhere)
  removeMobileImage?: boolean;
}

export interface IBannerFiles {
  image: Express.Multer.File | null;
  mobileImage: Express.Multer.File | null;
}

// ============================================
// Home sections
// ============================================

// the saved search of a QUERY section (a subset of GET /search/listings)
export interface IHomeSectionQuery {
  searchTerm?: string;
  vehicleType?: string;
  brand?: string;
  condition?: string;
  minPrice?: number;
  maxPrice?: number;
  minYear?: number;
  maxYear?: number;
  maxMileage?: number;
  division?: string;
  district?: string;
  sortBy?: string;
}

export interface ICreateHomeSectionPayload {
  title: string;
  subtitle?: string;
  type: HomeSectionType;
  listingIds: string[];
  query?: IHomeSectionQuery | null;
  itemLimit: number;
  sortOrder: number;
  isActive: boolean;
  startsAt?: Date | null;
  endsAt?: Date | null;
}

export interface IUpdateHomeSectionPayload {
  title?: string;
  subtitle?: string | null;
  type?: HomeSectionType;
  listingIds?: string[];
  query?: IHomeSectionQuery | null;
  itemLimit?: number;
  sortOrder?: number;
  isActive?: boolean;
  startsAt?: Date | null;
  endsAt?: Date | null;
}

// ============================================
// Pages
// ============================================

export interface ICreateCmsPagePayload {
  title: string;
  slug?: string;
  body: string;
  status: ContentStatus;
  showInFooter: boolean;
  sortOrder: number;
  metaTitle?: string;
  metaDescription?: string;
  ogImageUrl?: string;
  noIndex: boolean;
}

export interface IUpdateCmsPagePayload {
  title?: string;
  slug?: string;
  body?: string;
  status?: ContentStatus;
  showInFooter?: boolean;
  sortOrder?: number;
  metaTitle?: string | null;
  metaDescription?: string | null;
  ogImageUrl?: string | null;
  noIndex?: boolean;
}
