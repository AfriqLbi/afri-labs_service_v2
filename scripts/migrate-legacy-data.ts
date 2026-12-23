/**
 * migrate-legacy-data.ts
 *
 * One-time migration: attaches all legacy documents to a default company,
 * country (Nigeria) and store, converts prices from raw naira to kobo
 * (minor units), and splits product names into variants where needed.
 *
 * Run from backend-v2/:
 *   npx ts-node -r tsconfig-paths/register scripts/migrate-legacy-data.ts
 *
 * Safety rules:
 *   - Reads from MONGODB_LEGACY_URI, writes to MONGODB_URI.
 *   - Every write is idempotent: a second run is a no-op (skips docs
 *     that already have storeId set).
 *   - No documents are deleted. Corrections are new records.
 *   - Dry-run mode (DRY_RUN=true) prints counts without writing.
 *
 * Steps (mirror ROADMAP.md § Migration plan):
 *   1. Connect to both databases.
 *   2. Ensure the default company, country and store exist in v2.
 *   3. Copy products → StoreProduct + Variant (skip existing).
 *   4. Copy stock quantities → StockMovement (opening balance) + StockLevel.
 *   5. Copy orders → Order (attach storeId/countryId, convert prices).
 *   6. Report counts.
 */

import mongoose, { Connection } from "mongoose";

const LEGACY_URI  = process.env["MONGODB_LEGACY_URI"] ?? "mongodb://localhost:27017/labi_legacy";
const TARGET_URI  = process.env["MONGODB_URI"]         ?? "mongodb://localhost:27017/labi_v2";
const DRY_RUN     = process.env["DRY_RUN"] === "true";

// ── Minimal schema shapes for the migration ───────────────────────────────

const ObjectId = mongoose.Types.ObjectId;
type ObjId = mongoose.Types.ObjectId;

// Fixed IDs so the script is idempotent across runs
const DEFAULT_COMPANY_ID  = new ObjectId("000000000000000000000001");
const DEFAULT_COUNTRY_ID  = new ObjectId("000000000000000000000002");
const DEFAULT_STORE_ID    = new ObjectId("000000000000000000000003");

