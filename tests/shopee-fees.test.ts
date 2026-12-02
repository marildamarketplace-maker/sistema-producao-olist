import assert from 'node:assert/strict';
import test from 'node:test';
import { MARKETPLACE_FEES } from '../src/lib/marketplaceFees';
import { PricingCalculatorUtils } from '../src/lib/pricingCalculator';

// Política CNPJ: https://seller.shopee.com.br/edu/article/26839 (01/10/2026).
test('Shopee CNPJ: comissão e adicional nos limites das faixas oficiais', () => {
  for (const [price, percentage, fixed] of [
    [6, 0.2, 3], [8.99, 0.2, 4.495], [9, 0.2, 4.5],
    [79.99, 0.2, 4.5], [80, 0.14, 16], [99.99, 0.14, 16],
    [100, 0.14, 20], [199.99, 0.14, 20], [200, 0.14, 26],
    [499.99, 0.14, 26], [500, 0.14, 26],
  ]) {
    const matches = MARKETPLACE_FEES.shopee.ranges.filter(r => price >= r.minPrice && (r.maxPrice === null || price <= r.maxPrice));
    assert.equal(matches.length, 1, `Faixa única para R$ ${price}`);
    assert.equal(matches[0].percentage, percentage);
    assert.ok(Math.abs(matches[0].fixedFee + price * (matches[0].proportionalFixedFee ?? 0) - fixed) < 1e-9);
  }
});

test('Shopee: motor preserva lucro com adicional proporcional e fixo atualizado', () => {
  for (const cost of [1, 3, 10, 40, 70, 150]) {
    const [r] = PricingCalculatorUtils.calculateChannelPrices({
      pricePerMeter: cost, metersUsed: 1, extraCosts: 0,
      taxesPercentage: 0, laborPercentage: 0, profitPercentage: 10,
    }, [MARKETPLACE_FEES.shopee]);
    const price = r.recommendedPrice;
    const fixed = price < 9 ? price / 2 : price < 80 ? 4.5 : price < 100 ? 16 : price < 200 ? 20 : 26;
    const fee = price * (price < 80 ? 0.2 : 0.14) + fixed;
    assert.ok(Math.abs(r.marketplaceCost - fee) < 1e-9);
    assert.ok(price - cost - fee >= price * 0.1 - 0.001);
  }
});
