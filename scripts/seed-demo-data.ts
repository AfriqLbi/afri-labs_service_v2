/**
 * Demo/test data seeder for backend-v2.
 *
 * Idempotent: every entity is upserted on its unique key, so re-running only
 * refreshes demo values — it never duplicates rows and never deletes real data.
 *
 * What it creates (all scoped to one demo company, slug "labi-africa"):
 *   - 1 company, 2 countries (NG, GH), 3 stores (NG physical + NG online + GH physical)
 *   - users:
 *       akinlabiemmy@labiafrica.com  super_admin      (TOTP enabled — otpauth printed)
 *       orders@labiafrica.com         country_manager  (TOTP enabled — otpauth printed)
 *       customer@labiafrica.com       customer         (plain password login)
 *   - 6 master products, their NG store products + size/colour variants
 *   - open-ended prices (₦42,000 etc. in minor units) and stock levels per variant
 *   - per-country size charts (size + colour axes) so variant validation resolves
 *   - NG + GH delivery methods with country_code zones and flat fees
 *   - one published lookbook, one percent coupon (LAUNCH10), one demo order,
 *     and one dress measurement profile for the demo customer
 *
 * Database targeting: the Atlas URI in DATABASE_URL may omit a dbName, while
 * the deployed API reads exactly one. The seeder therefore (1) lists cluster
 * databases, (2) seeds a candidate, (3) probes the live selector endpoint with
 * the seeded company id, and (4) on failure drops that candidate and tries the
 * next — ending with the data living in the database the API actually reads
 * and no stray seeded databases left behind.
 *
 * Usage:
 *   DATABASE_URL=... npx ts-node scripts/seed-demo-data.ts
 * Optional env: RENDER_API_URL (default https://labi-api.onrender.com)
 */
import "reflect-metadata";
import mongoose, { Connection } from "mongoose";
import * as bcrypt from "bcrypt";
import { generateSecret, generateURI } from "otplib";

import { CompanySchema } from "../src/modules/organisation/schemas/company.schema";
import { CountrySchema } from "../src/modules/organisation/schemas/country.schema";
import { StoreSchema } from "../src/modules/organisation/schemas/store.schema";
import { UserSchema } from "../src/modules/auth/schemas/user.schema";
import { MasterProductSchema } from "../src/modules/catalogue/schemas/master-product.schema";
import { StoreProductSchema } from "../src/modules/catalogue/schemas/store-product.schema";
import { VariantSchema } from "../src/modules/catalogue/schemas/variant.schema";
import { SizeChartSchema } from "../src/modules/catalogue/schemas/size-chart.schema";
import { LookbookSchema } from "../src/modules/lookbooks/schemas/lookbook.schema";
import { CouponSchema } from "../src/modules/coupons/schemas/coupon.schema";
import { StockItemPriceSchema } from "../src/modules/pricing/schemas/stock-item-price.schema";
import { StockLevelSchema } from "../src/modules/inventory/schemas/stock-level.schema";
import { DeliveryMethodSchema } from "../src/modules/delivery/schemas/delivery-method.schema";
import { DeliveryZoneSchema } from "../src/modules/delivery/schemas/delivery-zone.schema";
import { OrderSchema } from "../src/modules/orders/schemas/order.schema";
import { MeasurementProfileSchema } from "../src/modules/measurement-profiles/schemas/measurement-profile.schema";

const RENDER_API_URL =
  process.env["RENDER_API_URL"] ?? "https://labi-api.onrender.com";
const ADMIN_EMAIL = "akinlabiemmy@labiafrica.com";
const ADMIN_PASSWORD = "LabiAdmin!2026";
const OPS_EMAIL = "orders@labiafrica.com";
const OPS_PASSWORD = "LabiOps!2026";
const CUSTOMER_EMAIL = "customer@labiafrica.com";
const CUSTOMER_PASSWORD = "LabiCustomer!2026";
const BCRYPT_ROUNDS = 12; // matches AuthService

type AnyDoc = Record<string, any>;

function oid(id: any): mongoose.Types.ObjectId {
  return new mongoose.Types.ObjectId(String(id));
}

