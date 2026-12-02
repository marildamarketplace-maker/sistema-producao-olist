import { calculateSalePrices, EMPTY_KIT_OPTIONS, type KitOptions } from './kitPricing';
import { MARKETPLACE_FEES, type SalesChannelId } from './marketplaceFees';
import type { PricingInput } from './pricingCalculator';

export type ChannelPricingOptions = Partial<Record<SalesChannelId, KitOptions>>;

/** Regras vigentes compartilhadas pelo browser e pelo processamento da exportação. */
export function calculateSaleChannel(input: PricingInput, channelId: SalesChannelId, quantities: readonly number[], options: ChannelPricingOptions) {
  return calculateSalePrices(input, channelId, options[channelId] ?? EMPTY_KIT_OPTIONS, quantities, options, true);
}

export function calculateSaleChannels(input: PricingInput, options: ChannelPricingOptions, quantity = 1) {
  const results: Partial<Record<SalesChannelId, ReturnType<typeof calculateSaleChannel>[number]>> = {};
  const errors: string[] = [];
  for (const id of Object.keys(MARKETPLACE_FEES) as Array<keyof typeof MARKETPLACE_FEES>) {
    try {
      results[id] = calculateSaleChannel(input, id, [quantity], options)[0];
    } catch {
      errors.push(`Não foi possível calcular ${MARKETPLACE_FEES[id].name}.`);
    }
  }
  // Site só recebe o menor preço quando todos os marketplaces são viáveis.
  if (!errors.length) results.dominioProprio = calculateSaleChannel(input, 'dominioProprio', [quantity], options)[0];
  return { results, errors };
}
