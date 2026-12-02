import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateSaleChannel, calculateSaleChannels } from '../src/lib/salePricing';
import { calcularSku } from '../src/lib/precificacao/calculo';
import { parametrosIniciais } from '../src/lib/precificacao/contrato';

for (const quantity of [1, 2, 5, 20]) for (const metersUsed of [0.15, 0.35, 1.8, 3]) {
  test(`interativa e exportação coincidem: ${quantity} peças de ${metersUsed} m`, () => {
    const p = structuredClone(parametrosIniciais);
    p.extraCosts = 3;
    p.channels.shopee = { shipping: 8, advertisingPercentage: 7, affiliatePercentage: 0, shippingPercentage: 0 };
    p.channels.tiktokShop = { shipping: 2, advertisingPercentage: 3, affiliatePercentage: 5, shippingPercentage: 6 };
    p.channels.mercadoLivre.advertisingPercentage = 4;
    const input = { pricePerMeter: 16.99, metersUsed, extraCosts: p.extraCosts, taxesPercentage: p.taxesPercentage, laborPercentage: p.laborPercentage, profitPercentage: p.profitPercentage };
    const interactive = calculateSaleChannels(input, p.channels, quantity);
    const exported = calcularSku(quantity === 1 ? 'UNIT' : `KIT${quantity}-A`, input.pricePerMeter, metersUsed * quantity, [], p);
    assert.deepEqual(interactive.errors, []);
    assert.equal(exported.motivo, '');
    for (const id of ['shopee', 'mercadoLivre', 'tiktokShop', 'dominioProprio'] as const) {
      const singleChannel = calculateSaleChannel(input, id, [quantity], p.channels)[0];
      const actual = exported.detalhes[id]!;
      assert.equal(actual.recommendedPrice, singleChannel.recommendedPrice);
      assert.ok(Math.abs(actual.totalCost - singleChannel.totalCost) < 1e-8);
      assert.ok(Math.abs(actual.estimatedProfit - singleChannel.estimatedProfit) < 1e-8);
      const r = interactive.results[id]!;
      assert.equal(r.shipping, singleChannel.shipping);
      assert.ok(Math.abs(r.recommendedPrice - r.totalCost - r.marketplaceCost - r.advertising - r.affiliates - r.shippingService - r.taxes - r.labor - r.estimatedProfit) < 1e-8);
    }
  });
}

test('motor compartilhado mantém falha parcial sem inventar preço para o site', () => {
  const p = structuredClone(parametrosIniciais);
  p.channels.shopee.advertisingPercentage = 99;
  const r = calculateSaleChannels({ pricePerMeter: 10, metersUsed: 1, extraCosts: 0, taxesPercentage: 4, laborPercentage: 25, profitPercentage: 10 }, p.channels);
  assert.equal(r.results.shopee, undefined);
  assert.equal(r.results.dominioProprio, undefined);
  assert.ok(r.results.mercadoLivre);
  assert.match(r.errors.join(' '), /Shopee/);
});