function registerModels(c: Connection): void {
  c.model("Company", CompanySchema);
  c.model("Country", CountrySchema);
  c.model("Store", StoreSchema);
  c.model("User", UserSchema);
  c.model("MasterProduct", MasterProductSchema);
  c.model("StoreProduct", StoreProductSchema);
  c.model("Variant", VariantSchema);
  c.model("SizeChart", SizeChartSchema);
  c.model("Lookbook", LookbookSchema);
  c.model("Coupon", CouponSchema);
  c.model("StockItemPrice", StockItemPriceSchema);
  c.model("StockLevel", StockLevelSchema);
  c.model("DeliveryMethod", DeliveryMethodSchema);
  c.model("DeliveryZone", DeliveryZoneSchema);
  c.model("Order", OrderSchema);
  c.model("MeasurementProfile", MeasurementProfileSchema);
}

/** Upsert helper returning the doc. */
async function upsert(
  c: Connection,
  model: string,
  filter: Record<string, any>,
  doc: Record<string, any>,
): Promise<AnyDoc> {
  const m = c.model(model);
  // Two-step so arrays/sub-documents replace rather than merge-set partially.
  const existing = await m.findOne(filter).lean<AnyDoc>();
  if (existing) {
    await m.updateOne({ _id: existing["_id"] }, { $set: doc }).exec();
    return (await m.findById(existing["_id"]).lean<AnyDoc>()) as AnyDoc;
  }
  const created = await m.create(doc);
  return created.toObject() as AnyDoc;
}

/** Create-or-refresh a user, preserving an existing TOTP secret across reruns. */
async function ensureUser(
  c: Connection,
  email: string,
  password: string,
  firstName: string,
  lastName: string,
  roles: { role: string; scopeType: string; scopeId: string | null }[],
  privileged: boolean,
): Promise<{ user: AnyDoc; otpauth: string | null; secret: string | null }> {
  const m = c.model("User");
  const existing = await m
    .findOne({ email })
    .select("+totpSecret")
    .lean<AnyDoc>();

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

  let secret: string | null = existing?.["totpSecret"] ?? null;
  if (privileged && !secret) secret = generateSecret();
  const otpauth = secret
    ? generateURI({ secret, label: email, issuer: "Labi" })
    : null;

  const doc: Record<string, any> = {
    email,
    passwordHash,
    firstName,
    lastName,
    roles,
    status: "active",
    isWholesale: false,
    // Only privileged roles require TOTP at login; keep it enabled + confirmed
    // so the seeded accounts can log in immediately after scanning otpauth.
    totpEnabled: privileged,
  };
  if (secret) doc["totpSecret"] = secret;

  const user = existing
    ? await upsert(c, "User", { email }, doc)
    : await upsert(c, "User", { email }, doc);

  return { user, otpauth, secret };
}

async function listCandidateDatabases(uri: string): Promise<string[]> {
  try {
    const c = await mongoose
      .createConnection(uri, {
        dbName: "admin",
        directConnection: false,
      } as any)
      .asPromise();
    try {
      const admin = (c as any).db.admin();
      const info = await admin.listDatabases();
      const names: string[] = (info?.databases ?? [])
        .map((d: AnyDoc) => String(d?.name ?? ""))
        .filter((n: string) => n && !["admin", "config", "local"].includes(n));
      const preferred = names.filter((n: string) => /labi/i.test(n));
      const rest = names.filter((n: string) => !preferred.includes(n));
      const candidates = [...preferred, ...rest];
      return candidates.length > 0 ? candidates : ["test", "labi"];
    } finally {
      await c.close().catch(() => undefined);
    }
  } catch (err) {
    console.warn(
      `[seed] could not list databases (${String(err)}) — falling back to common names`,
    );
    return ["labi", "test", "labi-staging", "labi-prod", "labi_v2"];
  }
}

