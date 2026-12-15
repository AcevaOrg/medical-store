/** Whole rupees as shown in lists and totals: "PKR 1,250". */
export function formatPKR(amount: number): string {
  return `PKR ${amount.toLocaleString('en-PK', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
}

/**
 * Rupees with paisa when there are any: "PKR 33.33", but "PKR 350" for a whole amount. Used for
 * prices and the lines of a bill, where 33.33 must not be shown as 33. Bill totals stay whole rupees.
 */
export function formatPKRExact(amount: number): string {
  return `PKR ${amount.toLocaleString('en-PK', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}
