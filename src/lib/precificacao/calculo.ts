import { calculateKitPrices } from '@/lib/kitPricing';
import { PricingCalculatorUtils, type PricingInput, type MarketplacePricing } from '@/lib/pricingCalculator';
import { MARKETPLACE_FEES, type MarketplaceId } from '@/lib/marketplaceFees';
import type { ParametrosPrecos } from './contrato';

export function quantidadeKit(sku: string, composicao: readonly number[]) {
  if (composicao.length) {
    const quantidade = composicao.reduce((a,b) => a+b, 0);
    if (composicao.some(n => !Number.isSafeInteger(n) || n < 1) || !Number.isSafeInteger(quantidade)) throw new Error('Composição de kit inválida.');
    return { quantidade, origem: 'cadastro' };
  }
  const match = /^KIT(\d+)(?:[-_]|$)/i.exec(sku);
  if (match) {
    const quantidade = Number(match[1]);
    if (!Number.isSafeInteger(quantidade) || quantidade < 1) throw new Error('Quantidade do kit inválida.');
    return { quantidade, origem: 'sku' };
  }
  if (/^KIT/i.test(sku)) throw new Error('Quantidade de peças do kit não identificada.');
  return { quantidade: 1, origem: 'unidade' };
}
export function siteNoPreco(result: MarketplacePricing, price: number): MarketplacePricing {
  const taxes = result.taxes / result.recommendedPrice * price;
  const labor = result.labor / result.recommendedPrice * price;
  const estimatedProfit = price - result.totalCost - taxes - labor;
  return { ...result, recommendedPrice: price, taxes, labor, estimatedProfit, netMargin: estimatedProfit / price * 100 };
}
export function calcularCanalUnidade(input: PricingInput, id: MarketplaceId, options: ParametrosPrecos['channels'][MarketplaceId]) {
  const extra = options.advertisingPercentage / 100 + (id === 'tiktokShop' ? (options.affiliatePercentage + options.shippingPercentage) / 100 : 0);
  const [r] = PricingCalculatorUtils.calculateChannelPrices({ ...input, extraCosts: input.extraCosts + options.shipping }, [{
    ...MARKETPLACE_FEES[id], ranges: MARKETPLACE_FEES[id].ranges.map(range => ({...range, percentage: range.percentage + extra})),
  }]);
  return r;
}
export function calcularSku(sku: string, price: number | null, consumo: number | null, composicao: readonly number[], p: ParametrosPrecos) {
  if (price === null || consumo === null) throw new Error('Produto sem vínculo de fornecedor válido.');
  if (!Number.isFinite(price) || price <= 0) throw new Error('Preço do fornecedor inválido.');
  if (!Number.isFinite(consumo) || consumo <= 0) throw new Error('Consumo do fornecedor inválido.');
  const { quantidade, origem } = quantidadeKit(sku, composicao);
  const input: PricingInput = { taxesPercentage:p.taxesPercentage, laborPercentage:p.laborPercentage, profitPercentage:p.profitPercentage, extraCosts:p.extraCosts, pricePerMeter:price, metersUsed:consumo/quantidade };
  const prices: Partial<Record<MarketplaceId | 'dominioProprio', number>> = {};
  const detalhes: Partial<Record<MarketplaceId | 'dominioProprio', MarketplacePricing>> = {};
  const motivos: string[] = [];
  for (const id of Object.keys(MARKETPLACE_FEES) as MarketplaceId[]) {
    try {
      const r = quantidade > 1 ? calculateKitPrices(input, id, p.channels[id], [quantidade])[0] : calcularCanalUnidade(input, id, p.channels[id]);
      prices[id] = r.recommendedPrice; detalhes[id] = r;
    } catch { motivos.push(`Não foi possível calcular ${MARKETPLACE_FEES[id].name}.`); }
  }
  if (!motivos.length) {
    const r = quantidade > 1 ? calculateKitPrices(input, 'dominioProprio', {shipping:0, advertisingPercentage:0, affiliatePercentage:0, shippingPercentage:0}, [quantidade])[0]
      : PricingCalculatorUtils.calculateChannelPrices(input, [{ id:'dominioProprio', name:'Domínio Próprio', ranges:[{minPrice:0,maxPrice:null,percentage:0,fixedFee:0}] }])[0];
    const site = siteNoPreco(r, Math.min(...Object.values(prices)));
    prices.dominioProprio = site.recommendedPrice; detalhes.dominioProprio = site;
  }
  const prefix = /^KIT(\d+)(?:[-_]|$)/i.exec(sku);
  const aviso = origem === 'cadastro' && prefix && Number(prefix[1]) !== quantidade ? 'Quantidade cadastrada difere do prefixo; utilizado cadastro.' : '';
  return { custo: price * consumo, consumo, precoFornecedor: price, quantidade, origem, aviso, prices, detalhes, motivo: motivos.join(' ') };
}
export type ResultadoSku = ReturnType<typeof calcularSku>;

