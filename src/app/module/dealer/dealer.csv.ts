import { parse } from "csv-parse/sync";
import { ListingCondition } from "../../../generated/prisma/enums";
import { BD_DIVISIONS } from "../../helper/bdLocations";
import { validateSpecs } from "../../helper/buildDynamicSpecSchema";
import { LISTING_LIMITS } from "../listing/listing.validation";
import {
  IVehicleAttribute,
  TSpecValue,
} from "../vehicleType/vehicleType.interface";
import { IInventoryImportError, IInventoryImportRow } from "./dealer.interface";

/*
 * CSV inventory import (pure, unit-tested).
 * Columns: the fixed listing fields below, then one "spec.<key>" column per
 * attribute of the chosen vehicle type. Header names are case-insensitive.
 * Every row becomes a DRAFT listing; photos and completeness are checked on
 * submit, like the listing wizard.
 */

export const MAX_IMAGE_URLS_PER_ROW = 10;

export const SPEC_COLUMN_PREFIX = "spec.";

type TColumnGuide = {
  name: string;
  required: boolean;
  description: string;
  example: string;
  options?: string[];
};

export const FIXED_COLUMNS: TColumnGuide[] = [
  {
    name: "brand",
    required: true,
    description: "Brand name or slug, as in the catalog",
    example: "Yamaha",
  },
  {
    name: "model",
    required: false,
    description: "Model name or slug of that brand (empty if not listed)",
    example: "R15 V4",
  },
  {
    name: "year",
    required: true,
    description: "Model year",
    example: "2023",
  },
  {
    name: "price",
    required: true,
    description: `Asking price, at least ${LISTING_LIMITS.priceMin} (commas are fine)`,
    example: "4,95,000",
  },
  {
    name: "title",
    required: false,
    description: `${LISTING_LIMITS.titleMin}–${LISTING_LIMITS.titleMax} characters. Empty = "Brand Model Year"`,
    example: "Yamaha R15 V4 2023, single owner",
  },
  {
    name: "condition",
    required: false,
    description: "NEW, USED or RECONDITIONED (default USED)",
    example: "USED",
    options: Object.values(ListingCondition),
  },
  {
    name: "mileage",
    required: false,
    description: "Kilometres driven (default 0)",
    example: "8500",
  },
  {
    name: "negotiable",
    required: false,
    description: "yes or no (default no)",
    example: "yes",
  },
  {
    name: "color",
    required: false,
    description: "Up to 30 characters",
    example: "Racing Blue",
  },
  {
    name: "description",
    required: false,
    description: `Up to ${LISTING_LIMITS.descriptionMax} characters`,
    example: "Serviced at the showroom every 3,000 km.",
  },
  {
    name: "district",
    required: false,
    description: "District name. Empty = your storefront's district",
    example: "Dhaka",
  },
  {
    name: "area",
    required: false,
    description: "Area or neighbourhood",
    example: "Tejgaon",
  },
  {
    name: "imageUrls",
    required: false,
    description: `Up to ${MAX_IMAGE_URLS_PER_ROW} https image links, separated by | or spaces. The first is the cover`,
    example:
      "https://example.com/r15-front.jpg | https://example.com/r15-side.jpg",
  },
];

const specExample = (attribute: IVehicleAttribute) => {
  switch (attribute.type) {
    case "NUMBER":
      return String(attribute.min ?? 150);
    case "BOOLEAN":
      return "yes";
    case "SELECT":
      return attribute.options?.[0]?.label ?? "";
    case "MULTI_SELECT":
      return (attribute.options ?? [])
        .slice(0, 2)
        .map((option) => option.label)
        .join(" | ");
    default:
      return "";
  }
};

