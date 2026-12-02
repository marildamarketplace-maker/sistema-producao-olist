import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateKitPrices, EMPTY_KIT_OPTIONS, parseKitQuantities } from '../src/lib/kitPricing';
import { PricingCalculatorUtils } from '../src/lib/pricingCalculator';
import { MARKETPLACE_FEES, OWN_DOMAIN_FEES, SalesChannelId } from '../src/lib/marketplaceFees';

const input = { pricePerMeter: 10, metersUsed: 1, extraCosts: 3, taxesPercentage: 4, laborPercentage: 15, profitPercentage: 15 };

test('quantidades personalizadas aceitam lista, espaços e removem duplicatas', () => {
  assert.deepEqual(parseKitQuantities(''), [2, 3, 5]);
  assert.deepEqual(parseKitQuantities('  '), [2, 3, 5]);
  assert.deepEqual(parseKitQuantities('6, 2,4,6'), [2, 4, 6]);
  assert.deepEqual(parseKitQuantities('10'), [10]);
  for (const value of ['1,4', '2,', ',4', '2,,4', '2.5', '-2', 'abc', 'Infinity', '2e3', '9007199254740992']) {
    assert.equal(parseKitQuantities(value), null, value);
  }
});

test('lista 2,4,6 calcula cada quantidade em todos os canais', () => {
  const quantities = parseKitQuantities('2,4,6');
  assert.ok(quantities);
  for (const channel of ['shopee', 'mercadoLivre', 'tiktokShop', 'dominioProprio'] as SalesChannelId[]) {
    const kits = calculateKitPrices(input, channel, EMPTY_KIT_OPTIONS, quantities);
    assert.deepEqual(kits.map(kit => kit.quantity), [2, 4, 6]);
    for (const kit of kits) assert.equal(kit.materialCost, 10 * kit.quantity);
  }
});

for (const channel of ['shopee', 'mercadoLivre', 'tiktokShop', 'dominioProprio'] as SalesChannelId[]) {
  test(`${channel}: kits preservam margem após todos os custos e cobram extras uma vez`, () => {
    const kits = calculateKitPrices(input, channel, { shipping: 8, advertisingPercentage: 10, affiliatePercentage: 10, shippingPercentage: 6 });
    assert.deepEqual(kits.map(kit => kit.quantity), [2, 3, 5]);
    for (const kit of kits) {
      assert.equal(kit.materialCost, 10 * kit.quantity);
      assert.equal(kit.extraCosts, 3);
      const remaining = kit.recommendedPrice - kit.materialCost - kit.extraCosts - kit.shipping - kit.marketplaceCost - kit.shippingService - kit.affiliates - kit.advertising - kit.taxes - kit.labor;
      assert.ok(Math.abs(remaining - kit.estimatedProfit) < 1e-10);
      assert.ok(remaining + 0.001 >= kit.recommendedPrice * 0.15);
      if (channel === 'dominioProprio') {
        assert.equal(kit.marketplaceCost + kit.shipping + kit.shippingService + kit.affiliates + kit.advertising, 0);
      }
      if (channel !== 'tiktokShop') assert.equal(kit.affiliates + kit.shippingService, 0);
    }
  });
  test(`${channel}: aplica redução na meta de lucro por peça da venda avulsa`, () => {
    for (const kit of calculateKitPrices(input, channel, EMPTY_KIT_OPTIONS)) {
      const base = PricingCalculatorUtils.calculateChannelPrices(input, [channel === 'dominioProprio' ? OWN_DOMAIN_FEES : MARKETPLACE_FEES[channel]])[0];
      assert.ok(kit.estimatedProfit + 0.001 >= base.estimatedProfit * kit.quantity * (1 - kit.profitReductionPercentage / 100));
      assert.equal(kit.targetProfitPerUnit, base.estimatedProfit * (1 - kit.profitReductionPercentage / 100));
      assert.ok(kit.profitPerUnit + 0.001 >= kit.targetProfitPerUnit);
    }
  });
}

