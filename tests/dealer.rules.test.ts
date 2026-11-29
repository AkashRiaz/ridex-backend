import { describe, expect, it } from "vitest";
import {
  TBrandLookup,
  buildColumnGuide,
  buildTemplateCsv,
  findDistrictByName,
  normalizeInventoryRow,
  parseAmount,
  parseInventoryCsv,
  parseYesNo,
  splitList,
  toCsvValue,
} from "../src/app/module/dealer/dealer.csv";
import {
  canAddStaff,
  evaluateFollow,
  isOpenAt,
  isReservedDealerSlug,
  isStorefrontPublic,
  parseOpeningHours,
} from "../src/app/module/dealer/dealer.utils";
import {
  CreateDealerStaffZodSchema,
  CreateDealerZodSchema,
  UpdateDealerStatusZodSchema,
  UpdateDealerZodSchema,
} from "../src/app/module/dealer/dealer.validation";
import { canActAs } from "../src/app/helper/dealerContext";
import { IVehicleAttribute } from "../src/app/module/vehicleType/vehicleType.interface";

const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const STAFF_ID = "22222222-2222-4222-8222-222222222222";
const BUYER_ID = "33333333-3333-4333-8333-333333333333";

const attributes: IVehicleAttribute[] = [
  {
    key: "engineCc",
    label: "Engine",
    type: "NUMBER",
    unit: "cc",
    min: 50,
    max: 2000,
    required: true,
    filterable: true,
    showInCard: true,
    group: "Engine",
    sortOrder: 1,
  },
  {
    key: "abs",
    label: "ABS",
    type: "SELECT",
    options: [
      { value: "single", label: "Single channel" },
      { value: "dual", label: "Dual channel" },
      { value: "none", label: "None" },
    ],
    required: false,
    filterable: true,
    showInCard: false,
    group: "Safety",
    sortOrder: 2,
  },
  {
    key: "features",
    label: "Features",
    type: "MULTI_SELECT",
    options: [
      { value: "usb", label: "USB charger" },
      { value: "led", label: "LED lights" },
    ],
    required: false,
    filterable: false,
    showInCard: false,
    group: "Comfort",
    sortOrder: 3,
  },
  {
    key: "selfStart",
    label: "Self start",
    type: "BOOLEAN",
    required: false,
    filterable: false,
    showInCard: false,
    group: "Engine",
    sortOrder: 4,
  },
];

const brands: TBrandLookup[] = [
  {
    id: "b-yamaha",
    name: "Yamaha",
    slug: "yamaha",
    models: [{ id: "m-r15", name: "R15 V4", slug: "r15-v4" }],
  },
  { id: "b-bajaj", name: "Bajaj", slug: "bajaj", models: [] },
];

const context = {
  brands,
  attributes,
  fallbackLocation: { division: "Dhaka", district: "Dhaka" },
  currentYear: 2026,
};

const record = (values: Record<string, string>, row = 2) => ({ row, values });

// ============================================
// Storefront rules
// ============================================

describe("storefront visibility", () => {
  const owner = { status: "ACTIVE" as const, isDeleted: false };

  it("is public while active and the owner can sell", () => {
    expect(isStorefrontPublic({ isActive: true, owner })).toBe(true);
  });

  it("is hidden when suspended, or the owner is pending, blocked or deleted", () => {
    expect(isStorefrontPublic({ isActive: false, owner })).toBe(false);
    expect(
      isStorefrontPublic({
        isActive: true,
        owner: { ...owner, status: "PENDING" },
      }),
    ).toBe(false);
    expect(
      isStorefrontPublic({
        isActive: true,
        owner: { ...owner, status: "BLOCKED" },
      }),
    ).toBe(false);
    expect(
      isStorefrontPublic({
        isActive: true,
        owner: { ...owner, isDeleted: true },
      }),
    ).toBe(false);
  });

  it("reserves route words and the brand name in slugs", () => {
    expect(isReservedDealerSlug("me")).toBe(true);
    expect(isReservedDealerSlug("admin")).toBe(true);
    expect(isReservedDealerSlug("ridex-official-store")).toBe(true);
    expect(isReservedDealerSlug("new-age-motors")).toBe(false);
    expect(isReservedDealerSlug("demo-motors")).toBe(false);
  });
});

