import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateSalePrices, EMPTY_KIT_OPTIONS } from '../src/lib/kitPricing';
import { tiktokShippingFee, withTikTokShipping } from '../src/lib/tiktokShippingFee';
import { PricingCalculatorUtils } from '../src/lib/pricingCalculator';
import { MARKETPLACE_FEES } from '../src/lib/marketplaceFees';
import { parametrosIniciais } from '../src/lib/precificacao/contrato';
import { calcularSku } from '../src/lib/precificacao/calculo';

test('TikTok: 6% limitado a R$ 50 por produto, inclusive nos limites e desativado', () => {
  for (const [price, expected] of [[0, 0], [49.99, 2.9994], [50, 3], [833.33, 49.9998], [833.34, 50], [1000, 50]]) {
    assert.ok(Math.abs(tiktokShippingFee(price, 0.06) - expected) < 1e-8);
    assert.equal(tiktokShippingFee(price, 0), 0);
  }
  assert.equal(parametrosIniciais.channels.tiktokShop.shippingPercentage, 6);
});

test('TikTok: teto participa da resolução do preço e do lucro, não só da exibição', () => {
  for (const quantity of [1, 2, 6]) for (const cost of [10, 30, 400, 734, 884, 2000]) {
    const input = { pricePerMeter: cost, metersUsed: 1, extraCosts: 0, taxesPercentage: 0, laborPercentage: 0, profitPercentage: 10 };
    const options = { ...EMPTY_KIT_OPTIONS, shippingPercentage: 6, advertisingPercentage: 3, affiliatePercentage: 5 };
    const [r] = calculateSalePrices(input, 'tiktokShop', options, [quantity]);
    const price = r.recommendedPrice;
    const service = Math.min(price * 0.06, 50);
    const commission = price < 50 ? 0.1 : 0.06;
    const fixed = price < 50 ? 4 : 6;
    const profit = price - r.totalCost - price * commission - fixed - service - price * 0.08;
    assert.ok(Math.abs(r.shippingService - service) < 1e-8);
    assert.equal(r.fixedFee, fixed);
    assert.ok(Math.abs(r.percentageFee - commission * 100) < 1e-8);
    assert.ok(Math.abs(r.estimatedProfit - profit) < 1e-8);
    assert.ok(profit >= price * 0.1 - 0.001);
    assert.ok(profit >= r.targetProfitPerUnit * quantity - 0.001);
  }
});

test('TikTok: preço mínimo usa custo limitado e permite saída do programa', () => {
  const input = { pricePerMeter: 884, metersUsed: 1, extraCosts: 0, taxesPercentage: 0, laborPercentage: 0, profitPercentage: 0 };
  const [active] = calculateSalePrices(input, 'tiktokShop', { ...EMPTY_KIT_OPTIONS, shippingPercentage: 6 }, [1]);
  const [resolved] = PricingCalculatorUtils.calculateChannelPrices(input, [{
    ...MARKETPLACE_FEES.tiktokShop,
    ranges: withTikTokShipping(MARKETPLACE_FEES.tiktokShop.ranges, 0.06),
  }]);
  assert.ok(Math.abs(resolved.minimumPrice - 1000) < 1e-8);
  assert.equal(active.shippingService, 50);
  const [inactive] = calculateSalePrices(input, 'tiktokShop', EMPTY_KIT_OPTIONS, [1]);
  assert.equal(inactive.shippingService, 0);
  assert.ok(inactive.recommendedPrice < active.recommendedPrice);
});

test('TikTok: exportação aplica o mesmo teto ao SKU unitário e ao kit vendido como produto', () => {
  for (const quantity of [1, 6]) {
    const p = structuredClone(parametrosIniciais);
    const exported = calcularSku(`KIT${quantity}-A`, 884, quantity, [], p);
    const tiktok = exported.detalhes.tiktokShop;
    assert.ok(tiktok);
    assert.equal(tiktok.shippingService, 50);
    assert.equal(tiktok.fixedFee, 6);
  }
});