export const buildColumnGuide = (
  attributes: IVehicleAttribute[],
): TColumnGuide[] => [
  ...FIXED_COLUMNS,
  ...[...attributes]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((attribute) => ({
      name: `${SPEC_COLUMN_PREFIX}${attribute.key}`,
      // drafts may miss required specs; they are required on submit
      required: false,
      description: [
        attribute.label,
        attribute.unit && `in ${attribute.unit}`,
        attribute.type === "MULTI_SELECT" && "several values separated by |",
        attribute.required && "needed before you submit",
      ]
        .filter(Boolean)
        .join(", "),
      example: specExample(attribute),
      ...(attribute.options && {
        options: attribute.options.map((option) => option.label),
      }),
    })),
];

// ============================================
// Writing
// ============================================

// quotes a value when needed; a leading = + - @ is prefixed so spreadsheets never run it
export const toCsvValue = (value: string) => {
  const safe = /^[=+\-@]/.test(value) ? `'${value}` : value;

  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/*
 * Header row only, so nothing in the template is ever imported by mistake.
 * The UTF-8 BOM makes Excel open Bangla text correctly.
 */
export const buildTemplateCsv = (attributes: IVehicleAttribute[]) =>
  `﻿${buildColumnGuide(attributes)
    .map((column) => toCsvValue(column.name))
    .join(",")}\r\n`;

// ============================================
// Reading
// ============================================

export type TParsedCsv =
  | { ok: true; records: { row: number; values: Record<string, string> }[] }
  | { ok: false; message: string };

/*
 * File-level checks: readable CSV, known and required headers, row limit.
 * Header names are matched case-insensitively to the guide's names.
 */
export const parseInventoryCsv = (
  input: Buffer | string,
  attributes: IVehicleAttribute[],
  maxRows: number,
): TParsedCsv => {
  let rows: string[][];

  try {
    rows = parse(input, {
      bom: true,
      trim: true,
      skip_empty_lines: true,
      relax_column_count: true,
    }) as string[][];
  } catch (error) {
    return {
      ok: false,
      message: `The file is not valid CSV: ${(error as Error).message}`,
    };
  }

  if (rows.length === 0) {
    return { ok: false, message: "The file is empty" };
  }

  const knownColumns = new Map(
    buildColumnGuide(attributes).map((column) => [
      column.name.toLowerCase(),
      column.name,
    ]),
  );

  const header = rows[0].map((name) => name.trim());
  const unknown = header.filter(
    (name) => name && !knownColumns.has(name.toLowerCase()),
  );

  if (unknown.length) {
    return {
      ok: false,
      message: `Unknown column(s): ${unknown.join(", ")}. Download the template for this vehicle type.`,
    };
  }

  const columns = header.map((name) => knownColumns.get(name.toLowerCase()));
  const duplicates = columns.filter(
    (name, index) => name && columns.indexOf(name) !== index,
  );

  if (duplicates.length) {
    return {
      ok: false,
      message: `Column(s) appear more than once: ${[...new Set(duplicates)].join(", ")}`,
    };
  }

  const missing = FIXED_COLUMNS.filter(
    (column) => column.required && !columns.includes(column.name),
  ).map((column) => column.name);

  if (missing.length) {
    return {
      ok: false,
      message: `Missing required column(s): ${missing.join(", ")}`,
    };
  }

  const records = rows
    .slice(1)
    .map((cells, index) => {
      const values: Record<string, string> = {};

      columns.forEach((name, column) => {
        if (name) values[name] = (cells[column] ?? "").trim();
      });

      // row 1 is the header, so the first data row is row 2 (as in a spreadsheet)
      return { row: index + 2, values };
    })
    // trailing ",,,," rows from spreadsheet apps
    .filter((record) => Object.values(record.values).some(Boolean));

  if (records.length === 0) {
    return { ok: false, message: "The file has a header but no rows" };
  }

  if (records.length > maxRows) {
    return {
      ok: false,
      message: `At most ${maxRows} rows per file (this one has ${records.length}). Split it into smaller files.`,
    };
  }

  return { ok: true, records };
};

// ============================================
// Row normalisation
// ============================================

export type TBrandLookup = {
  id: string;
  name: string;
  slug: string;
  models: { id: string; name: string; slug: string }[];
};

type TRowContext = {
  brands: TBrandLookup[];
  attributes: IVehicleAttribute[];
  // the storefront's location, used when a row has no district
  fallbackLocation: { division: string; district: string } | null;
  currentYear?: number;
};

const sameText = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

// "4,95,000" / "495000.00" / "৳ 4,95,000" → 495000
export const parseAmount = (value: string) => {
  const cleaned = value.replace(/[,\s৳]/g, "").replace(/^(BDT|Tk\.?)/i, "");

  if (!cleaned || !/^\d+(\.\d+)?$/.test(cleaned)) return null;

  return Number(cleaned);
};

const YES = ["yes", "y", "true", "1"];
const NO = ["no", "n", "false", "0"];

export const parseYesNo = (value: string) => {
  const normalised = value.trim().toLowerCase();

  if (YES.includes(normalised)) return true;
  if (NO.includes(normalised)) return false;

  return null;
};

export const findDistrictByName = (name: string) => {
  for (const division of BD_DIVISIONS) {
    const district = division.districts.find((item) =>
      sameText(item.name, name),
    );

    if (district) return { division: division.name, district: district.name };
  }

  return null;
};

export const splitList = (value: string) =>
  value
    .split(/[|;\n]+|\s+(?=https?:\/\/)/)
    .map((item) => item.trim())
    .filter(Boolean);

const toOptionValue = (attribute: IVehicleAttribute, raw: string) =>
  attribute.options?.find(
    (option) => sameText(option.value, raw) || sameText(option.label, raw),
  )?.value ?? raw;

/*
 * Turns spreadsheet text into the values validateSpecs expects:
 * option labels → option values, yes/no → booleans, "a | b" → lists.
 */
const toSpecInput = (attribute: IVehicleAttribute, raw: string): TSpecValue => {
  switch (attribute.type) {
    case "BOOLEAN": {
      const parsed = parseYesNo(raw);

      return parsed === null ? raw : parsed;
    }
    case "NUMBER":
      return raw.replace(/,/g, "");
    case "SELECT":
      return toOptionValue(attribute, raw);
    case "MULTI_SELECT":
      return splitList(raw.replace(/,/g, "|")).map((item) =>
        toOptionValue(attribute, item),
      );
    default:
      return raw;
  }
};

const isHttpsUrl = (value: string) => {
  try {
    const url = new URL(value);

    return url.protocol === "https:" && value.length <= 500;
  } catch {
    return false;
  }
};

export type TRowResult =
  | { ok: true; row: IInventoryImportRow }
  | { ok: false; errors: IInventoryImportError[] };

export const normalizeInventoryRow = (
  record: { row: number; values: Record<string, string> },
  context: TRowContext,
): TRowResult => {
  const { row, values } = record;
  const errors: IInventoryImportError[] = [];
  const fail = (field: string, message: string) =>
    errors.push({ row, field, message });
  const get = (name: string) => values[name] ?? "";

  // ---- brand & model ----
  const brandText = get("brand");
  const brand = brandText
    ? context.brands.find(
        (item) =>
          sameText(item.name, brandText) || sameText(item.slug, brandText),
      )
    : undefined;

  if (!brandText) fail("brand", "Brand is required");
  else if (!brand) {
    fail("brand", `"${brandText}" is not a brand for this vehicle type`);
  }

  const modelText = get("model");
  const model =
    brand && modelText
      ? brand.models.find(
          (item) =>
            sameText(item.name, modelText) || sameText(item.slug, modelText),
        )
      : undefined;

  if (brand && modelText && !model) {
    fail("model", `"${modelText}" is not a ${brand.name} model`);
  }

  // ---- numbers ----
  const currentYear = context.currentYear ?? new Date().getFullYear();
  const year = Number(get("year"));

  if (!get("year")) fail("year", "Year is required");
  else if (!Number.isInteger(year) || year < 1950 || year > currentYear + 1) {
    fail("year", `Year must be a whole number from 1950 to ${currentYear + 1}`);
  }

  const price = parseAmount(get("price"));

  if (!get("price")) fail("price", "Price is required");
  else if (price === null) fail("price", "Price must be a number");
  else if (price < LISTING_LIMITS.priceMin) {
    fail("price", `Price must be at least ${LISTING_LIMITS.priceMin}`);
  } else if (price > LISTING_LIMITS.priceMax) {
    fail("price", "Price is too high");
  }

  const mileage = get("mileage") ? parseAmount(get("mileage")) : 0;

  if (mileage === null || !Number.isInteger(mileage)) {
    fail("mileage", "Mileage must be a whole number of kilometres");
  } else if (mileage > LISTING_LIMITS.mileageMax) {
    fail("mileage", "Mileage is too high");
  }

  // ---- choices ----
  const conditionText = get("condition").toUpperCase();
  const condition = (conditionText ||
    ListingCondition.USED) as ListingCondition;

  if (!Object.values(ListingCondition).includes(condition)) {
    fail("condition", "Condition must be NEW, USED or RECONDITIONED");
  }

  const negotiable = get("negotiable") ? parseYesNo(get("negotiable")) : false;

  if (negotiable === null) fail("negotiable", "Negotiable must be yes or no");

  // ---- text ----
  const title = get("title");

  if (
    title &&
    (title.length < LISTING_LIMITS.titleMin ||
      title.length > LISTING_LIMITS.titleMax)
  ) {
    fail(
      "title",
      `Title must be ${LISTING_LIMITS.titleMin}–${LISTING_LIMITS.titleMax} characters`,
    );
  }

  const description = get("description");

  if (description.length > LISTING_LIMITS.descriptionMax) {
    fail(
      "description",
      `Description must be at most ${LISTING_LIMITS.descriptionMax} characters`,
    );
  }

  const color = get("color");

  if (color.length > 30) fail("color", "Color must be at most 30 characters");

  const area = get("area");

  if (area.length > 100) fail("area", "Area must be at most 100 characters");

  // ---- location ----
  const districtText = get("district");
  const location = districtText
    ? findDistrictByName(districtText)
    : context.fallbackLocation;

  if (districtText && !location) {
    fail("district", `"${districtText}" is not a district of Bangladesh`);
  }

  // ---- images ----
  const imageUrls = splitList(get("imageUrls"));

  if (imageUrls.length > MAX_IMAGE_URLS_PER_ROW) {
    fail("imageUrls", `At most ${MAX_IMAGE_URLS_PER_ROW} image links per row`);
  }

  const badUrl = imageUrls.find((url) => !isHttpsUrl(url));

  if (badUrl) fail("imageUrls", `Not an https link: ${badUrl.slice(0, 80)}`);

  // ---- specs (partial: drafts may be incomplete) ----
  const specInput: Record<string, TSpecValue> = {};

  for (const attribute of context.attributes) {
    const raw = get(`${SPEC_COLUMN_PREFIX}${attribute.key}`);

    if (raw) specInput[attribute.key] = toSpecInput(attribute, raw);
  }

  const specs = validateSpecs(context.attributes, specInput, { partial: true });

  if (!specs.success) fail("specs", specs.message);

  if (errors.length || !brand || !specs.success || price === null) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    row: {
      row,
      brandId: brand.id,
      brandName: brand.name,
      vehicleModelId: model?.id ?? null,
      modelName: model?.name ?? null,
      title: title || [brand.name, model?.name, year].filter(Boolean).join(" "),
      description,
      price,
      isNegotiable: Boolean(negotiable),
      condition,
      year,
      mileage: mileage ?? 0,
      color: color || null,
      division: location?.division ?? "",
      district: location?.district ?? "",
      area: area || null,
      specs: specs.data,
      imageUrls,
    },
  };
};