describe("followers", () => {
  it("lets anyone follow except the owner and their staff", () => {
    const input = { ownerId: OWNER_ID, staffUserIds: [STAFF_ID] };

    expect(evaluateFollow({ ...input, userId: BUYER_ID }).allowed).toBe(true);
    expect(evaluateFollow({ ...input, userId: OWNER_ID }).allowed).toBe(false);
    expect(evaluateFollow({ ...input, userId: STAFF_ID }).allowed).toBe(false);
  });
});

describe("staff", () => {
  it("caps the number of staff accounts", () => {
    expect(canAddStaff(9, 10)).toBe(true);
    expect(canAddStaff(10, 10)).toBe(false);
  });

  it("gives managers inventory rights and keeps sales staff out", () => {
    const owner = {
      dealerId: "d",
      ownerId: OWNER_ID,
      staffRole: null,
      isOwner: true,
    };

    expect(canActAs(owner)).toBe(true);
    expect(canActAs({ ...owner, isOwner: false, staffRole: "MANAGER" })).toBe(
      true,
    );
    expect(canActAs({ ...owner, isOwner: false, staffRole: "SALES" })).toBe(
      false,
    );
    expect(
      canActAs({ ...owner, isOwner: false, staffRole: "SALES" }, [
        "MANAGER",
        "SALES",
      ]),
    ).toBe(true);
  });
});

describe("opening hours", () => {
  // Saturday 21 Nov 2026, local time in Asia/Dhaka (UTC+6)
  const saturday = (time: string) => new Date(`2026-11-21T${time}:00+06:00`);
  const hours = parseOpeningHours([
    { dayOfWeek: 6, open: "10:00", close: "20:00" },
    { dayOfWeek: 0, open: "10:00", close: "18:00" },
  ]);

  it("sorts and keeps valid rows only", () => {
    expect(hours.map((hour) => hour.dayOfWeek)).toEqual([0, 6]);
    expect(parseOpeningHours("nope")).toEqual([]);
    expect(parseOpeningHours([{ dayOfWeek: "x" }])).toEqual([]);
  });

  it("is open between opening and closing time (closing exclusive)", () => {
    expect(isOpenAt(hours, saturday("09:59"), "Asia/Dhaka")).toBe(false);
    expect(isOpenAt(hours, saturday("10:00"), "Asia/Dhaka")).toBe(true);
    expect(isOpenAt(hours, saturday("19:59"), "Asia/Dhaka")).toBe(true);
    expect(isOpenAt(hours, saturday("20:00"), "Asia/Dhaka")).toBe(false);
  });

  it("is closed on days without a row", () => {
    // Monday 23 Nov 2026, noon in Dhaka
    expect(
      isOpenAt(hours, new Date("2026-11-23T12:00:00+06:00"), "Asia/Dhaka"),
    ).toBe(false);
  });
});

