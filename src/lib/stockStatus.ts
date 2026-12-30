/*
 * One definition of "low stock" for the whole app (till badge, Inventory list, Stock report):
 * out = nothing left (or below zero); low = something left but at or under the product's
 * "Low stock alert" level; ok = above it. A product with stock 10 and an alert level of 10 is low.
 */

export type StockLevel = 'out' | 'low' | 'ok';

export function stockLevel(stock: number, lowStockThreshold: number): StockLevel {
  if (stock <= 0) return 'out';
  return stock <= lowStockThreshold ? 'low' : 'ok';
}
