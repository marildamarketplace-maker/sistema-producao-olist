import { estimateMercadoLivreShipping } from "./mercadoLivreShipping";
import { MARKETPLACE_FEES, OWN_DOMAIN_FEES, SalesChannelId } from './marketplaceFees';
import { PricingCalculatorUtils, PricingInput } from './pricingCalculator';
import { tiktokShippingFee, withTikTokShipping } from './tiktokShippingFee';

export type KitOptions = {
  shipping: number;
  advertisingPercentage: number;
  affiliatePercentage: number;
  shippingPercentage: number;
};

export const EMPTY_KIT_OPTIONS: KitOptions = {
  shipping: 0, advertisingPercentage: 0, affiliatePercentage: 0, shippingPercentage: 0,
};

const PROFIT_REDUCTION_PER_ITEM = 7;
export const KIT_PROFIT_REDUCTIONS = [2, 3, 5].map(quantity => ({
  quantity,
  profitReductionPercentage: PROFIT_REDUCTION_PER_ITEM * quantity,
}));

export function parseKitQuantities(value: string): number[] | null {
  if (value.trim() === '') return [2, 3, 5];
  const parts = value.split(',').map(part => part.trim());
  if (parts.some(part => !/^\d+$/.test(part))) return null;
  const quantities = parts.map(Number);
  if (quantities.some(quantity => !Number.isSafeInteger(quantity) || quantity < 2)) return null;
  return [...new Set(quantities)].sort((a, b) => a - b);
}

export function calculateKitPrices(input: PricingInput, channelId: SalesChannelId, options: KitOptions, quantities: readonly number[] = KIT_PROFIT_REDUCTIONS.map(kit => kit.quantity), channelOptions?: Partial<Record<SalesChannelId, KitOptions>>, estimateShipping = false) {
  if (quantities.some(quantity => !Number.isSafeInteger(quantity) || quantity < 2)) {
    throw new Error("Informe uma quantidade inteira de pelo menos 2 unidades por kit.");
  }
  return calculateSalePrices(input, channelId, options, quantities, channelOptions, estimateShipping);
}

/** Motor comum para venda avulsa (1) e kits; metragem de entrada por peça. */
export function calculateSalePrices(input: PricingInput, channelId: SalesChannelId, options: KitOptions, quantities: readonly number[] = KIT_PROFIT_REDUCTIONS.map(kit => kit.quantity), channelOptions?: Partial<Record<SalesChannelId, KitOptions>>, estimateShipping = false) {
  if (quantities.some(quantity => !Number.isSafeInteger(quantity) || quantity < 1)) {
    throw new Error('Informe uma quantidade inteira positiva.');
  }
  if (Object.values(input).some(value => !Number.isFinite(value) || value < 0)
    || Object.values(options).some(value => !Number.isFinite(value) || value < 0)
    || input.pricePerMeter <= 0 || input.metersUsed <= 0) {
    throw new Error('Informe custos e percentuais válidos.');
  }
  const ownDomain = channelId === 'dominioProprio';
  const config = ownDomain ? OWN_DOMAIN_FEES : MARKETPLACE_FEES[channelId];
  const advertisingRate = ownDomain ? 0 : options.advertisingPercentage / 100;
  const affiliateRate = channelId === 'tiktokShop' ? options.affiliatePercentage / 100 : 0;
  const shippingRate = channelId === 'tiktokShop' ? options.shippingPercentage / 100 : 0;
  const shipping = ownDomain ? 0 : estimateShipping && channelId === 'mercadoLivre' ? estimateMercadoLivreShipping(input.metersUsed) : options.shipping;
  const extraRate = advertisingRate + affiliateRate;
  const ranges = config.ranges.map(range => ({ ...range, percentage: range.percentage + extraRate }));
  const effectiveConfig = {
    ...config,
    ranges: channelId === 'tiktokShop' ? withTikTokShipping(ranges, shippingRate) : ranges,
  };
  const [unit] = PricingCalculatorUtils.calculateChannelPrices({
    ...input, extraCosts: input.extraCosts + shipping,
  }, [effectiveConfig]);
  const results = [...new Set(quantities)].map(quantity => {
    const profitReductionPercentage = quantity === 1 ? 0 : Math.min(100, PROFIT_REDUCTION_PER_ITEM * quantity);
    const kitShipping = estimateShipping && channelId === 'mercadoLivre' ? estimateMercadoLivreShipping(input.metersUsed * quantity) : shipping;
    const targetProfitPerUnit = unit.estimatedProfit * (1 - profitReductionPercentage / 100);
    const [result] = PricingCalculatorUtils.calculateChannelPrices({
      ...input,
      metersUsed: input.metersUsed * quantity,
      // Embalagem, extras e frete são cobrados uma vez por kit.
      extraCosts: input.extraCosts + kitShipping,
    }, [effectiveConfig], targetProfitPerUnit * quantity);
    const advertising = result.recommendedPrice * advertisingRate;
    const affiliates = result.recommendedPrice * affiliateRate;
    const shippingService = channelId === 'tiktokShop' ? tiktokShippingFee(result.recommendedPrice, shippingRate) : 0;
    const baseRange = config.ranges.find(range => result.recommendedPrice >= range.minPrice
      && (range.maxPrice === null || result.recommendedPrice <= range.maxPrice));
    if (!baseRange) throw new Error('Preço recomendado fora das faixas do canal.');
    return {
      ...result,
      quantity,
      profitReductionPercentage,
      targetProfitPerUnit,
      extraCosts: input.extraCosts,
      fixedFee: baseRange.fixedFee + result.recommendedPrice * (baseRange.proportionalFixedFee ?? 0),
      percentageFee: baseRange.percentage * 100,
      marketplaceCost: result.marketplaceCost - advertising - affiliates - shippingService,
      shipping: kitShipping, advertising, affiliates, shippingService,
      unitPrice: result.recommendedPrice / quantity,
      profitPerUnit: result.estimatedProfit / quantity,
    };
  });
  if (ownDomain) {
    const marketplaces = (['shopee', 'mercadoLivre', 'tiktokShop'] as const).map(id =>
      calculateSalePrices(input, id, channelOptions?.[id] ?? EMPTY_KIT_OPTIONS, quantities, undefined, estimateShipping));
    return results.map((kit, index) => {
      const price = Math.min(...marketplaces.map(rows => rows[index].recommendedPrice));
      const taxes = price * input.taxesPercentage / 100;
      const labor = price * input.laborPercentage / 100;
      const estimatedProfit = price - kit.totalCost - taxes - labor;
      return { ...kit, recommendedPrice: price, taxes, labor, estimatedProfit,
        netMargin: estimatedProfit / price * 100, unitPrice: price / kit.quantity,
        profitPerUnit: estimatedProfit / kit.quantity };
    });
  }
  return results;
}
export type KitPricing = ReturnType<typeof calculateKitPrices>[number];