describe("storefront validation", () => {
  const valid = {
    businessName: "Demo Motors",
    division: "Dhaka",
    district: "Dhaka",
    openingHours: [{ dayOfWeek: 6, open: "10:00", close: "20:00" }],
  };

  it("accepts a minimal storefront", () => {
    expect(CreateDealerZodSchema.safeParse(valid).success).toBe(true);
  });

  it("rejects closing before opening and repeated days", () => {
    expect(
      CreateDealerZodSchema.safeParse({
        ...valid,
        openingHours: [{ dayOfWeek: 1, open: "18:00", close: "10:00" }],
      }).success,
    ).toBe(false);
    expect(
      CreateDealerZodSchema.safeParse({
        ...valid,
        openingHours: [
          { dayOfWeek: 1, open: "10:00", close: "12:00" },
          { dayOfWeek: 1, open: "14:00", close: "18:00" },
        ],
      }).success,
    ).toBe(false);
  });

  it("checks slug format and pairs division with district", () => {
    expect(
      UpdateDealerZodSchema.safeParse({ slug: "Demo-Motors" }).success,
    ).toBe(true);
    expect(
      UpdateDealerZodSchema.safeParse({ slug: "demo--motors" }).success,
    ).toBe(false);
    expect(UpdateDealerZodSchema.safeParse({ slug: "ab" }).success).toBe(false);
    expect(UpdateDealerZodSchema.safeParse({ division: "Dhaka" }).success).toBe(
      false,
    );
  });

  it("needs a reason to suspend", () => {
    expect(
      UpdateDealerStatusZodSchema.safeParse({ isActive: false }).success,
    ).toBe(false);
    expect(
      UpdateDealerStatusZodSchema.safeParse({
        isActive: false,
        reason: "Fake stock",
      }).success,
    ).toBe(true);
    expect(
      UpdateDealerStatusZodSchema.safeParse({ isActive: true }).success,
    ).toBe(true);
  });

  it("defaults new staff to SALES", () => {
    const result = CreateDealerStaffZodSchema.safeParse({
      name: "Rafi",
      email: "Rafi@Example.com",
    });

    expect(result.success && result.data.staffRole).toBe("SALES");
    expect(result.success && result.data.email).toBe("rafi@example.com");
  });
});

// ============================================
// CSV template and parsing
// ============================================

describe("CSV template", () => {
  it("lists fixed columns, then one spec column per attribute in order", () => {
    const names = buildColumnGuide(attributes).map((column) => column.name);

    expect(names.slice(0, 3)).toEqual(["brand", "model", "year"]);
    expect(names.slice(-4)).toEqual([
      "spec.engineCc",
      "spec.abs",
      "spec.features",
      "spec.selfStart",
    ]);
  });

  it("is a header row only, with a BOM for Excel", () => {
    const csv = buildTemplateCsv(attributes);

    expect(csv.startsWith("﻿brand,model,year,price")).toBe(true);
    expect(csv.trim().split("\r\n")).toHaveLength(1);
  });

  it("quotes values and defuses spreadsheet formulas", () => {
    expect(toCsvValue('a "b", c')).toBe('"a ""b"", c"');
    expect(toCsvValue("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(toCsvValue("plain")).toBe("plain");
  });
});

describe("parseInventoryCsv", () => {
  const header = "Brand,Model,Year,Price,spec.engineCc";

  it("reads rows with case-insensitive headers and spreadsheet row numbers", () => {
    const parsed = parseInventoryCsv(
      `﻿${header}\nYamaha,R15 V4,2023,"4,95,000",155\n,,,,\n`,
      attributes,
      500,
    );

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.records).toHaveLength(1);
    expect(parsed.records[0].row).toBe(2);
    expect(parsed.records[0].values).toMatchObject({
      brand: "Yamaha",
      price: "4,95,000",
      "spec.engineCc": "155",
    });
  });

  it("rejects unknown, duplicate and missing columns", () => {
    expect(
      parseInventoryCsv("brand,year,price,colour\n", attributes, 500),
    ).toMatchObject({
      ok: false,
    });
    expect(
      parseInventoryCsv("brand,year,price,Brand\nA,2020,1\n", attributes, 500),
    ).toMatchObject({ ok: false });

    const missing = parseInventoryCsv(
      "brand,year\nYamaha,2020\n",
      attributes,
      500,
    );
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.message).toContain("price");
  });

  it("rejects empty files and too many rows", () => {
    expect(parseInventoryCsv("", attributes, 500).ok).toBe(false);
    expect(parseInventoryCsv(`${header}\n`, attributes, 500).ok).toBe(false);
    expect(
      parseInventoryCsv(
        `${header}\nA,,2020,1000,\nB,,2020,1000,\n`,
        attributes,
        1,
      ).ok,
    ).toBe(false);
  });
});

