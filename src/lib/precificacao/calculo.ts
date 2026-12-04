import type { SalesChannelId } from '@/lib/marketplaceFees';
import { calculateSaleChannels } from '@/lib/salePricing';
import type { PricingInput } from '@/lib/pricingCalculator';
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
export function calcularSku(sku: string, price: number | null, consumo: number | null, composicao: readonly number[], p: ParametrosPrecos) {
  if (price === null || consumo === null) throw new Error('Produto sem vínculo de fornecedor válido.');
  if (!Number.isFinite(price) || price <= 0) throw new Error('Preço do fornecedor inválido.');
  if (!Number.isFinite(consumo) || consumo <= 0) throw new Error('Consumo do fornecedor inválido.');
  const { quantidade, origem } = quantidadeKit(sku, composicao);
  const input: PricingInput = { taxesPercentage:p.taxesPercentage, laborPercentage:p.laborPercentage, profitPercentage:p.profitPercentage, extraCosts:p.extraCosts + (p.extraCostsPerMeter ?? 0) * consumo, pricePerMeter:price, metersUsed:consumo/quantidade };
  const { results: detalhes, errors: motivos } = calculateSaleChannels(input, p.channels, quantidade);
  const prices: Partial<Record<SalesChannelId, number>> = {};
  for (const id of Object.keys(detalhes) as SalesChannelId[]) {
    const result = detalhes[id];
    if (result) prices[id] = result.recommendedPrice;
  }
  const prefix = /^KIT(\d+)(?:[-_]|$)/i.exec(sku);
  const aviso = origem === 'cadastro' && prefix && Number(prefix[1]) !== quantidade ? 'Quantidade cadastrada difere do prefixo; utilizado cadastro.' : '';
  return { custo: price * consumo, consumo, precoFornecedor: price, quantidade, origem, aviso, prices, detalhes, motivo: motivos.join(' ') };
}
export type ResultadoSku = ReturnType<typeof calcularSku>;

