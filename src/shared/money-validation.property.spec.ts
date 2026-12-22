/**
 * Monetary Field Validation Property Tests
 *
 * Property 37: Monetary Fields Reject Non-Integer and Negative Values
 *
 * Validates: Requirements 37.1, 37.3
 *
 * Covers every monetary DTO field that exists today:
 *   - CreatePriceDto.price
 *   - CreateOrderLineDto.unitPrice
 *   - ReceiveStockDto.unitCost (optional)
 * and the shared money utility assertMinorUnit() (Requirement 37.1),
 * which must reject invalid amounts with the INVALID_AMOUNT code.
 */

import "reflect-metadata";
import { validate, ValidationError } from "class-validator";
import fc from "fast-check";
import { assertMinorUnit } from "./utils/money";
import { CreatePriceDto } from "../modules/pricing/dto/create-price.dto";
import { CreateOrderLineDto } from "../modules/orders/dto/create-order-line.dto";
import { ReceiveStockDto } from "../modules/inventory/dto/receive-stock.dto";

const ID = "507f1f77bcf86cd799439011";
const CURRENCY = "NGN";

// ─── Generators ─────────────────────────────────────────────────────────────

/** Any value that must be accepted by @IsMinorUnit(): a non-negative integer. */
const nonNegativeInteger = fc.integer({ min: 0, max: 1_000_000_000 });

/**
 * Any value that must be rejected on REQUIRED monetary fields: negative ints,
 * floats, NaN, ±Infinity, strings, and null. (Undefined-when-required is
 * asserted separately in dedicated tests below.)
 */
const invalidMonetaryRequired = fc.oneof(
  fc.integer({ max: -1 }),
  fc.double({ noNaN: true }).filter((v) => !Number.isInteger(v)),
  fc.string(),
  fc.stringMatching(/^-?\d+(\.\d+)?$/),
  fc.constant(null),
  fc.constant(NaN),
  fc.constant(Infinity),
  fc.constant(-Infinity),
);

/**
 * Invalid values for OPTIONAL monetary fields. Null is excluded: class-validator
 * deliberately skips optional properties whose value is null/undefined, so an
 * omitted unitCost is valid. Null rejection is enforced by the required-field
 * property tests instead.
 */
const invalidMonetaryOptional = fc.oneof(
  fc.integer({ max: -1 }),
  fc.double({ noNaN: true }).filter((v) => !Number.isInteger(v)),
  fc.string(),
  fc.stringMatching(/^-?\d+(\.\d+)?$/),
  fc.constant(NaN),
  fc.constant(Infinity),
  fc.constant(-Infinity),
);

// ─── DTO fixtures ───────────────────────────────────────────────────────────

function makePriceDto(price?: unknown): CreatePriceDto {
  const dto = new CreatePriceDto();
  dto.storeId = ID;
  dto.variantId = ID;
  dto.currency = CURRENCY;
  if (price !== undefined) dto.price = price as number;
  return dto;
}

function makeOrderLineDto(unitPrice?: unknown): CreateOrderLineDto {
  const dto = new CreateOrderLineDto();
  dto.variantId = ID;
  dto.storeProductId = ID;
  dto.qty = 1;
  dto.currency = CURRENCY;
  if (unitPrice !== undefined) dto.unitPrice = unitPrice as number;
  return dto;
}

function makeReceiveStockDto(unitCost?: unknown): ReceiveStockDto {
  const dto = new ReceiveStockDto();
  dto.storeId = ID;
  dto.variantId = ID;
  dto.qty = 1;
  dto.reference = "PO-0001";
  dto.referenceId = "po-1";
  if (unitCost !== undefined) dto.unitCost = unitCost as number;
  return dto;
}

/** Collect the class-validator errors reported for a single DTO property. */
async function errorsForProperty(
  dto: object,
  property: string,
): Promise<ValidationError[]> {
  const all = await validate(dto);
  return all.filter((e) => e.property === property);
}

function messagesOf(errors: ValidationError[]): string[] {
  const messages: string[] = [];
  for (const e of errors) {
    for (const constraints of Object.values(e.constraints ?? {})) {
      messages.push(String(constraints));
    }
  }
  return messages;
}

const MINOR_UNIT_MSG = "must be a non-negative integer";

// ─── Test suite ─────────────────────────────────────────────────────────────