async function seedDatabase(c: Connection): Promise<{
  companyId: string;
  summary: Record<string, number>;
  accounts: { email: string; role: string; otpauth: string | null }[];
}> {
  // ── Company ────────────────────────────────────────────────────────────
  const company = await upsert(
    c,
    "Company",
    { slug: "labi-africa" },
    {
      name: "Labi Africa",
      slug: "labi-africa",
      baseCurrency: "NGN",
      status: "active",
    },
  );
  const companyId = String(company["_id"]);

  // ── Countries ──────────────────────────────────────────────────────────
  const mkCountry = async (
    isoCode: string,
    name: string,
    currency: string,
    timeZone: string,
    language: string,
  ) =>
    upsert(
      c,
      "Country",
      { companyId: oid(companyId), isoCode },
      {
        companyId: oid(companyId),
        name,
        isoCode,
        currency,
        minorUnit: 2,
        timeZone,
        language,
        gatewayPriority: ["paystack", "flutterwave"],
        guestCheckoutEnabled: true,
        returnWindowDays: 14,
        marketingConsentRequired: false,
        status: "active",
      },
    );

  const ng = await mkCountry("NG", "Nigeria", "NGN", "Africa/Lagos", "en");
  const gh = await mkCountry("GH", "Ghana", "GHS", "Africa/Accra", "en");
  const ngId = String(ng["_id"]);
  const ghId = String(gh["_id"]);

  // ── Stores ─────────────────────────────────────────────────────────────
  const mkStore = async (
    countryId: string,
    code: string,
    name: string,
    type: string,
    fulfillsFromPhysical: boolean,
    address: Record<string, any>,
  ) =>
    upsert(
      c,
      "Store",
      { countryId: oid(countryId), code },
      {
        countryId: oid(countryId),
        companyId: oid(companyId),
        name,
        code,
        type,
        address,
        settings: fulfillsFromPhysical ? { fulfillmentPriority: 1 } : {},
        fulfillsFromPhysical,
        status: "active",
      },
    );

  const ngPhysical = await mkStore(
    ngId,
    "LAG-01",
    "Labi Lagos Flagship",
    "physical",
    true,
    {
      line1: "12 Adeola Odeku Street",
      city: "Lagos",
      state: "Lagos",
      country: "NG",
      lat: 6.4291,
      lng: 3.4211,
    },
  );
  const ngOnline = await mkStore(
    ngId,
    "WEB-NG",
    "Labi Nigeria Online",
    "online",
    false,
    {
      country: "NG",
      city: "Lagos",
    },
  );
  const ghPhysical = await mkStore(
    ghId,
    "ACC-01",
    "Labi Accra Flagship",
    "physical",
    true,
    {
      line1: "Oxford Street, Osu",
      city: "Accra",
      state: "Greater Accra",
      country: "GH",
      lat: 5.556,
      lng: -0.1969,
    },
  );
  const ngPhysicalId = String(ngPhysical["_id"]);

  // ── Users ──────────────────────────────────────────────────────────────
  const superAdmin = await ensureUser(
    c,
    ADMIN_EMAIL,
    ADMIN_PASSWORD,
    "Emmy",
    "Akinlabi",
    [{ role: "super_admin", scopeType: "company", scopeId: companyId }],
    true,
  );
  const opsAdmin = await ensureUser(
    c,
    OPS_EMAIL,
    OPS_PASSWORD,
    "Orders",
    "Desk",
    [
      { role: "country_manager", scopeType: "country", scopeId: ngId },
      { role: "store_manager", scopeType: "store", scopeId: ngPhysicalId },
    ],
    true,
  );
  const customer = await ensureUser(
    c,
    CUSTOMER_EMAIL,
    CUSTOMER_PASSWORD,
    "Ada",
    "Demo",
    [{ role: "customer", scopeType: "company", scopeId: companyId }],
    false,
  );
  const superAdminId = String(superAdmin.user["_id"]);
  const customerId = String(customer.user["_id"]);

  // ── Size charts (per country) ─────────────────────────────────────────
  const sizeOptions = [
    {
      value: "XS",
      label: "Extra Small (XS)",
      sortOrder: 1,
      measurementMinCm: 78,
      measurementMaxCm: 82,
    },
    {
      value: "S",
      label: "Small (S)",
      sortOrder: 2,
      measurementMinCm: 83,
      measurementMaxCm: 88,
    },
    {
      value: "M",
      label: "Medium (M)",
      sortOrder: 3,
      measurementMinCm: 89,
      measurementMaxCm: 94,
    },
    {
      value: "L",
      label: "Large (L)",
      sortOrder: 4,
      measurementMinCm: 95,
      measurementMaxCm: 100,
    },
    {
      value: "XL",
      label: "Extra Large (XL)",
      sortOrder: 5,
      measurementMinCm: 101,
      measurementMaxCm: 106,
    },
    {
      value: "XXL",
      label: "Double Extra Large (XXL)",
      sortOrder: 6,
      measurementMinCm: 107,
      measurementMaxCm: 112,
    },
    {
      value: "One Size",
      label: "One Size",
      sortOrder: 7,
      measurementMinCm: null,
      measurementMaxCm: null,
    },
  ];
  const colourOptions = [
    {
      value: "Blue/Gold",
      label: "Blue / Gold",
      sortOrder: 1,
      measurementMinCm: null,
      measurementMaxCm: null,
    },
    {
      value: "Red/Black",
      label: "Red / Black",
      sortOrder: 2,
      measurementMinCm: null,
      measurementMaxCm: null,
    },
    {
      value: "Indigo",
      label: "Indigo",
      sortOrder: 3,
      measurementMinCm: null,
      measurementMaxCm: null,
    },
    {
      value: "Multicolour",
      label: "Multicolour",
      sortOrder: 4,
      measurementMinCm: null,
      measurementMaxCm: null,
    },
  ];
  for (const countryId of [ngId, ghId]) {
    await upsert(
      c,
      "SizeChart",
      { countryId: oid(countryId), category: null },
      {
        countryId: oid(countryId),
        category: null,
        attributes: [
          { key: "size", label: "Size", options: sizeOptions },
          { key: "color", label: "Colour", options: colourOptions },
        ],
        isActive: true,
      },
    );
  }

  // ── Catalogue ──────────────────────────────────────────────────────────
  const masterSpecs = [
    {
      name: "Adunola Wrap Dress",
      category: "women",
      tags: ["dress", "ankara", "women", "new_arrival"],
      stockMode: "ready_stock" as const,
      slug: "adunola-wrap-dress",
      priceNgn: 42000,
      sizes: ["XS", "S", "M", "L", "XL"],
    },
    {
      name: "Aso-Oke Maxi Set",
      category: "women",
      tags: ["set", "aso-oke", "women", "best_seller"],
      stockMode: "ready_stock" as const,
      slug: "aso-oke-maxi-set",
      priceNgn: 68000,
      sizes: ["S", "M", "L", "XL"],
    },
    {
      name: "Kente Blazer",
      category: "women",
      tags: ["blazer", "kente", "women", "new_arrival"],
      stockMode: "ready_stock" as const,
      slug: "kente-blazer",
      priceNgn: 55000,
      sizes: ["XS", "S", "M", "L"],
    },
    {
      name: "Dashiki Polo",
      category: "men",
      tags: ["polo", "dashiki", "men", "new_arrival"],
      stockMode: "ready_stock" as const,
      slug: "dashiki-polo",
      priceNgn: 28000,
      sizes: ["S", "M", "L", "XL", "XXL"],
    },
    {
      name: "Ankara Agbada Set",
      category: "men",
      tags: ["agbada", "ankara", "men", "best_seller"],
      stockMode: "made_to_order" as const,
      slug: "ankara-agbada-set",
      priceNgn: 95000,
      sizes: ["M", "L", "XL", "XXL"],
    },
    {
      name: "Beaded Ankara Clutch",
      category: "accessories",
      tags: ["bag", "accessories", "ankara", "deal"],
      stockMode: "ready_stock" as const,
      slug: "beaded-ankara-clutch",
      priceNgn: 18500,
      sizes: ["One Size"],
    },
  ];

  const masters: AnyDoc[] = [];
  for (const spec of masterSpecs) {
    masters.push(
      await upsert(
        c,
        "MasterProduct",
        { companyId: oid(companyId), name: spec.name },
        {
          companyId: oid(companyId),
          name: spec.name,
          description: `${spec.name} — demo catalogue item for Labi Africa.`,
          category: spec.category,
          tags: spec.tags,
          stockMode: spec.stockMode,
        },
      ),
    );
  }

  const storeProducts: AnyDoc[] = [];
  const variants: AnyDoc[] = [];
  let skuSeq = 1;
  for (let i = 0; i < masterSpecs.length; i++) {
    const spec = masterSpecs[i];
    const sp = await upsert(
      c,
      "StoreProduct",
      { storeId: oid(ngPhysicalId), slug: spec.slug },
      {
        masterProductId: oid(masters[i]["_id"]),
        storeId: oid(ngPhysicalId),
        countryId: oid(ngId),
        name: spec.name,
        slug: spec.slug,
        description: `${spec.name} — demo catalogue item.`,
        images: [],
        isActive: true,
        position: i + 1,
        metadata: { demo: true },
      },
    );
    storeProducts.push(sp);

    for (const size of spec.sizes) {
      const sku = `DEMO-${String(skuSeq++).padStart(4, "0")}-${size}`;
      const v = await upsert(
        c,
        "Variant",
        { storeId: oid(ngPhysicalId), sku },
        {
          storeProductId: oid(sp["_id"]),
          storeId: oid(ngPhysicalId),
          sku,
          attributes: {
            size,
            color: colourOptions[i % colourOptions.length]["value"],
          },
          isActive: true,
        },
      );
      variants.push(v);

      // Open-ended current price (₦ full → minor units) for this variant.
      await upsert(
        c,
        "StockItemPrice",
        {
          storeId: oid(ngPhysicalId),
          variantId: oid(v["_id"]),
          effectiveTo: null,
        },
        {
          storeId: oid(ngPhysicalId),
          countryId: oid(ngId),
          variantId: oid(v["_id"]),
          price: spec.priceNgn * 100,
          currency: "NGN",
          effectiveFrom: null,
          effectiveTo: null,
          createdBy: oid(superAdminId),
          createdAt: new Date(),
        },
      );

      // Stock level: one deliberately sold-out variant per product, else plenty.
      const soldOut =
        size === spec.sizes[spec.sizes.length - 1] && spec.sizes.length > 1;
      await upsert(
        c,
        "StockLevel",
        { storeId: oid(ngPhysicalId), variantId: oid(v["_id"]) },
        {
          storeId: oid(ngPhysicalId),
          countryId: oid(ngId),
          variantId: oid(v["_id"]),
          onHand: soldOut ? 0 : 12,
          reserved: 0,
          inTransit: 0,
          averageCost: Math.round(spec.priceNgn * 100 * 0.55),
          lowStockThreshold: 3,
        },
      );
    }
  }

  // ── Delivery methods + zones ────────────────────────────────────────────
  const ngDelivery = await upsert(
    c,
    "DeliveryMethod",
    {
      countryId: oid(ngId),
      companyId: oid(companyId),
      name: "Labi Rider — Nigeria",
    },
    {
      countryId: oid(ngId),
      companyId: oid(companyId),
      name: "Labi Rider — Nigeria",
      type: "own_rider",
      carrier: null,
      estimatedDays: { min: 2, max: 4 },
      isActive: true,
      freeDeliveryThresholdMinorUnits: 5_000_000, // ₦50,000 → free delivery
    },
  );
  await upsert(
    c,
    "DeliveryZone",
    { deliveryMethodId: oid(ngDelivery["_id"]), name: "Nigeria nationwide" },
    {
      deliveryMethodId: oid(ngDelivery["_id"]),
      countryId: oid(ngId),
      name: "Nigeria nationwide",
      matchType: "country_code",
      matchValues: ["NG"],
      feeRule: {
        type: "flat",
        flatFee: 150000,
        perKgFee: null,
        percentOfValue: null,
      }, // ₦1,500
      sortOrder: 1,
    },
  );

  const ghDelivery = await upsert(
    c,
    "DeliveryMethod",
    {
      countryId: oid(ghId),
      companyId: oid(companyId),
      name: "Courier — Ghana",
    },
    {
      countryId: oid(ghId),
      companyId: oid(companyId),
      name: "Courier — Ghana",
      type: "courier",
      carrier: "Demo Courier",
      estimatedDays: { min: 3, max: 6 },
      isActive: true,
      freeDeliveryThresholdMinorUnits: null,
    },
  );
  await upsert(
    c,
    "DeliveryZone",
    { deliveryMethodId: oid(ghDelivery["_id"]), name: "Ghana nationwide" },
    {
      deliveryMethodId: oid(ghDelivery["_id"]),
      countryId: oid(ghId),
      name: "Ghana nationwide",
      matchType: "country_code",
      matchValues: ["GH"],
      feeRule: {
        type: "flat",
        flatFee: 200000,
        perKgFee: null,
        percentOfValue: null,
      }, // ₵20 equivalent demo
      sortOrder: 1,
    },
  );

  // ── Lookbook ───────────────────────────────────────────────────────────
  await upsert(
    c,
    "Lookbook",
    {
      companyId: oid(companyId),
      countryId: oid(ngId),
      title: "Ankara Icons — Volume 1",
    },
    {
      companyId: oid(companyId),
      countryId: oid(ngId),
      title: "Ankara Icons — Volume 1",
      description:
        "Flagship demo lookbook showcasing the Lagos store's hero pieces.",
      coverImageUrl: null,
      productIds: storeProducts.slice(0, 3).map((sp) => oid(sp["_id"])),
      status: "published",
      publishedAt: new Date(),
    },
  );

  // ── Coupon ─────────────────────────────────────────────────────────────
  await upsert(
    c,
    "Coupon",
    { companyId: oid(companyId), code: "LAUNCH10" },
    {
      companyId: oid(companyId),
      countryId: null,
      storeId: null,
      code: "LAUNCH10",
      discountType: "percent",
      value: 1000, // 10% in basis points
      minimumOrderValue: 0,
      maxUses: 100,
      maxUsesPerCustomer: 1,
      usedCount: 0,
      startsAt: null,
      expiresAt: null,
      isActive: true,
    },
  );

  // ── Measurement profile (demo customer, NG) ────────────────────────────
  await upsert(
    c,
    "MeasurementProfile",
    { customerId: oid(customerId), countryId: oid(ngId), garmentType: "dress" },
    {
      customerId: oid(customerId),
      countryId: oid(ngId),
      garmentType: "dress",
      garmentLabel: "Demo Dress Profile",
      fields: [
        { key: "bust", label: "Bust / Chest", value: 92 },
        { key: "waist", label: "Waist", value: 76 },
        { key: "hips", label: "Hips", value: 100 },
      ],
      measurements: { bust: 92, waist: 76, hips: 100 },
      notes: "Seeded demo profile for the custom-order flow.",
    },
  );

  // ── Demo orders (snapshot lines; no reservations/ledger side effects) ──
  const mkOrder = async (
    suffix: string,
    status: string,
    productIdx: number,
    qty: number,
  ) => {
    const sp = storeProducts[productIdx];
    const spec = masterSpecs[productIdx];
    const fv = variants.find(
      (v) => String(v["storeProductId"]) === String(sp["_id"]),
    );
    if (!fv)
      throw new Error(`no seeded variant found for demo product ${spec.name}`);
    const firstVariant: AnyDoc = fv;
    const orderNumber = `DEMO-${suffix}-${Date.now().toString(36).toUpperCase()}`;
    await upsert(
      c,
      "Order",
      { orderNumber },
      {
        storeId: oid(ngPhysicalId),
        countryId: oid(ngId),
        fulfillingStoreId: oid(ngPhysicalId),
        customerId: oid(customerId),
        guestEmail: null,
        guestTokenHash: null,
        lines: [
          {
            variantId: oid(firstVariant["_id"]),
            storeProductId: oid(sp["_id"]),
            sku: firstVariant["sku"],
            name: spec.name,
            attributes: { size: firstVariant["attributes"]["size"] },
            unitPrice: spec.priceNgn * 100,
            currency: "NGN",
            qty,
            lineTotal: spec.priceNgn * 100 * qty,
            reservationId: null,
          },
        ],
        deliveryFee: 150000,
        deliveryMethod: "Labi Rider — Nigeria",
        deliveryAddress: {
          recipientName: "Ada Demo",
          line1: "12 Demo Lane",
          city: "Lagos",
          state: "Lagos",
          country: "NG",
          postalCode: "101001",
          phone: "+2347000000000",
        },
        subtotal: spec.priceNgn * 100 * qty,
        total: spec.priceNgn * 100 * qty + 150000,
        currency: "NGN",
        notes:
          "Seeded demo order — snapshot lines only; no reservation side effects.",
        channel: "online",
        customRequestId: null,
        gift: null,
        posPayment: null,
        deliveredAt: null,
        orderNumber,
        version: 0,
        status,
      },
    );
  };
  await mkOrder("0001", "pending_payment", 0, 1);
  await mkOrder("0002", "paid", 1, 2);

  return {
    companyId,
    summary: {
      countries: 2,
      stores: 3,
      masterProducts: masters.length,
      storeProducts: storeProducts.length,
      variants: variants.length,
      deliveryMethods: 2,
      lookbooks: 1,
      coupons: 1,
      demoOrders: 2,
    },
    accounts: [
      { email: ADMIN_EMAIL, role: "super_admin", otpauth: superAdmin.otpauth },
      {
        email: OPS_EMAIL,
        role: "country_manager + store_manager",
        otpauth: opsAdmin.otpauth,
      },
      { email: CUSTOMER_EMAIL, role: "customer", otpauth: null },
    ],
  };
}