describe("normalizeInventoryRow", () => {
  it("normalises a full row", () => {
    const result = normalizeInventoryRow(
      record({
        brand: "yamaha",
        model: "r15-v4",
        year: "2023",
        price: "৳ 4,95,000",
        condition: "used",
        mileage: "8,500",
        negotiable: "Yes",
        district: "chattogram",
        "spec.engineCc": "155",
        "spec.abs": "Dual channel",
        "spec.features": "USB charger, LED lights",
        "spec.selfStart": "yes",
        imageUrls:
          "https://img.example.com/a.jpg | https://img.example.com/b.jpg",
      }),
      context,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.row).toMatchObject({
      brandId: "b-yamaha",
      brandName: "Yamaha",
      vehicleModelId: "m-r15",
      title: "Yamaha R15 V4 2023",
      price: 495000,
      mileage: 8500,
      isNegotiable: true,
      condition: "USED",
      division: "Chattogram",
      district: "Chattogram",
      specs: {
        engineCc: 155,
        abs: "dual",
        features: ["usb", "led"],
        selfStart: true,
      },
    });
    expect(result.row.imageUrls).toHaveLength(2);
  });

  it("falls back to the storefront district and default values", () => {
    const result = normalizeInventoryRow(
      record({ brand: "Bajaj", year: "2021", price: "250000" }),
      context,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.row).toMatchObject({
      vehicleModelId: null,
      title: "Bajaj 2021",
      condition: "USED",
      mileage: 0,
      isNegotiable: false,
      district: "Dhaka",
      specs: {},
    });
  });

  it("reports every problem in a row with its field", () => {
    const result = normalizeInventoryRow(
      record(
        {
          brand: "Honda",
          year: "1900",
          price: "cheap",
          condition: "MINT",
          negotiable: "maybe",
          district: "Atlantis",
          imageUrls: "http://insecure.example.com/a.jpg",
          "spec.engineCc": "9000",
        },
        7,
      ),
      context,
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    const fields = result.errors.map((error) => error.field);
    expect(fields).toEqual(
      expect.arrayContaining([
        "brand",
        "year",
        "price",
        "condition",
        "negotiable",
        "district",
        "imageUrls",
        "specs",
      ]),
    );
    expect(result.errors.every((error) => error.row === 7)).toBe(true);
  });

  it("rejects a model of another brand and too-short titles", () => {
    const result = normalizeInventoryRow(
      record({
        brand: "Bajaj",
        model: "R15 V4",
        year: "2022",
        price: "200000",
        title: "Bike",
      }),
      context,
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map((error) => error.field)).toEqual([
      "model",
      "title",
    ]);
  });

  it("allows missing required specs (drafts are checked on submit)", () => {
    const result = normalizeInventoryRow(
      record({ brand: "Yamaha", year: "2022", price: "300000" }),
      context,
    );

    expect(result.ok).toBe(true);
  });
});

describe("CSV value helpers", () => {
  it("parses amounts with commas and currency", () => {
    expect(parseAmount("4,95,000")).toBe(495000);
    expect(parseAmount("BDT 1200.50")).toBe(1200.5);
    expect(parseAmount("12k")).toBeNull();
    expect(parseAmount("")).toBeNull();
  });

  it("reads yes/no in common spellings", () => {
    expect(parseYesNo("Y")).toBe(true);
    expect(parseYesNo("false")).toBe(false);
    expect(parseYesNo("sometimes")).toBeNull();
  });

  it("splits lists on | ; and spaces between links", () => {
    expect(splitList("a | b;c")).toEqual(["a", "b", "c"]);
    expect(splitList("https://x.com/1.jpg https://x.com/2.jpg")).toEqual([
      "https://x.com/1.jpg",
      "https://x.com/2.jpg",
    ]);
  });

  it("finds districts by name in any case", () => {
    expect(findDistrictByName("sylhet")).toEqual({
      division: "Sylhet",
      district: "Sylhet",
    });
    expect(findDistrictByName("Gotham")).toBeNull();
  });
});
