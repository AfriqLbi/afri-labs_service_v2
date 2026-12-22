import { Injectable } from "@nestjs/common";

export interface DiscountRule {
  type: "percent" | "fixed" | "special_price" | "coupon" | "free_delivery";
  value: number;
  floorPrice?: number | null;
}

/**
 * DiscountCalculatorService — Algorithm §6
 * Requirements: 5.4, 5.6
 */
@Injectable()
export class DiscountCalculatorService {
  /**
   * Compute the saving a single rule yields on basePrice.
   * `percent` value is in basis points (percent * 100), e.g. 2000 = 20%.
   */
  computeSaving(price: number, rule: DiscountRule): number {
    switch (rule.type) {
      case "percent":
        return Math.round((price * rule.value) / 10000);
      case "fixed":
        return rule.value;
      case "special_price":
        return Math.max(0, price - rule.value);
      case "free_delivery":
      case "coupon":
      default:
        return 0;
    }
  }

  /**
   * Apply up to `stackingCap` rules (highest-saving first) to basePrice.
   * Result is always >= floorPrice (if provided) and >= 0.
   * Requirements: 5.4, 5.6
   */
  applyRules(
    basePrice: number,
    rules: DiscountRule[],
    floorPrice: number | null,
    stackingCap: number,
  ): number {
    const sorted = [...rules]
      .map((r) => ({ rule: r, saving: this.computeSaving(basePrice, r) }))
      .sort((a, b) => b.saving - a.saving)
      .slice(0, stackingCap);

    let effectivePrice = basePrice;
    for (const { saving } of sorted) {
      effectivePrice -= saving;
    }

    if (floorPrice !== null && effectivePrice < floorPrice) {
      effectivePrice = floorPrice;
    }

    return Math.max(0, Math.round(effectivePrice));
  }
}