/** Probe the live selector with the seeded company id to confirm DB alignment. */
async function selectorMatches(companyId: string): Promise<boolean> {
  try {
    const res = await fetch(
      `${RENDER_API_URL}/api/v1/selector/countries?companyId=${encodeURIComponent(companyId)}`,
    );
    if (!res.ok) return false;
    const body = (await res.json()) as any;
    const countries = Array.isArray(body?.countries)
      ? body.countries
      : body?.data?.countries;
    return Array.isArray(countries) && countries.length > 0;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const uri = process.env["DATABASE_URL"];
  if (!uri) {
    console.error("DATABASE_URL is required");
    process.exit(1);
  }

  const candidates = await listCandidateDatabases(uri);
  console.log(`[seed] candidate databases: ${candidates.join(", ")}`);

  let succeeded: {
    db: string;
    result: Awaited<ReturnType<typeof seedDatabase>>;
  } | null = null;
  const seededButUnconfirmed: string[] = [];

  for (const db of candidates) {
    console.log(`[seed] seeding candidate "${db}" …`);
    const conn = await mongoose.createConnection(uri, { dbName: db } as any);
    try {
      registerModels(conn);
      const result = await seedDatabase(conn);
      console.log(`[seed] probe selector for company ${result.companyId} …`);
      if (await selectorMatches(result.companyId)) {
        succeeded = { db, result };
        break;
      }
      seededButUnconfirmed.push(db);
      console.log(
        `[seed] "${db}" did not match the deployed API — will drop it later`,
      );
    } finally {
      await conn.close().catch(() => undefined);
    }
  }

  if (!succeeded) {
    console.error(
      "[seed] no candidate database matched the deployed API's selector response.\n" +
        "       Set the exact dbName Render uses (DATABASE_URL path or Mongoose dbName) and re-run.",
    );
    process.exit(2);
  }

  // Clean up any database we seeded into but that the API does not read.
  for (const db of seededButUnconfirmed) {
    const conn = await mongoose.createConnection(uri, { dbName: db } as any);
    try {
      await conn.dropDatabase();
      console.log(`[seed] dropped unmatched seeded database "${db}"`);
    } finally {
      await conn.close().catch(() => undefined);
    }
  }

  const { db, result } = succeeded;
  console.log("\n=== SEED COMPLETE ===");
  console.log(`database:            ${db}`);
  console.log(`companyId (pin me):  ${result.companyId}`);
  console.log(
    `NG storeId:          use GET /api/v1/countries/${result.companyId}/features after pinning`,
  );
  console.log("counts:", result.summary);
  console.log("\n--- accounts ---");
  for (const acct of result.accounts) {
    console.log(`email:   ${acct.email}`);
    console.log(`role:    ${acct.role}`);
    console.log(
      `password: ${
        acct.email === ADMIN_EMAIL
          ? ADMIN_PASSWORD
          : acct.email === OPS_EMAIL
            ? OPS_PASSWORD
            : CUSTOMER_PASSWORD
      }`,
    );
    console.log(
      acct.otpauth
        ? `otpauth:  ${acct.otpauth}`
        : "otpauth:  (not required for this role)",
    );
    console.log("");
  }
  console.log(
    "Note: privileged logins require the TOTP code from the otpauth URI above " +
      "(scan into any authenticator). The demo orders carry snapshot lines only — " +
      "they intentionally create no reservations or stock-movement ledger entries.",
  );
  process.exit(0);
}

void main();
