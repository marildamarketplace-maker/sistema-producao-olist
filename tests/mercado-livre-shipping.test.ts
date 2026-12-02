import assert from 'node:assert/strict';
import test from 'node:test';
import { estimateMercadoLivreShipping } from '../src/lib/mercadoLivreShipping';
import { calculateKitPrices, EMPTY_KIT_OPTIONS } from '../src/lib/kitPricing';
import { PricingCalculatorUtils } from '../src/lib/pricingCalculator';

const input = { pricePerMeter: 10, metersUsed: 0.15, extraCosts: 3, taxesPercentage: 4, laborPercentage: 15, profitPercentage: 15 };

test('frete proporcional respeita piso, teto e centavos', () => {
  for (const [meters, expected] of [[0.15, 5], [0.75, 5], [1, 6], [1.8, 10.8], [2.5, 15], [3, 15], [1.111, 6.67]]) {
    assert.equal(estimateMercadoLivreShipping(meters), expected);
  }
  for (const meters of [0, -1, NaN, Infinity]) assert.throws(() => estimateMercadoLivreShipping(meters));
});

test('calculadora inclui frete apenas no Mercado Livre e preserva os outros canais', () => {
  const before = PricingCalculatorUtils.calculateMarketplacePrices(input, true);
  const after = PricingCalculatorUtils.calculateMarketplacePrices(input, true, true);
  for (const r of after) {
    const old = before.find(x => x.marketplaceId === r.marketplaceId)!;
    if (r.marketplaceId === 'mercadoLivre') {
      assert.equal(r.totalCost, old.totalCost + 5);
      assert.ok(r.recommendedPrice > old.recommendedPrice);
      assert.ok(Math.abs(r.estimatedProfit - (r.recommendedPrice - r.totalCost - r.marketplaceCost - r.taxes - r.labor)) < 1e-8);
    } else if (r.marketplaceId !== 'dominioProprio') assert.deepEqual(r, old);
  }
  const site = after.find(r => r.marketplaceId === 'dominioProprio')!;
  assert.equal(site.recommendedPrice, Math.min(...after.filter(r => r.marketplaceId !== 'dominioProprio').map(r => r.recommendedPrice)));
});

test('kits aplicam limites pela metragem total sem multiplicar piso por peça', () => {
  const kits = calculateKitPrices(input, 'mercadoLivre', EMPTY_KIT_OPTIONS, [5, 10, 20], undefined, true);
  assert.deepEqual(kits.map(k => k.shipping), [5, 9, 15]);
  for (const kit of kits) {
    assert.equal(kit.totalCost, kit.materialCost + input.extraCosts + kit.shipping);
    assert.ok(Math.abs(kit.estimatedProfit - (kit.recommendedPrice - kit.totalCost - kit.marketplaceCost - kit.taxes - kit.labor)) < 1e-8);
  }
});