describe("Property 37: Monetary Fields Reject Non-Integer and Negative Values", () => {
  describe("@IsMinorUnit() on CreatePriceDto.price", () => {
    it("property: any non-negative integer ≥ 1 produces a fully valid DTO", async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 1, max: 1_000_000_000 }),
          async (price) => {
            const errors = await validate(makePriceDto(price));
            return errors.length === 0;
          },
        ),
      );
    });

    it("property: zero is a valid minor unit (only the Min(1) rule may reject it, never the minor-unit rule)", async () => {
      const errors = await errorsForProperty(makePriceDto(0), "price");
      expect(errors.length).toBe(1);
      expect(messagesOf(errors).join(" ")).not.toContain(MINOR_UNIT_MSG);
    });

    it("property: any invalid monetary value is rejected with the minor-unit message", async () => {
      await fc.assert(
        fc.asyncProperty(invalidMonetaryRequired, async (price) => {
          const errors = await errorsForProperty(makePriceDto(price), "price");
          return (
            errors.length > 0 &&
            messagesOf(errors).some((m) => m.includes(MINOR_UNIT_MSG))
          );
        }),
      );
    });

    it("property: a required monetary field that is missing entirely is rejected", async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 1, max: 1_000_000 }),
          async (_seed) => {
            const errors = await errorsForProperty(
              makePriceDto(undefined),
              "price",
            );
            return messagesOf(errors).some((m) => m.includes(MINOR_UNIT_MSG));
          },
        ),
        { numRuns: 5 },
      );
    });
  });

  describe("@IsMinorUnit() on CreateOrderLineDto.unitPrice", () => {
    it("property: any non-negative integer ≥ 1 produces a fully valid DTO", async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 1, max: 1_000_000_000 }),
          async (unitPrice) => {
            const errors = await validate(makeOrderLineDto(unitPrice));
            return errors.length === 0;
          },
        ),
      );
    });

    it("property: zero is a valid minor unit (snapshot price rule Min(1) may reject, never the minor-unit rule)", async () => {
      const errors = await errorsForProperty(makeOrderLineDto(0), "unitPrice");
      expect(errors.length).toBe(1);
      expect(messagesOf(errors).join(" ")).not.toContain(MINOR_UNIT_MSG);
    });

    it("property: any invalid monetary value is rejected with the minor-unit message", async () => {
      await fc.assert(
        fc.asyncProperty(invalidMonetaryRequired, async (unitPrice) => {
          const errors = await errorsForProperty(
            makeOrderLineDto(unitPrice),
            "unitPrice",
          );
          return (
            errors.length > 0 &&
            messagesOf(errors).some((m) => m.includes(MINOR_UNIT_MSG))
          );
        }),
      );
    });

    it("property: a missing required unitPrice is rejected", async () => {
      const errors = await errorsForProperty(
        makeOrderLineDto(undefined),
        "unitPrice",
      );
      expect(messagesOf(errors).some((m) => m.includes(MINOR_UNIT_MSG))).toBe(
        true,
      );
    });
  });

  describe("@IsMinorUnit() on ReceiveStockDto.unitCost (optional field)", () => {
    it("property: any non-negative integer unitCost (including zero) produces a fully valid DTO", async () => {
      await fc.assert(
        fc.asyncProperty(nonNegativeInteger, async (unitCost) => {
          const errors = await validate(makeReceiveStockDto(unitCost));
          return errors.length === 0;
        }),
      );
    });

    it("property: omitting the optional unitCost is valid (no minor-unit error)", async () => {
      const errors = await errorsForProperty(
        makeReceiveStockDto(undefined),
        "unitCost",
      );
      expect(errors.length).toBe(0);
    });

    it("property: any invalid monetary value supplied for unitCost is rejected with the minor-unit message", async () => {
      await fc.assert(
        fc.asyncProperty(invalidMonetaryOptional, async (unitCost) => {
          const errors = await errorsForProperty(
            makeReceiveStockDto(unitCost),
            "unitCost",
          );
          return (
            errors.length > 0 &&
            messagesOf(errors).some((m) => m.includes(MINOR_UNIT_MSG))
          );
        }),
      );
    });
  });

  describe("assertMinorUnit() rejects invalid amounts with INVALID_AMOUNT (Requirement 37.1)", () => {
    it("property: any non-negative integer is accepted without throwing", () => {
      fc.assert(
        fc.property(nonNegativeInteger, (n) => {
          expect(() => assertMinorUnit(n)).not.toThrow();
        }),
      );
    });

    it("property: any invalid monetary value throws an INVALID_AMOUNT error", () => {
      fc.assert(
        fc.property(invalidMonetaryRequired, (v) => {
          expect(() => assertMinorUnit(v)).toThrow(/INVALID_AMOUNT/);
        }),
      );
    });
  });
});
