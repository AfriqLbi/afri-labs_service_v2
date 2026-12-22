/**
 * Money utilities for the Labi platform.
 * All monetary values are stored and operated on as integers in minor units.
 * Example: 1000 NGN = 100000 kobo
 */

const CURRENCY_MINOR_UNITS: Record<string, number> = {
  NGN: 100, // kobo
  GBP: 100, // pence
  USD: 100, // cents
  CAD: 100, // cents
  EUR: 100, // cents
};

/**
 * Assert that a value is a valid minor-unit integer (positive integer or zero).
 */
export function assertMinorUnit(value: unknown, field = "amount"): void {
  if (!Number.isInteger(value) || (value as number) < 0) {
    throw new Error(
      `INVALID_AMOUNT: ${field} must be a non-negative integer (minor units). Received: ${String(value)}`,
    );
  }
}

/**
 * Format a minor-unit integer for display.
 * Example: formatMinorUnits(100050, 'NGN') → '₦1,000.50'
 */
export function formatMinorUnits(minorUnits: number, currency: string): string {
  assertMinorUnit(minorUnits, "minorUnits");
  const divisor = CURRENCY_MINOR_UNITS[currency] ?? 100;
  const major = minorUnits / divisor;
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency }).format(
      major,
    );
  } catch {
    return `${currency} ${major.toFixed(2)}`;
  }
}

/**
 * Parse a major-unit decimal string into minor units.
 * Example: parseToMinorUnits('1000.50', 'NGN') → 100050
 */
export function parseToMinorUnits(
  majorAmount: string | number,
  currency: string,
): number {
  const divisor = CURRENCY_MINOR_UNITS[currency] ?? 100;
  const parsed =
    typeof majorAmount === "string" ? parseFloat(majorAmount) : majorAmount;
  if (isNaN(parsed)) throw new Error(`Invalid amount: ${String(majorAmount)}`);
  return Math.round(parsed * divisor);
}

/**
 * Add two minor-unit amounts (same currency assumed).
 */
export function addMinorUnits(a: number, b: number): number {
  assertMinorUnit(a, "a");
  assertMinorUnit(b, "b");
  return a + b;
}

/**
 * Compute average cost given existing stock and new receipt.
 * newAvg = (onHand * oldAvg + qty * unitCost) / (onHand + qty)
 * Returns integer (rounded).
 */
export function computeAverageCost(
  onHand: number,
  oldAvg: number,
  qty: number,
  unitCost: number,
): number {
  if (onHand + qty === 0) return 0;
  return Math.round((onHand * oldAvg + qty * unitCost) / (onHand + qty));
}
