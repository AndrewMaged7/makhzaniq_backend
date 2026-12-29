import { D, Dec, money, sum } from '../../common/decimal';

export interface PriceLine {
  quantity: number;
  unitPrice: number;
  discountPercent?: number;
  taxPercent?: number;
}

/** Server-side money: rounded half-up to 2 decimals per line; discount before tax. */
export function priceLine(l: PriceLine) {
  const gross = money(D(l.quantity).times(D(l.unitPrice)));
  const discount = money(gross.times(l.discountPercent ?? 0).dividedBy(100));
  const tax = money(gross.minus(discount).times(l.taxPercent ?? 0).dividedBy(100));
  return { gross, discount, tax, lineTotal: gross.minus(discount).plus(tax) };
}

export function orderTotals(lines: ReturnType<typeof priceLine>[]) {
  const pick = (k: 'gross' | 'discount' | 'tax' | 'lineTotal'): Dec => sum(lines.map((l) => l[k]));
  return { subtotal: pick('gross'), discountTotal: pick('discount'), taxTotal: pick('tax'), total: pick('lineTotal') };
}
