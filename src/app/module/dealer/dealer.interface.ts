import {
  DealerStaffRole,
  InventoryImportStatus,
  ListingCondition,
} from "../../../generated/prisma/enums";
import { TSpecs } from "../vehicleType/vehicleType.interface";

// ============================================
// Storefront
// ============================================

// one row per open day, local wall time (config.timezone)
export interface IOpeningHour {
  dayOfWeek: number;
  open: string;
  close: string;
}

export interface ICreateDealerPayload {
  businessName: string;
  tagline?: string;
  description?: string;
  phone?: string;
  email?: string;
  website?: string;
  address?: string;
  division: string;
  district: string;
  area?: string;
  latitude?: number;
  longitude?: number;
  openingHours?: IOpeningHour[];
}

export interface IUpdateDealerPayload {
  slug?: string;
  businessName?: string;
  tagline?: string | null;
  description?: string;
  phone?: string | null;
  email?: string | null;
  website?: string | null;
  address?: string | null;
  division?: string;
  district?: string;
  area?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  openingHours?: IOpeningHour[];
  removeLogo?: boolean;
  removeCover?: boolean;
}

export interface IUpdateDealerStatusPayload {
  isActive: boolean;
  reason?: string;
}

export interface IDealerFiles {
  logo: Express.Multer.File | null;
  cover: Express.Multer.File | null;
}

// ============================================
// Staff
// ============================================

export interface ICreateDealerStaffPayload {
  name: string;
  email: string;
  phone?: string;
  staffRole: DealerStaffRole;
}

export interface IUpdateDealerStaffPayload {
  staffRole?: DealerStaffRole;
  isActive?: boolean;
}

// ============================================
// CSV inventory import
// ============================================

// one valid CSV row, normalised (stored in InventoryImport.rows)
export interface IInventoryImportRow {
  // 2 = the first data row (row 1 is the header), as in a spreadsheet
  row: number;
  brandId: string;
  brandName: string;
  vehicleModelId: string | null;
  modelName: string | null;
  title: string;
  description: string;
  price: number;
  isNegotiable: boolean;
  condition: ListingCondition;
  year: number;
  mileage: number;
  color: string | null;
  division: string;
  district: string;
  area: string | null;
  specs: TSpecs;
  imageUrls: string[];
}

export interface IInventoryImportError {
  row: number;
  field: string;
  message: string;
}

export interface IInventoryImportWarning {
  row: number;
  message: string;
}

export interface ICreateInventoryImportPayload {
  vehicleTypeId: string;
}

// BullMQ job payload (inventory-import queue)
export interface IInventoryImportJob {
  importId: string;
}

// event payload (appEvents)
export interface IInventoryImportFinishedEvent {
  importId: string;
  dealerId: string;
  createdById: string;
  fileName: string;
  status: InventoryImportStatus;
  createdCount: number;
  failedCount: number;
}