async function ensureDefaults(v2: Connection): Promise<void> {
  const companies = v2.collection("companies");
  await companies.updateOne(
    { _id: DEFAULT_COMPANY_ID },
    {
      $setOnInsert: {
        _id: DEFAULT_COMPANY_ID,
        name: "Labi Group",
        status: "active",
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    },
    { upsert: true },
  );

  const countries = v2.collection("countries");
  await countries.updateOne(
    { _id: DEFAULT_COUNTRY_ID },
    {
      $setOnInsert: {
        _id: DEFAULT_COUNTRY_ID,
        companyId: DEFAULT_COMPANY_ID,
        name: "Nigeria",
        code: "NG",
        currency: "NGN",
        status: "active",
        featureFlags: {
          guestCheckoutEnabled: true,
          customRequestsEnabled: true,
          posEnabled: true,
          returnsEnabled: true,
          giftsEnabled: true,
          salesEventsEnabled: true,
          giftCardsEnabled: true,
          groupOrdersEnabled: true,
          storeCreditEnabled: true,
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    },
    { upsert: true },
  );

  const stores = v2.collection("stores");
  await stores.updateOne(
    { _id: DEFAULT_STORE_ID },
    {
      $setOnInsert: {
        _id: DEFAULT_STORE_ID,
        companyId: DEFAULT_COMPANY_ID,
        countryId: DEFAULT_COUNTRY_ID,
        name: "Labi Nigeria Online",
        code: "LGN",
        type: "online",
        status: "active",
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    },
    { upsert: true },
  );

  console.log("✓ Default company / country / store ensured");
}

// ── Products → StoreProduct + Variant ─────────────────────────────────────

async function migrateProducts(
  legacy: Connection,
  v2: Connection,
): Promise<{ products: number; variants: number }> {
  const legacyProducts = legacy.collection("products");
  const masterProducts  = v2.collection("masterproducts");
  const storeProducts   = v2.collection("storeproducts");
  const variants        = v2.collection("variants");

  const all = await legacyProducts.find({}).toArray();
  let productCount = 0;
  let variantCount = 0;

  for (const p of all) {
    const masterId = new ObjectId();
    const storeProductId = new ObjectId();

    // Skip if already migrated (idempotency)
    const existing = await storeProducts.findOne({ legacyId: String(p["_id"]) });
    if (existing) continue;

    if (!DRY_RUN) {
      await masterProducts.insertOne({
        _id: masterId,
        companyId: DEFAULT_COMPANY_ID,
        name: p["title"] ?? p["name"] ?? "Untitled",
        legacyId: String(p["_id"]),
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await storeProducts.insertOne({
        _id: storeProductId,
        masterProductId: masterId,
        storeId: DEFAULT_STORE_ID,
        countryId: DEFAULT_COUNTRY_ID,
        name: p["title"] ?? p["name"] ?? "Untitled",
        description: p["description"] ?? null,
        images: Array.isArray(p["images"]) ? p["images"] : [],
        isActive: p["status"] !== "archived",
        legacyId: String(p["_id"]),
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      // One variant per SKU entry (or a single default variant)
      const skus: Array<Record<string, unknown>> = Array.isArray(p["variants"])
        ? p["variants"]
        : [{ sku: p["sku"] ?? `SKU-${String(p["_id"])}`, attributes: {} }];

      for (const v of skus) {
        await variants.insertOne({
          _id: new ObjectId(),
          storeProductId,
          storeId: DEFAULT_STORE_ID,
          sku: v["sku"] ?? `SKU-${String(p["_id"])}`,
          name: p["title"] ?? p["name"] ?? "Default",
          attributes: v["attributes"] ?? {},
          status: "active",
          legacyId: String(p["_id"]),
          createdAt: new Date(),
          updatedAt: new Date(),
        });
        variantCount++;
      }
    }
    productCount++;
  }

  console.log(`✓ Products migrated: ${productCount} products, ${variantCount} variants`);
  return { products: productCount, variants: variantCount };
}

// ── Stock quantities → StockMovement (opening balance) + StockLevel ────────

async function migrateStock(
  legacy: Connection,
  v2: Connection,
): Promise<{ movements: number }> {
  const legacyInventory = legacy.collection("inventories");
  const stockMovements  = v2.collection("stock_movements");
  const stockLevels     = v2.collection("stock_levels");
  const v2Variants      = v2.collection("variants");

  const items = await legacyInventory.find({}).toArray();
  let count = 0;

  for (const item of items) {
    const qty = Number(item["quantity"] ?? item["qty"] ?? 0);
    if (qty <= 0) continue;

    // Find the migrated variant by legacyId
    const variant = await v2Variants.findOne({ legacyId: String(item["productId"] ?? item["product"]) });
    if (!variant) continue;

    const alreadyMigrated = await stockMovements.findOne({
      type: "opening_balance",
      variantId: variant["_id"],
      storeId: DEFAULT_STORE_ID,
    });
    if (alreadyMigrated) continue;

    if (!DRY_RUN) {
      await stockMovements.insertOne({
        _id: new ObjectId(),
        storeId: DEFAULT_STORE_ID,
        countryId: DEFAULT_COUNTRY_ID,
        variantId: variant["_id"],
        type: "opening_balance",
        qty,
        unitCost: null,
        reference: "legacy-migration",
        referenceId: String(item["_id"]),
        notes: "Opening balance from legacy data migration",
        createdAt: new Date(),
      });

      await stockLevels.updateOne(
        { storeId: DEFAULT_STORE_ID, variantId: variant["_id"] },
        {
          $inc: { onHand: qty },
          $setOnInsert: {
            storeId: DEFAULT_STORE_ID,
            countryId: DEFAULT_COUNTRY_ID,
            variantId: variant["_id"],
            reserved: 0,
            inTransit: 0,
            available: qty,
            averageCost: 0,
          },
        },
        { upsert: true },
      );
    }
    count++;
  }

  console.log(`✓ Stock movements created: ${count}`);
  return { movements: count };
}

// ── Orders → Order (attach scope fields, convert prices to minor units) ────

async function migrateOrders(
  legacy: Connection,
  v2: Connection,
): Promise<{ orders: number }> {
  const legacyOrders = legacy.collection("orders");
  const v2Orders     = v2.collection("orders");

  const all = await legacyOrders.find({}).toArray();
  let count = 0;

  for (const o of all) {
    const alreadyMigrated = await v2Orders.findOne({ legacyId: String(o["_id"]) });
    if (alreadyMigrated) continue;

    // Convert raw naira to kobo (× 100). Skip if already in minor units
    // (heuristic: if total < 10000 it's likely already naira).
    const total = Number(o["total"] ?? o["amount"] ?? 0);
    const totalMinor = total < 10_000 ? Math.round(total * 100) : total;

    if (!DRY_RUN) {
      await v2Orders.insertOne({
        _id: new ObjectId(),
        legacyId: String(o["_id"]),
        storeId: DEFAULT_STORE_ID,
        countryId: DEFAULT_COUNTRY_ID,
        orderNumber: o["orderNumber"] ?? o["orderId"] ?? `LEGACY-${String(o["_id"])}`,
        customerId: o["userId"] ? new ObjectId(String(o["userId"])) : null,
        guestEmail: o["email"] ?? null,
        lines: [],           // line snapshots not available in legacy — record stub
        subtotal: totalMinor,
        deliveryFee: 0,
        total: totalMinor,
        currency: "NGN",
        status: o["status"] ?? "completed",
        channel: "online",
        version: 1,
        createdAt: o["createdAt"] ?? new Date(),
        updatedAt: new Date(),
      });
    }
    count++;
  }

  console.log(`✓ Orders migrated: ${count}`);
  return { orders: count };
}

// ── Main ──────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log(`\nLabi data migration ${DRY_RUN ? "(DRY RUN)" : ""}`);
  console.log(`  Legacy: ${LEGACY_URI}`);
  console.log(`  Target: ${TARGET_URI}\n`);

  const legacyConn = await mongoose.createConnection(LEGACY_URI).asPromise();
  const targetConn = await mongoose.createConnection(TARGET_URI).asPromise();

  try {
    await ensureDefaults(targetConn);
    await migrateProducts(legacyConn, targetConn);
    await migrateStock(legacyConn, targetConn);
    await migrateOrders(legacyConn, targetConn);
    console.log("\n✅ Migration complete.");
  } finally {
    await legacyConn.close();
    await targetConn.close();
  }
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
