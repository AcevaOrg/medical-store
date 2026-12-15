/** Whole rupees as shown in lists and totals: "PKR 1,250". */
export function formatPKR(amount: number): string {
  return `PKR ${amount.toLocaleString('en-PK', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
}
