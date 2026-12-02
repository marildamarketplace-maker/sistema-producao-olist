import type { FeeRange } from './marketplaceFees';

// https://seller-br.tiktok.com/university/essay?knowledge_id=5665577566734097
export const TIKTOK_SHIPPING_PERCENTAGE = 6;
export const TIKTOK_SHIPPING_CAP = 50;

export function tiktokShippingFee(price: number, rate: number) {
  return Math.min(price * rate, TIKTOK_SHIPPING_CAP);
}

/** Divide as faixas para o resolvedor considerar o teto antes de recomendar preço. */
export function withTikTokShipping(ranges: readonly FeeRange[], rate: number): FeeRange[] {
  if (rate === 0) return ranges.map(range => ({ ...range }));
  const threshold = TIKTOK_SHIPPING_CAP / rate;
  return ranges.flatMap(range => {
    const result: FeeRange[] = [];
    if (range.minPrice < threshold) result.push({
      ...range, maxPrice: Math.min(range.maxPrice ?? Infinity, threshold),
      percentage: range.percentage + rate,
    });
    if (range.maxPrice === null || range.maxPrice >= threshold) result.push({
      ...range, minPrice: Math.max(range.minPrice, threshold),
      fixedFee: range.fixedFee + TIKTOK_SHIPPING_CAP,
    });
    return result;
  });
}
