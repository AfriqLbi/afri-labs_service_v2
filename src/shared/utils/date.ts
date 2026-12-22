export function toUTC(date: Date | string): Date {
  return new Date(date instanceof Date ? date.toISOString() : date);
}

export function formatISO(date: Date): string {
  return date.toISOString();
}