test('TikTok recalcula faixa do kit ao ultrapassar R$ 50', () => {
  const kits = calculateKitPrices({ ...input, taxesPercentage: 0, laborPercentage: 0, profitPercentage: 10, extraCosts: 0 }, 'tiktokShop', EMPTY_KIT_OPTIONS);
  assert.equal(kits[0].percentageFee, 10);
  assert.equal(kits[0].fixedFee, 4);
  assert.equal(kits[2].percentageFee, 6);
  assert.equal(kits[2].fixedFee, 6);
});

test('rejeita entradas inválidas e percentuais inviáveis', () => {
  for (const invalid of [-1, NaN, Infinity]) {
    assert.throws(() => calculateKitPrices(input, 'shopee', { ...EMPTY_KIT_OPTIONS, shipping: invalid }));
    assert.throws(() => calculateKitPrices({ ...input, metersUsed: invalid }, 'shopee', EMPTY_KIT_OPTIONS));
  }
  assert.throws(() => calculateKitPrices(input, 'tiktokShop', { ...EMPTY_KIT_OPTIONS, advertisingPercentage: 100 }));
});


test('site dos kits herda o menor marketplace na mesma quantidade e recalcula lucro', () => {
  const values = { ...input, pricePerMeter: 3.75, extraCosts: 0, laborPercentage: 25, profitPercentage: 15 };
  const kits = calculateKitPrices(values, 'dominioProprio', EMPTY_KIT_OPTIONS);
  const canais = (['shopee', 'mercadoLivre', 'tiktokShop'] as const).map(c => calculateKitPrices(values, c, EMPTY_KIT_OPTIONS));
  for (const [i, kit] of kits.entries()) {
    assert.equal(kit.recommendedPrice, Math.min(...canais.map(rows => rows[i].recommendedPrice)));
    assert.equal(kit.estimatedProfit, kit.recommendedPrice - kit.totalCost - kit.taxes - kit.labor);
    assert.equal(kit.unitPrice, kit.recommendedPrice / kit.quantity);
  }
});

test('Premium: simula reduções de 14%, 21% e 35% no exemplo de material de R$ 3,75', () => {
  const kits = calculateKitPrices({ pricePerMeter: 3.75, metersUsed: 1, extraCosts: 0, taxesPercentage: 4, laborPercentage: 25, profitPercentage: 10 }, 'mercadoLivre', EMPTY_KIT_OPTIONS);
  assert.deepEqual(kits.map(k => k.recommendedPrice), [40.9, 50.9, 70.9]);
  assert.deepEqual(kits.map(k => Number(k.estimatedProfit.toFixed(2))), [7.27, 8.47, 11.37]);
});

for (const channel of ['shopee', 'mercadoLivre', 'tiktokShop', 'dominioProprio'] as SalesChannelId[]) {
  test(`${channel}: aceita kits personalizados sem duplicar quantidades e sem meta negativa`, () => {
    const kits = calculateKitPrices(input, channel, EMPTY_KIT_OPTIONS, [2, 4, 6, 15, 20, 4]);
    assert.deepEqual(kits.map(kit => kit.quantity), [2, 4, 6, 15, 20]);
    for (const kit of kits) {
      assert.equal(kit.materialCost, input.pricePerMeter * input.metersUsed * kit.quantity);
      assert.equal(kit.extraCosts, input.extraCosts);
      assert.equal(kit.profitReductionPercentage, Math.min(100, 7 * kit.quantity));
      assert.ok(kit.targetProfitPerUnit >= 0);
      assert.ok(Number.isFinite(kit.recommendedPrice));
      assert.ok(kit.netMargin + 0.001 >= input.profitPercentage);
    }
  });
}

test('rejeita quantidades de kit inválidas', () => {
  for (const quantity of [0, 1, -2, 2.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => calculateKitPrices(input, 'shopee', EMPTY_KIT_OPTIONS, [quantity]));
  }
});
